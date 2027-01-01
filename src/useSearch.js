import { ref, watch } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { cleanMatchName, intervalSeconds, normalizeMatchText, songNameVariants } from './match.js'
import { isScreenTrack, rankSearchTracks, trackBonus, visibleTracks } from './rank.js'
import { createTtlCache, friendlyError } from './utils.js'

// 搜索与分页：酷我为主、网易云补充，两个平台并行取数后合并去重。
// 关键词、错误提示和页面状态由 App.vue 注入，搜索历史与首页数据通过回调触发。
export function useSearch(options = {}) {
  const {
    keyword,
    error,
    activeNav,
    hotWords,
    addSearchHistory,
    loadHotWords,
    // 允许注入请求实现，便于单独验证异步搜索流程
    request = invoke,
  } = options

  // 酷我每页 20 条，网易云补充 10 条，合并后每页最多 30 条
  const SEARCH_LIMIT = 20
  const WY_SEARCH_LIMIT = 10

  const tracks = ref([])
  const loading = ref(false)
  const searched = ref(false)
  const searchPage = ref(0)
  const loadingMore = ref(false)
  const hasMore = ref(false)
  // 搜索请求序号：只接受最后一次搜索的结果，避免慢响应覆盖新结果
  let searchSeq = 0
  // 搜索结果短缓存，避免重复点搜索产生相同请求
  const searchResultCache = createTtlCache(2 * 60 * 1000, 40)
  // 当前搜索结果的来源说明，供结果页标注
  const platformLabel = ref('')

  // 单个平台的搜索页：失败按空结果处理，避免一个平台异常拖垮整次搜索；
  // 同时返回 ok 标记，两个平台都失败时由上层给出明确错误而不是显示「没有结果」
  async function fetchPage(source, q, page, limit) {
    const key = `${source}|${q}|${page}|${limit}`
    const cached = searchResultCache.get(key)
    if (cached) return { list: cached, ok: true }
    try {
      const result = await request(source === 'wy' ? 'search_wy' : 'search_music', {
        keyword: q,
        limit,
        page,
      })
      const list = Array.isArray(result) ? result : []
      if (list.length) searchResultCache.set(key, list)
      return { list, ok: true }
    } catch (_) {
      return { list: [], ok: false }
    }
  }

  // 酷我搜索会混入有声书、相声、评书等非音乐内容，按来源账号、标题特征和时长过滤
  const NON_MUSIC_ARTIST = /喜马拉雅|懒人听书|酷我听书|蜻蜓|荔枝|听书/
  const NON_MUSIC_TITLE = /评书|相声|有声书|有声小说|广播剧|睡前故事|儿童故事|听书|电台|播客|脱口秀|第\s*\d+\s*[集章回]/
  function isMusicTrack(track) {
    const name = track?.name || ''
    const singer = track?.singer || ''
    if (NON_MUSIC_ARTIST.test(singer) || NON_MUSIC_ARTIST.test(name)) return false
    if (NON_MUSIC_TITLE.test(name) || NON_MUSIC_TITLE.test(singer)) return false
    // 单集 15 分钟及以上基本是有声书或相声；放宽到 15 分钟，避免把《情歌王》这类长歌误过滤
    return intervalSeconds(track?.interval) < 900
  }

  // 平台在没有精确结果时会按模糊匹配塞入无关歌曲，歌名和歌手都对不上的直接丢掉
  function isRelevant(track, query) {
    const tokens = String(query)
      .split(/\s+/)
      .map(normalizeMatchText)
      .filter(token => token.length >= 2)
    if (!tokens.length) return true
    const name = normalizeMatchText(track?.name)
    const singer = normalizeMatchText(track?.singer)
    // 专辑名也算命中：用户直接搜专辑名时能拿到该专辑的歌
    const album = normalizeMatchText(track?.albumName)
    const fields = [...new Set([name, singer, album].filter(Boolean))]
    return tokens.some(token => {
      // 正向包含：任一字段包含关键词片段
      if (fields.some(text => text.includes(token))) return true
      // 反向包含：用户把歌手和歌名连写（如「周杰伦晴天」）时，关键词里会同时包含
      // 至少两个字段（歌手 + 歌名）；单字段的短片段匹配会放行乱码查询和无关歌曲
      return fields.filter(text => text.length >= 2 && token.includes(text)).length >= 2
    })
  }

  // 两个平台都有同一首歌时只保留先到的酷我版本；酷我没有原唱标记，
  // 遇到重复时把后到条目的原唱标记和影视说明补到保留条目上，避免排序信号丢失
  function dedupeTracks(list) {
    const seen = new Map()
    const result = []
    for (const track of list) {
      const key = `${normalizeMatchText(track?.name || '')}|${normalizeMatchText(track?.singer || '')}`
      const kept = seen.get(key)
      if (kept) {
        if (kept.coverType == null && track?.coverType != null) kept.coverType = track.coverType
        if (!kept.tags?.length && track?.tags?.length) kept.tags = track.tags
        continue
      }
      const copy = { ...track }
      seen.set(key, copy)
      result.push(copy)
    }
    return result
  }

  function scrollResultsTop() {
    document.querySelector('.content .results')?.scrollTo({ top: 0 })
  }

// 歌词搜索：去标点后达到这个字数才值得尝试。4 字及以内基本都是歌名，按歌名处理
const LYRIC_MIN_CHARS = 5
// 关键词与歌词片段的贴合度达到这个值，才算「用户输入的是一句歌词」，也才展示该结果。
// 只认「这一句连着出现在歌词里」，少一个字（轻轻的看你、轻轻的爱着他）都不展示
const LYRIC_THRESHOLD = 0.9

const stripPunct = text => String(text || '').replace(/[\s\p{P}\p{S}]/gu, '')
// 的/地/得 在歌词里常被写混，按同一个字比较
const unifyDe = text => text.replace(/[的地得]/g, '的')

// 贴合度 = 最长公共子串占关键词的比例：要求用户输入的这一句「连着」出现在歌词里，
// 只对上开头（轻轻的看你）、只对上一半（轻轻的亲亲我）都不算
function lyricSimilarity(query, snippet) {
  const a = unifyDe(stripPunct(query))
  const b = unifyDe(stripPunct(snippet))
  if (!a || !b) return 0
  let prev = new Uint16Array(b.length + 1)
  let curr = new Uint16Array(b.length + 1)
  let best = 0
  for (let i = 1; i <= a.length; i += 1) {
    for (let j = 1; j <= b.length; j += 1) {
      const hit = a[i - 1] === b[j - 1]
      curr[j] = hit ? prev[j - 1] + 1 : 0
      if (hit && curr[j] > best) best = curr[j]
    }
    const swap = prev
    prev = curr
    curr = swap
  }
  return best / a.length
}

// 歌词接口对 5 字短语只做模糊匹配（「轻轻的爱你」搜不到《家》），
// 重复一次才会当整句处理；6 字以上原句已经够长，重复反而会丢结果
function lyricKeyword(q) {
  const key = stripPunct(q)
  // 短句重复时先去掉空格标点，避免拼出「越过 山丘越过 山丘」
  return key.length <= 5 ? `${key}${key}` : q
}

// 看前几条而不是只看第一条：接口排序未必把最贴合的放最前，单看首条会漏判
function lyricCoversQuery(query, list) {
  if (stripPunct(query).length < LYRIC_MIN_CHARS) return false
  return list
    .slice(0, 5)
    .some(track => lyricSimilarity(query, track?.snippet) >= LYRIC_THRESHOLD)
}

// 去掉括号后缀，同一首歌的不同版本归并成一个
const primaryName = name => String(name || '').replace(/[\(（\[【].*?[\)）\]】]/g, '').trim()
// 只去掉括号符号、保留括号里的内容：跨平台对歌名时用，「家(I)」要能对上酷我的「家I」
const looseName = name => normalizeMatchText(String(name || '').replace(/[()（）\[\]【】\s]/g, ''))
// 补搜用的歌名：括号里是「I」「II」这种序号才保留（是歌名的一部分），版本说明和其他内容都丢掉
const KEEP_BRACKET = /^[0-9A-Za-zⅠⅡⅢⅣⅤ]+$/
const VERSION_WORD = /live|cover|remix|inst|版|现场|演唱|伴奏|纯音乐|dj|片段|铃声|试听|混音|女声|男声/i
const searchName = name =>
  String(name || '')
    .replace(/[\(（\[【]([^\)）\]】]*)[\)）\]】]/g, (_, inner) =>
      inner && KEEP_BRACKET.test(inner) && !VERSION_WORD.test(inner) ? inner : '',
    )
    .trim()

