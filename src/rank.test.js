import test from 'node:test'
import assert from 'node:assert/strict'
import { isHiddenVersion, rankSearchTracks, trackBonus } from './rank.js'

const track = (name, extra = {}) => ({
  id: name,
  name,
  singer: '某歌手',
  albumName: '某专辑',
  source: 'wy',
  ...extra,
})

test('排序：原唱排在翻唱之前', () => {
  const list = [
    track('晴天', { coverType: 2, singer: '翻唱歌手' }),
    track('晴天', { coverType: 1, singer: '周杰伦' }),
  ]
  assert.deepEqual(
    rankSearchTracks(list, '晴天').map(item => item.singer),
    ['周杰伦', '翻唱歌手'],
  )
})

test('排序：影视原声排在普通版本之前', () => {
  const list = [
    track('凉凉', { singer: '某翻唱' }),
    track('凉凉', { singer: '杨宗纬', tags: ['电视剧《三生三世十里桃花》片尾曲'] }),
  ]
  assert.deepEqual(
    rankSearchTracks(list, '凉凉').map(item => item.singer),
    ['杨宗纬', '某翻唱'],
  )
})

test('排序：Live 版降权到普通版本之后', () => {
  const list = [track('富士山下 (Live)', { singer: '演唱会版' }), track('富士山下', { singer: '录音室' })]
  assert.deepEqual(
    rankSearchTracks(list, '富士山下').map(item => item.singer),
    ['录音室', '演唱会版'],
  )
})

test('排序：歌名完全一致优先于只包含关键词', () => {
  const list = [track('晴天续集'), track('晴天')]
  assert.deepEqual(
    rankSearchTracks(list, '晴天').map(item => item.name),
    ['晴天', '晴天续集'],
  )
})

test('排序：完全一致压过带原声加分的包含匹配', () => {
  const list = [
    track('月半小夜曲', { singer: '李克勤', tags: ['电视剧《某剧》主题曲'] }),
    track('夜曲', { singer: '周杰伦' }),
  ]
  assert.deepEqual(
    rankSearchTracks(list, '夜曲').map(item => item.name),
    ['夜曲', '月半小夜曲'],
  )
})

test('排序：搜专辑名时原专辑排在同名翻唱专辑之前', () => {
  const list = [
    track('以父之名', { source: 'kw', singer: '周杰伦', albumName: '叶惠美' }),
    track('梯田', { source: 'wy', singer: '王珏子乔', albumName: '叶惠美', coverType: 1 }),
  ]
  assert.deepEqual(
    rankSearchTracks(list, '叶惠美').map(item => item.singer),
    ['周杰伦', '王珏子乔'],
  )
})

test('排序：同分保持原顺序，不改变合并后的平台次序', () => {
  const list = [track('晴天', { singer: '第一位' }), track('晴天', { singer: '第二位' })]
  assert.deepEqual(
    rankSearchTracks(list, '晴天').map(item => item.singer),
    ['第一位', '第二位'],
  )
})

test('加权：原唱、翻唱与影视原声的分数方向正确', () => {
  assert.equal(trackBonus(track('晴天', { coverType: 1 })), 2)
  assert.equal(trackBonus(track('晴天', { coverType: 2 })), -3)
  assert.equal(trackBonus(track('晴天', { tags: ['电影《某片》主题曲'] })), 2)
  // 伴奏不是演唱版本，压得比 Live 更靠后；Live 即使标了原唱也不该压过录音室版
  assert.equal(trackBonus(track('晴天 (伴奏)', { coverType: 1 })), -2)
  assert.equal(trackBonus(track('晴天 (Live)', { coverType: 1 })), -1)
})

test('排序：综艺 Live 版不因「综艺」标签加分，原唱排在前面', () => {
  const list = [
    track('如果你也听说 (Live|典藏)', { singer: '那英', tags: ['《歌手2024》综艺'] }),
    track('如果你也听说', { singer: '张惠妹' }),
  ]
  assert.deepEqual(
    rankSearchTracks(list, '如果你也听说').map(item => item.singer),
    ['张惠妹', '那英'],
  )
})

test('排序：同名不同曲的原唱标记不压过酷我原曲', () => {
  // 合并后的顺序：酷我在前，网易云在后
  const sunny = [
    track('晴天', { source: 'kw', singer: '周杰伦', tags: ['《左手上篮》动画片尾曲'] }),
    track('晴天', { source: 'wy', singer: '空匪', coverType: 1 }),
  ]
  const rice = [
    track('稻香', { source: 'kw', singer: '周杰伦' }),
    track('稻香', { source: 'wy', singer: '大宥', coverType: 1 }),
  ]
  assert.deepEqual(
    rankSearchTracks(sunny, '晴天').map(item => item.singer),
    ['周杰伦', '空匪'],
  )
  assert.deepEqual(
    rankSearchTracks(rice, '稻香').map(item => item.singer),
    ['周杰伦', '大宥'],
  )
})

test('排序：带错误电视剧标签的 Live 版仍按 Live 降权', () => {
  const list = [
    track('如果你也听说 (Live)', {
      singer: '孙伯纶',
      tags: ['《中国好声音》综艺', '《梦响新歌声》电视剧'],
    }),
    track('如果你也听说', { singer: '张惠妹' }),
  ]
  assert.deepEqual(
    rankSearchTracks(list, '如果你也听说').map(item => item.singer),
    ['张惠妹', '孙伯纶'],
  )
  assert.equal(trackBonus(track('晴天 (Live)', { tags: ['《某剧》电视剧'] })), -3)
})

test('隐藏：伴奏、DJ、抖音和明确翻唱不展示', () => {
  const list = [
    ...['a', 'b', 'c', 'd', 'e', 'f'].map(singer => track('晴天', { singer })),
    track('晴天 (伴奏)'),
    track('晴天 (DJ版)'),
    track('晴天（抖音热播男声）'),
    track('晴天 (Cover 周杰伦)'),
    track('晴天（史詩版）'),
    track('晴天 (原唱 周杰伦)'),
  ]
  assert.deepEqual(
    rankSearchTracks(list, '晴天').map(item => item.singer),
    ['a', 'b', 'c', 'd', 'e', 'f'],
  )
})

test('兜底：干净结果不足 5 条时用被隐藏的版本补齐', () => {
  const list = [
    track('晴天', { singer: 'a' }),
    track('晴天', { singer: 'b' }),
    track('晴天 (伴奏)'),
    track('晴天 (DJ版)'),
    track('晴天 (Cover 周杰伦)'),
  ]
  const result = rankSearchTracks(list, '晴天')
  assert.equal(result.length, 5)
  assert.deepEqual(
    result.slice(0, 2).map(item => item.singer),
    ['a', 'b'],
  )
})

test('Live 版不隐藏，只降权', () => {
  const list = [track('晴天 (Live)', { singer: 'live' }), track('晴天', { singer: 'studio' })]
  assert.deepEqual(
    rankSearchTracks(list, '晴天').map(item => item.singer),
    ['studio', 'live'],
  )
})

test('隐藏：影视原声里的「合唱版」「独唱版」保留', () => {
  assert.equal(isHiddenVersion(track('家I (合唱版)', { tags: ['《多喜一家人》电视剧片尾曲'] })), false)
  // 没有标签、但专辑名带「原声带」的也算影视原声，同样不隐藏
  assert.equal(isHiddenVersion(track('家I (合唱版)', { albumName: '多喜一家人 影视原声带' })), false)
  assert.equal(isHiddenVersion(track('家I (合唱版)')), true)
})
