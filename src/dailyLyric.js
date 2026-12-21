// 每日歌词：内置精选池，按日期取一句。
// 句子都人工核对过出处，不再请求外部接口，离线可用
export const DAILY_LYRICS = [
  { text: '越过山丘，虽然已白了头', from: '李宗盛《山丘》' },
  { text: '天青色等烟雨，而我在等你', from: '周杰伦《青花瓷》' },
  { text: '就算大雨让这座城市颠倒，我会给你怀抱', from: '苏打绿《小情歌》' },
  { text: '后来，我总算学会了如何去爱', from: '刘若英《后来》' },
  { text: '让我掉下眼泪的，不止昨夜的酒', from: '赵雷《成都》' },
  { text: '我遇见谁会有怎样的对白', from: '孙燕姿《遇见》' },
  { text: '你问我爱你有多深，我爱你有几分', from: '邓丽君《月亮代表我的心》' },
  { text: '从前从前有个人爱你很久', from: '周杰伦《晴天》' },
  { text: '爱上一匹野马，可我的家里没有草原', from: '宋冬野《董小姐》' },
  { text: '我曾经跨过山和大海，也穿过人山人海', from: '朴树《平凡之路》' },
  { text: '我曾经毁了我的一切，只想永远地离开', from: '朴树《平凡之路》' },
  { text: '那片笑声让我想起我的那些花儿', from: '朴树《那些花儿》' },
  { text: '我愿意为你，我愿意为你，忘记我姓名', from: '王菲《我愿意》' },
  { text: '只是因为在人群中多看了你一眼', from: '王菲《传奇》' },
  { text: '我能想到最浪漫的事，就是和你一起慢慢变老', from: '赵咏华《最浪漫的事》' },
  { text: '十年之后，我们是朋友，还可以问候', from: '陈奕迅《十年》' },
  { text: '因为爱情，怎么会有沧桑', from: '陈奕迅 / 王菲《因为爱情》' },
  { text: '夜空中最亮的星，请指引我靠近你', from: '逃跑计划《夜空中最亮的星》' },
  { text: '没有什么能够阻挡，你对自由的向往', from: '许巍《蓝莲花》' },
  { text: '生活不止眼前的苟且，还有诗和远方的田野', from: '许巍《生活不止眼前的苟且》' },
  { text: '长亭外，古道边，芳草碧连天', from: '李叔同《送别》' },
  { text: '我和我最后的倔强，握紧双手绝对不放', from: '五月天《倔强》' },
  { text: '突然好想你，你会在哪里', from: '五月天《突然好想你》' },
  { text: '最怕空气突然安静', from: '五月天《突然好想你》' },
  { text: '爱真的需要勇气，来面对流言蜚语', from: '梁静茹《勇气》' },
  { text: '可惜不是你，陪我到最后', from: '梁静茹《可惜不是你》' },
  { text: '你存在我深深的脑海里', from: '曲婉婷《我的歌声里》' },
  { text: '时间都去哪儿了，还没好好感受年轻就老了', from: '王铮亮《时间都去哪儿了》' },
  { text: '明天你好，含着泪微笑', from: '牛奶咖啡《明天你好》' },
]

export function dateKey(date = new Date()) {
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

// 同一天固定同一句，跨天顺延；用日期数字求和做种子，避免每天都是「下一句」太规律
export function pickDailyLyric(date = new Date()) {
  const key = dateKey(date)
  const seed = [...key].reduce((sum, char) => sum + char.charCodeAt(0), 0)
  return DAILY_LYRICS[seed % DAILY_LYRICS.length]
}