// 排序与去噪：先按贴合度与原唱/原声权重排，再按原曲合并（保留分数最高的版本），
// 最后隐藏器乐/二次加工/明确翻唱；一条都不够贴合时退回全部，避免歌词搜索结果为空
function rankLyricTracks(list, query) {
  const scored = list
    .map(track => {
      const similarity = lyricSimilarity(query, track?.snippet)
      return { track, similarity, score: similarity * 10 + trackBonus(track) }
    })
    .sort((a, b) => b.score - a.score)
  const matched = scored.filter(item => item.similarity >= LYRIC_THRESHOLD)
  const pool = matched.length ? matched : scored
  const seen = new Set()
  const ordered = []
  for (const item of pool) {
    const key = `${normalizeMatchText(primaryName(item.track?.name))}|${normalizeMatchText(item.track?.singer)}`
    if (seen.has(key)) continue
    seen.add(key)
    ordered.push(item.track)
  }
  return visibleTracks(ordered)
}

  async function runQuery(q, page, seq) {
    // 两个平台并行取同一页：酷我在前，网易云补充在后
    const [kw, wy] = await Promise.all([
      fetchPage('kw', q, page, SEARCH_LIMIT),
      fetchPage('wy', q, page, WY_SEARCH_LIMIT),
    ])
    if (seq !== searchSeq) return null
    // 两个平台都失败：交给上层提示网络/服务错误，不能当成「没有搜到」
    if (!kw.ok && !wy.ok) return { failed: true }
    const kwList = kw.list
    const wyList = wy.list
    const merged = dedupeTracks([...kwList, ...wyList])
    const filtered = merged.filter(track => isMusicTrack(track) && isRelevant(track, q))
    return { kwList, wyList, filtered }
  }

  // 歌词搜索：用户输入的是歌词里的一句时，按歌词匹配取歌。
  // 命中项的歌名/歌手与关键词本就无关，所以不做 isRelevant 过滤。
  async function fetchLyricTracks(q, seq) {
    try {
      const result = await request('search_wy', {
        keyword: lyricKeyword(q),
        limit: SEARCH_LIMIT,
        page: 0,
        lyric: true,
      })
      if (seq !== searchSeq) return null
      return dedupeTracks((Array.isArray(result) ? result : []).filter(isMusicTrack))
    } catch (_) {
      return []
    }
  }

  // 歌词命中后按歌名去酷我补搜同名版本：酷我上有网易云歌词库没有的影视原声版本
  // （例如《多喜一家人》原声带里的家I），补搜结果沿用命中的那一行歌词
  async function supplementFromKuwo(list, query, seq) {
    const best = list
      .map(track => ({ track, similarity: lyricSimilarity(query, track?.snippet) }))
      .filter(item => item.similarity >= LYRIC_THRESHOLD && item.track?.snippet)
      .sort((a, b) => b.similarity - a.similarity)[0]
    if (!best) return []
    // 搜索词和比对键都基于去掉版本括号的主歌名：「家(I)」要能对上酷我的「家I」，
    // 避免「山丘 (Live)」把 live 带进搜索词和比对键
    const search = searchName(best.track?.name) || String(best.track?.name || '')
    const key = looseName(search)
    if (key.length < 2) return []
    const { list: kwList } = await fetchPage('kw', search, 0, SEARCH_LIMIT)
    if (seq !== searchSeq) return []
    // 只补影视原声版本：酷我上同名不同曲的配乐、演奏版很多，没有原声标注的一律不收
    return kwList
      .filter(track => {
        const base = looseName(track?.name)
        return (
          isMusicTrack(track) &&
          isScreenTrack(track) &&
          base.includes(key) &&
          base.length - key.length <= 4
        )
      })
      .map(track => ({ ...track, snippet: best.track.snippet }))
  }

  async function fetchSearchPage(page, seq) {
    const q = keyword.value.trim()
    if (!q) return false

    // 歌词搜索与正常搜索并行发起：输入像整句歌词时，不必等正常搜索落空再补一次。
    // 用去标点后的字数判断，避免空格/标点影响是否触发。
    const lyricPromise =
      page === 0 && stripPunct(q).length >= LYRIC_MIN_CHARS
        ? fetchLyricTracks(q, seq)
        : Promise.resolve([])

    let result = await runQuery(q, page, seq)
    if (!result) return false
    if (result.failed) throw new Error('搜索失败，请检查网络后重试')
    // 长歌名（影视主题曲等）原样搜不到时，退回主歌名再搜一次
    if (!result.filtered.length && page === 0) {
      const primary = songNameVariants(q, '')[0]
      if (primary && normalizeMatchText(primary) !== normalizeMatchText(q)) {
        const retry = await runQuery(primary, page, seq)
        if (!retry) return false
        if (retry.filtered?.length) result = retry
      }
    }

    // 采用歌词结果的条件：片段覆盖了大部分关键词（确定是歌词），
    // 或者歌名/歌手/专辑一条都没搜到（拿整句歌词按歌名当然搜不到）。
    // 例外：关键词本身就是歌名、且平台给出了原唱版本，说明用户是搜歌名，不能被歌词结果顶掉
    if (page === 0) {
      const lyricList = await lyricPromise
      if (!lyricList) return false
      const exactKey = normalizeMatchText(cleanMatchName(q))
      const namedOriginal = [...result.kwList, ...result.wyList].some(
        track =>
          track?.coverType === 1 &&
          normalizeMatchText(cleanMatchName(track?.name)) === exactKey,
      )
      // 歌词结果里就有与关键词同名的歌（如《如果你也听说》歌词里也唱到这句）：
      // 说明用户搜的是歌名，应保留普通搜索结果，不能切到「按歌词匹配」
      const lyricHasNamedSong = lyricList.some(
        track => normalizeMatchText(cleanMatchName(track?.name)) === exactKey,
      )
      if (
        lyricList.length &&
        !namedOriginal &&
        !(lyricHasNamedSong && result.filtered.length) &&
        (lyricCoversQuery(q, lyricList) || !result.filtered.length)
      ) {
        const extra = await supplementFromKuwo(lyricList, q, seq)
        if (seq !== searchSeq) return false
        tracks.value = rankLyricTracks([...lyricList, ...extra], q)
        searchPage.value = 0
        hasMore.value = false
        // 补搜会混入酷我条目，来源按实际结果标注
        const lyricSources = new Set([...lyricList, ...extra].map(track => track?.source))
        platformLabel.value =
          [
            lyricSources.has('wy') ? '网易云' : '',
            lyricSources.has('kw') ? '酷我' : '',
          ]
            .filter(Boolean)
            .join(' / ') + '（按歌词匹配）'
        scrollResultsTop()
        return true
      }
    }

    const { kwList, wyList, filtered } = result
    if (filtered.length) {
      // 每页内按原唱/影视原声优先重新排序，翻页逻辑不受影响
      tracks.value = rankSearchTracks(filtered, q)
      searchPage.value = page
      // 任一平台还有下一页就允许继续翻页
      hasMore.value = kwList.length >= SEARCH_LIMIT || wyList.length >= WY_SEARCH_LIMIT
      // 按当前页实际命中的平台标注来源
      const sources = new Set(filtered.map(track => track.source))
      platformLabel.value = [
        sources.has('kw') ? '酷我' : '',
        sources.has('wy') ? '网易云' : '',
      ]
        .filter(Boolean)
        .join(' / ')
      scrollResultsTop()
      return true
    }

    // 翻页时整页都被过滤掉：保留已展示的结果，只停止继续翻页
    if (page > 0) {
      hasMore.value = false
      return true
    }

    tracks.value = []
    searchPage.value = page
    hasMore.value = false
    platformLabel.value = ''
    scrollResultsTop()
    return true
  }

  async function search() {
    const q = keyword.value.trim()
    if (!q) return
    addSearchHistory(q)
    activeNav.value = 'search'
    loading.value = true
    // 新搜索会作废在途的翻页请求，这里同步复位翻页状态，避免翻页被永久卡住
    loadingMore.value = false
    error.value = ''
    searched.value = true
    const seq = ++searchSeq
    try {
      await fetchSearchPage(0, seq)
    } catch (e) {
      if (seq !== searchSeq) return
      error.value = friendlyError(e, '搜索失败')
      tracks.value = []
      hasMore.value = false
      platformLabel.value = ''
    } finally {
      if (seq === searchSeq) loading.value = false
    }
  }

  async function gotoPage(page) {
    if (page < 0 || loadingMore.value || loading.value) return
    loadingMore.value = true
    error.value = ''
    const seq = ++searchSeq
    try {
      await fetchSearchPage(page, seq)
    } catch (e) {
      if (seq !== searchSeq) return
      error.value = friendlyError(e, '搜索失败')
    } finally {
      if (seq === searchSeq) loadingMore.value = false
    }
  }

  // 回到搜索首页：取消进行中的搜索并清空当前关键词、结果与状态。
  // watch 触发时关键词已经是空值，不再重复赋值，避免重复重置。
  function resetToHome(clearKeyword = true) {
    if (clearKeyword) keyword.value = ''
    searchSeq += 1
    tracks.value = []
    searched.value = false
    searchPage.value = 0
    error.value = ''
    loading.value = false
    loadingMore.value = false
    hasMore.value = false
    platformLabel.value = ''
    // 启动时没取到热词的话，回到首页再试一次
    if (!hotWords.value.length) void loadHotWords()
  }

  // 取消进行中的搜索与翻页：只让在途结果失效，不清空已展示的内容
  function cancelSearch() {
    searchSeq += 1
    loading.value = false
    loadingMore.value = false
  }

  // 清空搜索框时回到搜索首页（搜索历史），并取消进行中的搜索
  watch(keyword, value => {
    if (value.trim()) return
    resetToHome(false)
  })

  return {
    tracks,
    loading,
    searched,
    searchPage,
    loadingMore,
    hasMore,
    platformLabel,
    search,
    gotoPage,
    resetToHome,
    cancelSearch,
    // 搜索序号快照：调用方（如专辑页）可在异步返回后判断自己是否已被新搜索取代
    getSearchToken: () => searchSeq,
  }
}
