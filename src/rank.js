import { cleanMatchName, normalizeMatchText } from './match.js'

// 搜索结果排序：原唱、影视原声优先，Live/翻唱/伴奏等版本降权（只降权不删除）。
// 酷我没有原唱标记，只能靠歌名/专辑里的版本词近似，两个平台的顺序可能略有不同。
// 伴奏、纯音乐这类压根不是演唱版本，压得比 Live/翻唱更靠后
const STRONG_NOISE = /伴奏|纯音乐|铃声|试听|片段|dj|remix|钢琴版|抖音|清唱|加速版|慢速版|氛围版/i
const MILD_NOISE = /live|cover|翻唱|现场|合唱版|女声版|男声版|童声版/i

// 影视原声说明：网易云 alia、酷我 SUBTITLE，形如「电影《爱情呼叫转移》主题曲」。
// 综艺不算原声：综艺标签基本都是节目里的 Live 翻唱，不能因此免掉 Live 降权
const SCREEN_TAG = /电影|电视剧|剧集|主题曲|插曲|片尾曲|片头曲|原声|ost|动画|动漫/i

// 直接隐藏的版本：器乐伴奏、二次加工、明确翻唱。Live/现场只降权不隐藏（有人专门想听现场）
const PURE_VERSION = /伴奏|纯音乐|钢琴版|钢琴曲|纯享|铃声|片段|试听|instrumental|间奏|\bbeat\b/i
const DJ_VERSION = /\bdj\b|抖音|remix|加速版|慢速版|车载|0\.\d+x/i
const COVER_VERSION = /cover|翻唱|翻自|原唱/i
// 括号里的「xx版」都是变体（兼容「(女声版))」这种多写一个括号的）；带 Live/现场的保留
const ALT_VERSION = /版[)）]+\s*$/i

// 是否是影视原声：网易云 alia、酷我 SUBTITLE，或者专辑名带「原声带 / OST」
export function isScreenTrack(track) {
  const tags = Array.isArray(track?.tags) ? track.tags.join(' ') : ''
  return SCREEN_TAG.test(tags) || SCREEN_TAG.test(track?.albumName || '')
}

// 判断一条结果是否属于要隐藏的版本，歌名和平台给的标签都看
export function isHiddenVersion(track) {
  const name = track?.name || ''
  const tags = Array.isArray(track?.tags) ? track.tags.join(' ') : ''
  const text = [name, tags].filter(Boolean).join(' ')
  if (PURE_VERSION.test(text) || DJ_VERSION.test(text) || COVER_VERSION.test(text)) return true
  // 影视原声里的「合唱版」「独唱版」是正片用的版本，不算需要隐藏的变体
  if (isScreenTrack(track)) return false
  return ALT_VERSION.test(name) && !/live|现场/i.test(name)
}

// 隐藏版本后再兜底：一条都不剩时退回全部，不足 minVisible 条时用被隐藏的版本补齐
export function visibleTracks(ranked, minVisible = 0) {
  const visible = []
  const hidden = []
  for (const track of ranked) (isHiddenVersion(track) ? hidden : visible).push(track)
  if (!visible.length) return hidden
  if (visible.length >= minVisible) return visible
  return [...visible, ...hidden.slice(0, minVisible - visible.length)]
}

// 版本与原声的加权，与关键词无关，歌词结果排序也复用这套权重
export function trackBonus(track) {
  let bonus = 0
  const name = track?.name || ''
  const album = track?.albumName || ''
  // 网易云的原唱标记：1 原唱、2 翻唱、其余未知。
  // 原唱只加 2 分：同名不同曲的原创歌也会被标成原唱，不能让它的标记压过酷我排在前面的原曲
  if (track?.coverType === 1) bonus += 2
  else if (track?.coverType === 2) bonus -= 3
  const tags = Array.isArray(track?.tags) ? track.tags.join(' ') : ''
  const noise = `${name} ${album}`
  // 酷我的综艺 Live 版常带「电视剧」等错误标签，Live/现场/翻唱不能靠原声标签免掉版本降权
  const liveOrCover = /live|现场|翻唱|cover/i.test(noise)
  const screen = (SCREEN_TAG.test(tags) || SCREEN_TAG.test(album)) && !liveOrCover
  if (screen) bonus += 2
  // 影视原声里的「合唱版」「独唱版」是正片用的版本，不按版本噪声降权
  if (!screen) {
    if (STRONG_NOISE.test(noise)) bonus -= 4
    else if (MILD_NOISE.test(noise)) bonus -= 3
  }
  return bonus
}

// 按「原唱/原声 + 歌名匹配度 + 版本噪声」排序，同分保持原顺序（酷我在前），
// 再隐藏器乐/二次加工/明确翻唱；歌名搜索不足 5 条时用被隐藏的版本补齐
export function rankSearchTracks(list, keyword, minVisible = 5) {
  const key = normalizeMatchText(cleanMatchName(keyword))
  const ranked = (Array.isArray(list) ? list : [])
    .map((track, index) => {
      const name = normalizeMatchText(cleanMatchName(track?.name))
      const album = normalizeMatchText(track?.albumName)
      const exact = Boolean(key) && name === key
      // 专辑名完全一致时同样抵消原唱标记：同名翻唱专辑不能压过原专辑
      const albumExact = Boolean(key) && album === key
      let score = trackBonus(track)
      // 歌名/专辑名完全一致时抵消原唱标记的加分：同名不同曲的原创歌也会被标成原唱，
      // 不能让它压过酷我排在前面的同名原曲（如周杰伦《稻香》）
      if ((exact || albumExact) && track?.coverType === 1) score -= 2
      // 歌名完全一致加 4 分，压过「只包含关键词 + 影视原声/原唱加分」的条目（如搜「夜曲」时的《月半小夜曲》）
      if (exact) score += 4
      else if (key && name.includes(key)) score += 1
      return { track, index, score }
    })
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map(item => item.track)
  return visibleTracks(ranked, minVisible)
}
