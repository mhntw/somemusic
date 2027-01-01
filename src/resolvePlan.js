// 播放解析链路的策略判定：只做判断，不访问网络、不读写响应式状态。
// 抽出来是为了让这些分支能被单元测试覆盖——解析相关的回归几乎都发生在这里。

import { resolvedKey } from './utils.js'

// 音质尝试顺序：非会员常拿不到 320k，但同一首歌的 128k 可以播，
// 所以高音质失败后再降一档重试一次
export function qualityAttempts(quality) {
  return quality === '320k' ? ['320k', '128k'] : [quality]
}

// 只有「脚本正常响应却没有可用地址」才值得降档重试；
// 超时、网络错误说明脚本本身有问题，换成 128k 一样失败；
// 429/限流是服务端临时拒绝，立刻降档再请求只会继续被限流，也不能重试
export function isDowngradeRetryable(response) {
  if (!response) return false
  if (response.error) {
    if (/\b429\b|too many requests|rate limit|频繁|限流/i.test(String(response.error))) {
      return false
    }
    return true
  }
  return !response.url
}

// 上次靠 B站兜底播放的记忆只用于提速：酷我/网易云在音源健康时仍先走在线线路，
// 不能把一次临时故障固化成长期音质降级
export function preferOnlineRoute({ source, hasSource, circuitOpen }) {
  return ['kw', 'wy'].includes(source) && Boolean(hasSource) && !circuitOpen
}

// 全部来源失败时的提示：保留每个来源的具体原因，便于区分「没版权」和「网络问题」
export function formatResolveFailure({ isKw, errors }) {
  const platform = isKw ? '酷我' : '音源'
  return `${platform}无法播放，${errors || '未返回可用地址'}，B站也未匹配到可播放内容`
}

// 起播后是否值得提前解析下一首：解析链是切歌的主要等待来源，
// 提前把地址放进缓存，切歌时就能直接起播。只预热真正划算的情况：
// 本地文件不需要解析；与本曲相同或已有未过期缓存时不必重复请求；
// 音源熔断时提前请求只会白等一次超时，留给真正的切歌去走完整链路
export function shouldPrefetchTrack({ next, current, cached, circuitOpen }) {
  if (!next?.id) return false
  if (next.source === 'local') return false
  if (current?.id && resolvedKey(next) === resolvedKey(current)) return false
  if (cached) return false
  return !circuitOpen
}
