import { invoke } from '@tauri-apps/api/core'
import {
  SESSION_CACHE_LIMIT,
  normalizeLyric,
  normalizeUrl,
  pruneCache,
  resolvedKey,
} from './utils.js'
import { biliMatchKeywords, intervalSeconds, splitSingers } from './match.js'

// 歌词与封面加载：同曲请求合并、失败短时跳过、缓存满时保护正在播放的条目
export function createExtrasLoader({ extras, current, lastTrack, getActiveId }) {
  // 网易云：优先用于歌词，缺封面时同时作为封面兜底（公开明文接口）
  async function tryNeteaseExtras(track) {
    const seconds = intervalSeconds(track.interval)
    const names =
      track.source === 'bili' ? biliMatchKeywords(track.name).slice(0, 3) : [track.name]
    // 先试完整歌手串，再按「/」「&」「feat.」拆成单个歌手重试，提高匹配率
    const full = track.source === 'bili' ? '' : track.singer || ''
    const singers = [
      ...new Set([full, ...(full ? splitSingers(full) : [])].map(item => item.trim()).filter(Boolean)),
    ]
    const candidates = []
    for (const singer of singers.length ? singers : ['']) {
      for (const name of names) {
        if (!String(name || '').trim()) continue
        candidates.push({ name, singer })
      }
    }
    // 先单独试最可能的候选：多数歌曲一次就命中，不必把其余候选都发出去；
    // 未命中再把剩余候选（最多 3 个）并行请求，缩短冷门歌曲的等待
    const query = ({ name, singer }) =>
      invoke('netease_lyric', { name, singer, duration: seconds || null })
    const parse = result => {
      const text = normalizeLyric(result)
      return { lyric: text, hasLyric: Boolean(text.trim()), cover: normalizeUrl(result?.cover) }
    }
    const list = candidates.slice(0, 4)
    let cover = ''
    if (!list.length) return { lyric: '', cover }
    const first = await query(list[0]).then(parse, () => null)
    if (first?.hasLyric) return { lyric: first.lyric, cover: first.cover }
    if (first?.cover) cover = first.cover
    const rest = await Promise.allSettled(list.slice(1).map(query))
    for (const result of rest) {
      if (result.status !== 'fulfilled') continue
      const parsed = parse(result.value)
      // 有歌词时直接采用同一首歌的封面，避免和别的候选错配
      if (parsed.hasLyric) return { lyric: parsed.lyric, cover: parsed.cover }
      if (!cover && parsed.cover) cover = parsed.cover
    }
    return { lyric: '', cover }
  }

  // 酷我歌曲取原生歌词；搜索返回的 id 就是 songmid，旧数据缺 songmid 时用它兜底
  async function tryKwLyric(track) {
    const songmid = track.songmid || track.id || ''
    if (!songmid) return ''
    return normalizeLyric(await invoke('get_kw_lyric', { songmid }))
  }

  // 同一首歌的封面/歌词请求合并，避免快速切歌或下载时重复发起
  const extrasLoading = new Map()
  // 完全没拿到封面/歌词时短时间跳过，避免网络差时每首歌都重复等待
  const EXTRAS_FAIL_TTL = 3 * 60 * 1000
  const EXTRAS_FAIL_LIMIT = 200
  const extrasFailedAt = new Map()

  function fetchExtras(track) {
    if (!track) return Promise.resolve()
    // 不同音源可能有相同数字 id，缓存键必须带上来源
    const key = resolvedKey(track)
    if (extras.value[key]) return Promise.resolve()
    const failedAt = extrasFailedAt.get(key)
    if (failedAt && Date.now() - failedAt < EXTRAS_FAIL_TTL) return Promise.resolve()
    const running = extrasLoading.get(key)
    if (running) return running
    const task = loadExtras(track).finally(() => extrasLoading.delete(key))
    extrasLoading.set(key, task)
    return task
  }

  async function loadExtras(track) {
    const key = resolvedKey(track)
    let cover = normalizeUrl(track.img)
    let lyric = ''

    if (track.source === 'local') {
      try {
        const media = await invoke('get_local_media', { path: track.path })
        if (typeof media?.cover === 'string' && media.cover.startsWith('data:image/')) cover = media.cover
        lyric = normalizeLyric(media?.lyric)
      } catch (_) {}
    } else {
      if (track.source === 'kw') {
        // 酷我：封面与原生歌词互不依赖，并行取；同一 songmid 零错配且少一跳
        const [pic, kwLyric] = await Promise.all([
          invoke('get_kw_pic', { songmid: track.songmid })
            .then(value => normalizeUrl(value))
            .catch(() => ''),
          tryKwLyric(track).catch(() => ''),
        ])
        cover = pic || cover
        lyric = kwLyric || lyric
      } else if (track.source === 'bili') {
        // B 站图片有防盗链，封面改走本地代理
        if (cover) {
          try {
            cover = (await invoke('proxy_image', { url: cover })) || cover
          } catch (_) {}
        }
      }

      // 平台原生封面优先，缺失时才用网易云兜底
      if (!lyric || !cover) {
        const netease = await tryNeteaseExtras(track)
        if (!lyric) lyric = netease.lyric
        if (!cover) cover = netease.cover
      }
    }

    // B 站是内置平台，封面只走内置来源，不再走自定义音源兜底
    if (!cover && getActiveId() && track.source !== 'bili') {
      try {
        const result = await invoke('source_request', { action: 'pic', info: { musicInfo: track } })
        if (result?.error) throw new Error(result.error)
        cover = normalizeUrl(result?.data ?? result)
      } catch (_) {}
    }

    // 打包后页面运行在安全上下文，远程 http 封面会被 WebView 拦截（开发预览是 http 页面不受影响），统一走本地代理
    if (/^http:\/\//.test(cover) && !cover.includes('127.0.0.1')) {
      try {
        cover = (await invoke('proxy_image', { url: cover })) || cover
      } catch (_) {}
    }

    extras.value[key] = { cover, lyric }
    // 两者都没拿到通常是临时失败（网络/代理），短时间跳过，避免重复请求
    if (!cover && !lyric) {
      delete extras.value[key]
      extrasFailedAt.set(key, Date.now())
      if (extrasFailedAt.size > EXTRAS_FAIL_LIMIT) {
        extrasFailedAt.delete(extrasFailedAt.keys().next().value)
      }
    } else {
      extrasFailedAt.delete(key)
    }
    pruneCache(extras.value, SESSION_CACHE_LIMIT, [current.value, lastTrack.value].map(resolvedKey))
    if (track.source === 'bili') {
      void invoke('debug_log', {
        text: `BILI_EXTRA id=${track.id} img=${track.img || '<none>'} cover=${cover || '<none>'} lyric=${lyric ? 'yes' : 'no'}`,
      })
    }
  }

  return { fetchExtras }
}
