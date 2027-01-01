import test from 'node:test'
import assert from 'node:assert/strict'
import { ref } from 'vue'
import { useSearch } from './useSearch.js'

// 搜索成功后会滚动结果列表，Node 环境给一个空实现即可
globalThis.document = { querySelector: () => null }

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

function setup(request, text = '晴天') {
  const keyword = ref(text)
  const error = ref('')
  const activeNav = ref('search')
  const hotWords = ref([])
  const history = []
  const api = useSearch({
    keyword,
    error,
    activeNav,
    hotWords,
    addSearchHistory: value => history.push(value),
    loadHotWords: () => {},
    request,
  })
  return { ...api, keyword, error, activeNav, history }
}

const song = (name, singer, interval = '03:00', source = 'kw') => ({
  id: `${source}:${name}:${singer}`,
  name,
  singer,
  interval,
  source,
})

const manySongs = (count, name, interval = '03:00') =>
  Array.from({ length: count }, (_, index) => song(`${name}${index}`, '周杰伦', interval))

test('搜索：过滤有声内容和无关结果', async () => {
  const { tracks, platformLabel, search } = setup(async (command, { page }) => {
    if (command !== 'search_music' || page !== 0) return []
    return [
      song('晴天', '周杰伦', '04:29'),
      song('晴天 第3集', '喜马拉雅', '08:00'),
      song('晴天 (Live)', '周杰伦', '15:00'),
      song('稻香', '周杰伦', '03:43'),
    ]
  })
  await search()
  assert.deepEqual(
    tracks.value.map(item => item.name),
    ['晴天'],
  )
  assert.equal(platformLabel.value, '酷我')
})

test('长歌名搜不到时回退主歌名', async () => {
  const { tracks, search } = setup(
    async (command, { keyword: q }) => {
      if (command !== 'search_music') return []
      return q === '蜉蝣志' ? [song('蜉蝣志', '石岩', '05:43')] : []
    },
    '蜉蝣志-《凡人修仙传》电视剧问心曲',
  )
  await search()
  assert.deepEqual(
    tracks.value.map(item => item.name),
    ['蜉蝣志'],
  )
})

test('分页：翻页替换为对应页结果并保持来源', async () => {
  const first = manySongs(20, '晴天')
  const second = [song('晴天续1', '周杰伦'), song('晴天续2', '周杰伦')]
  const { tracks, hasMore, searchPage, search, gotoPage } = setup(async (command, { page }) => {
    if (command !== 'search_music') return []
    return page === 0 ? first : second
  })
  await search()
  assert.equal(tracks.value.length, 20)
  assert.equal(hasMore.value, true)

  await gotoPage(1)
  assert.equal(searchPage.value, 1)
  assert.equal(tracks.value.length, 2)
  assert.equal(hasMore.value, false)
})

test('翻页：整页被过滤时保留已有结果', async () => {
  const first = manySongs(20, '晴天')
  const second = manySongs(20, '晴天续', '15:00')
  const { tracks, hasMore, search, gotoPage } = setup(async (command, { page }) => {
    if (command !== 'search_music') return []
    return page === 0 ? first : second
  })
  await search()
  const before = tracks.value.map(item => item.name)
  await gotoPage(1)
  assert.deepEqual(
    tracks.value.map(item => item.name),
    before,
  )
  assert.equal(hasMore.value, false)
})

test('竞态：慢的旧搜索不会覆盖新搜索', async () => {
  const { tracks, keyword, search } = setup(async (command, { keyword: query }) => {
    if (command !== 'search_music') return []
    if (query === '晴天') {
      await sleep(30)
      return [song('晴天', '周杰伦')]
    }
    return [song('稻香', '周杰伦')]
  })
  const oldSearch = search()
  keyword.value = '稻香'
  const newSearch = search()
  await Promise.all([oldSearch, newSearch])
  assert.deepEqual(
    tracks.value.map(item => item.name),
    ['稻香'],
  )
})

test('回到首页会清空关键词与当前搜索结果', async () => {
  const { tracks, keyword, searched, searchPage, hasMore, search, resetToHome } = setup(
    async (command, { page }) => (page === 0 ? manySongs(20, '晴天') : []),
  )
  await search()
  assert.equal(searched.value, true)
  assert.equal(tracks.value.length, 20)

  resetToHome()

  assert.equal(keyword.value, '')
  assert.equal(searched.value, false)
  assert.equal(tracks.value.length, 0)
  assert.equal(searchPage.value, 0)
  assert.equal(hasMore.value, false)
})

test('空关键词不发起搜索，有效关键词会写入历史', async () => {
  const { history, keyword, search } = setup(async () => [], '')
  await search()
  assert.equal(history.length, 0)

  keyword.value = '晴天'
  await search()
  assert.deepEqual(history, ['晴天'])
})

test('相关性：直接搜专辑名时保留该专辑的歌曲', async () => {
  const { tracks, search } = setup(async (command, { page }) => {
    if (command !== 'search_music' || page !== 0) return []
    return [
      { ...song('以父之名', '周杰伦'), albumName: '叶惠美' },
      { ...song('东风破', '周杰伦'), albumName: '叶惠美' },
      { ...song('双截棍', '周杰伦'), albumName: '范特西' },
    ]
  }, '叶惠美')
  await search()
  assert.deepEqual(
    tracks.value.map(item => item.name),
    ['以父之名', '东风破'],
  )
})

test('合并：酷我为主、网易云补充，同歌去重', async () => {
  const { tracks, platformLabel, search } = setup(
    async (command, { page }) => {
      if (page !== 0) return []
      if (command === 'search_music') return [song('晴天', '周杰伦', '04:29', 'kw')]
      if (command === 'search_wy') {
        return [
          song('晴天', '周杰伦', '04:29', 'wy'),
          song('安泊猜想', '周杰伦', '04:10', 'wy'),
        ]
      }
      return []
    },
    '周杰伦',
  )
  await search()
  assert.deepEqual(
    tracks.value.map(item => `${item.source}:${item.name}`),
    ['kw:晴天', 'wy:安泊猜想'],
  )
  assert.equal(platformLabel.value, '酷我 / 网易云')
})

test('歌词：歌名搜不到时按歌词兜底，并标注来源', async () => {
  const { tracks, platformLabel, search } = setup(
    async (command, args) => {
      if (command !== 'search_wy' || !args.lyric) return []
      return [
        { ...song('山丘', '李宗盛', '06:19', 'wy'), snippet: '越过山丘 虽然已白了头' },
      ]
    },
    '越过山丘 虽然已白了头',
  )
  await search()
  assert.deepEqual(
    tracks.value.map(item => item.name),
    ['山丘'],
  )
  assert.equal(tracks.value[0].snippet, '越过山丘 虽然已白了头')
  assert.equal(platformLabel.value, '网易云（按歌词匹配）')
})

test('歌词：关键词太短时不触发歌词搜索', async () => {
  let lyricCalls = 0
  const { tracks, search } = setup(async (command, args) => {
    if (args && args.lyric) lyricCalls += 1
    return []
  }, '晴天')
  await search()
  assert.equal(lyricCalls, 0)
  assert.deepEqual(tracks.value, [])
})

test('歌词：整句歌词即使普通搜索有结果，也采用歌词匹配', async () => {
  const { tracks, platformLabel, search } = setup(
    async (command, args) => {
      if (args && args.lyric) {
        return [
          { ...song('山丘', '李宗盛', '06:19', 'wy'), snippet: '越过山丘 虽然已白了头' },
        ]
      }
      // 酷我会把「越过山丘」拆出「山丘」并返回同名歌，导致普通搜索非空
      if (command === 'search_music') return [song('山丘', '李宗盛')]
      return []
    },
    '越过山丘 虽然已白了头',
  )
  await search()
  assert.deepEqual(
    tracks.value.map(item => item.name),
    ['山丘'],
  )
  assert.equal(platformLabel.value, '网易云（按歌词匹配）')
})

test('歌词：过滤 Live/翻唱版本并按原曲合并', async () => {
  const lyricLine = '越过山丘 虽然已白了头'
  const { tracks, search } = setup(
    async (command, args) => {
      if (!args || !args.lyric) return []
      return [
        { ...song('山丘 (Live)', '李宗盛', '06:20', 'wy'), snippet: lyricLine },
        { ...song('山丘', '李宗盛', '06:19', 'wy'), snippet: lyricLine },
        { ...song('山丘 （Cover 李宗盛）', '张三', '04:00', 'wy'), snippet: lyricLine },
        { ...song('山丘 (Live)', '李宗盛', '06:21', 'wy'), snippet: lyricLine },
      ]
    },
    lyricLine,
  )
  await search()
  assert.deepEqual(
    tracks.value.map(item => item.name),
    ['山丘'],
  )
})

test('歌词：首条片段不覆盖、靠后结果覆盖时仍采用歌词匹配', async () => {
  const { tracks, platformLabel, search } = setup(
    async (command, args) => {
      if (args && args.lyric) {
        // 真实接口排序：第一首只是「轻轻的看你」，目标歌在后面
        return [
          { ...song('一声叹息', '任灿', '05:16', 'wy'), snippet: '轻轻的看你' },
          { ...song('家(I)', '罗大佑', '05:06', 'wy'), snippet: '轻轻地爱你 轻轻地爱你' },
        ]
      }
      // 普通搜索只能搜到同名翻唱
      if (command === 'search_music') return [song('轻轻的爱你', '陈海鑫', '01:58', 'kw')]
      return []
    },
    '轻轻的爱你轻轻的爱你',
  )
  await search()
  assert.deepEqual(
    tracks.value.map(item => item.name),
    ['家(I)'],
  )
  assert.equal(platformLabel.value, '网易云（按歌词匹配）')
})

test('歌词：按片段贴合度排序，并剔除模糊带出的无关歌曲', async () => {
  const { tracks, search } = setup(
    async (command, args) => {
      if (args && args.lyric) {
        return [
          { ...song('一声叹息', '任灿', '05:16', 'wy'), snippet: '轻轻的看你' },
          { ...song('家(I)', '罗大佑', '05:06', 'wy'), snippet: '轻轻地爱你 轻轻地爱你' },
          { ...song('家', '侯德健', '06:20', 'wy'), snippet: '轻轻地爱你 轻轻地爱你' },
          { ...song('家I (宜花东鹿现场录音版)', '罗大佑', '04:58', 'wy'), snippet: '轻轻地爱你 轻轻地爱你' },
          { ...song('翠花', 'DP龙猪', '02:50', 'wy'), snippet: '你轻轻的来' },
          { ...song('轻轻 (Original)', '陳嫺靜', '03:32', 'wy'), snippet: '轻轻的轻轻的亲亲我' },
          { ...song('轻轻的说声爱你', '巫启贤', '03:56', 'wy'), snippet: '轻轻的说声爱你' },
        ]
      }
      if (command === 'search_music') return [song('轻轻的爱你', '陈海鑫', '01:58', 'kw')]
      return []
    },
    '轻轻的爱你轻轻的爱你',
  )
  await search()
  assert.deepEqual(
    tracks.value.map(item => item.name),
    ['家(I)', '家', '家I (宜花东鹿现场录音版)'],
  )
})

test('歌词：所有结果都不够贴合时保留原样，不返回空列表', async () => {
  const { tracks, search } = setup(
    async (command, args) => {
      if (args && args.lyric) {
        return [{ ...song('山丘', '李宗盛', '06:19', 'wy'), snippet: '完全无关的歌词' }]
      }
      return []
    },
    '越过山丘 虽然已白了头',
  )
  await search()
  assert.deepEqual(
    tracks.value.map(item => item.name),
    ['山丘'],
  )
})

test('歌词：4 字歌名不发起歌词请求', async () => {
  let lyricCalls = 0
  const { tracks, search } = setup(async (command, args) => {
    if (args && args.lyric) lyricCalls += 1
    if (command === 'search_music') return [song('富士山下', '陈奕迅')]
    return []
  }, '富士山下')
  await search()
  assert.equal(lyricCalls, 0)
  assert.deepEqual(
    tracks.value.map(item => item.name),
    ['富士山下'],
  )
})

test('歌词：去标点后达到 5 字才发起一次歌词请求', async () => {
  let lyricCalls = 0
  const { search } = setup(
    async (command, args) => {
      if (args && args.lyric) {
        lyricCalls += 1
        return [{ ...song('突然好想你', '五月天', '04:22', 'wy'), snippet: '突然好想你' }]
      }
      return []
    },
    '突然，好想你',
  )
  await search()
  assert.equal(lyricCalls, 1)
})

test('歌词：5 字歌词重复关键词再查，并能采用歌词结果', async () => {
  const keywords = []
  const { tracks, platformLabel, search } = setup(
    async (command, args) => {
      if (args && args.lyric) {
        keywords.push(args.keyword)
        return [
          { ...song('家(I)', '罗大佑', '05:06', 'wy'), snippet: '轻轻地爱你 轻轻地爱你' },
          { ...song('家', '侯德健', '06:20', 'wy'), snippet: '轻轻地爱你 轻轻地爱你' },
          { ...song('轻轻 (Original)', '陳嫺靜', '03:32', 'wy'), snippet: '轻轻的轻轻的亲亲我' },
        ]
      }
      if (command === 'search_music') return [song('轻轻的爱你', '陈海鑫', '01:58', 'kw')]
      return []
    },
    '轻轻的爱你',
  )
  await search()
  assert.deepEqual(keywords, ['轻轻的爱你轻轻的爱你'])
  assert.deepEqual(
    tracks.value.map(item => item.name),
    ['家(I)', '家'],
  )
  assert.equal(platformLabel.value, '网易云（按歌词匹配）')
})

test('歌词：命中后补搜酷我，合并影视原声版本', async () => {
  const lyricLine = '轻轻的爱你轻轻的爱你'
  const { tracks, platformLabel, search } = setup(
    async (command, args) => {
      if (args && args.lyric) {
        return [
          {
            ...song('家(I)', '罗大佑', '05:06', 'wy'),
            snippet: '轻轻地爱你 轻轻地爱你',
            coverType: 1,
            tags: ['电影《女朋友·男朋友》片尾曲'],
          },
        ]
      }
      // 酷我补搜：按「家(I)」的主歌名「家I」找回 OST 版本
      if (command === 'search_music' && args.keyword === '家I') {
        return [
          { ...song('家I (合唱版)', '梁冠华&蒋欣', '04:10', 'kw'), tags: ['《多喜一家人》电视剧片尾曲'] },
          { ...song('家I (独唱版)', '張亦江', '04:12', 'kw'), tags: ['《多喜一家人》电视剧插曲'] },
          // 同名不同曲、没有原声标注的配乐不该混进来
          song('家I', 'Falcom Sound Team jdk', '02:10', 'kw'),
        ]
      }
      return []
    },
    lyricLine,
  )
  await search()
  assert.deepEqual(
    tracks.value.map(item => item.name),
    ['家(I)', '家I (合唱版)', '家I (独唱版)'],
  )
  assert.equal(platformLabel.value, '网易云 / 酷我（按歌词匹配）')
})

test('合并：同曲去重时保留网易云的原唱标记', async () => {
  const { tracks, search } = setup(
    async (command, { page }) => {
      if (page !== 0) return []
      if (command === 'search_music') return [song('漂洋过海来看你', '娃娃', '04:20', 'kw')]
      if (command === 'search_wy') {
        return [{ ...song('漂洋过海来看你', '娃娃', '04:20', 'wy'), coverType: 1 }]
      }
      return []
    },
    '漂洋过海来看你',
  )
  await search()
  assert.equal(tracks.value.length, 1)
  assert.equal(tracks.value[0].source, 'kw')
  assert.equal(tracks.value[0].coverType, 1)
})

test('歌词：关键词是歌名且有原唱版本时，保留歌名搜索结果', async () => {
  const { tracks, platformLabel, search } = setup(
    async (command, args) => {
      if (args && args.lyric) {
        return [
          { ...song('太过遥远', '野童', '04:00', 'wy'), snippet: '漂洋过海来看你太难' },
          { ...song('漂洋过海来看你', '任贤齐/黄龄', '04:30', 'wy'), coverType: 2, snippet: '漂洋过海来看你' },
        ]
      }
      if (command === 'search_music') return [song('漂洋过海来看你', '娃娃', '04:20', 'kw')]
      if (command === 'search_wy') {
        return [{ ...song('漂洋过海来看你', '娃娃', '04:20', 'wy'), coverType: 1 }]
      }
      return []
    },
    '漂洋过海来看你',
  )
  await search()
  assert.deepEqual(
    tracks.value.map(item => item.name),
    ['漂洋过海来看你'],
  )
  assert.equal(platformLabel.value, '酷我')
})

test('歌词：歌名同时出现在歌词里时，保留歌名搜索结果', async () => {
  const { tracks, platformLabel, search } = setup(
    async (command, args) => {
      if (args && args.lyric) {
        return [
          { ...song('如果你也听说 (Live)', '茜拉/张远', '04:30', 'wy'), snippet: '如果你也听说 会不会相信我' },
          { ...song('如果你也听说 (Live版)', '张靓颖/胡彦斌', '04:20', 'wy'), snippet: '如果你也听说 会不会相信我' },
          { ...song('星星在唱歌', '司南', '03:40', 'wy'), snippet: '如果你也听说' },
        ]
      }
      if (command === 'search_music') return [song('如果你也听说', '张惠妹', '05:11', 'kw')]
      if (command === 'search_wy') {
        return [{ ...song('如果你也听说 (Live版)', '张靓颖/胡彦斌', '04:20', 'wy'), coverType: 2 }]
      }
      return []
    },
    '如果你也听说',
  )
  await search()
  assert.deepEqual(
    tracks.value.map(item => item.name),
    ['如果你也听说', '如果你也听说 (Live版)'],
  )
  assert.equal(platformLabel.value, '酷我 / 网易云')
})

test('歌词：字相同但顺序打乱时不误判为歌词搜索', async () => {
  const { tracks, platformLabel, search } = setup(
    async (command, args) => {
      if (args && args.lyric) {
        return [
          { ...song('山丘', '李宗盛', '06:19', 'wy'), snippet: '越过山丘 虽然已白了头' },
        ]
      }
      // 歌手和歌名连写：普通搜索有结果，但歌词只是字相同、顺序不同，不应按歌词匹配
      if (command === 'search_music') return [song('山丘', '李宗盛', '06:19', 'kw')]
      return []
    },
    '山丘李宗盛',
  )
  await search()
  assert.deepEqual(
    tracks.value.map(item => item.source),
    ['kw'],
  )
  assert.equal(platformLabel.value, '酷我')
})

test('容错：一个平台失败时仍展示另一个平台的结果', async () => {
  const { tracks, error, platformLabel, search } = setup(async command => {
    if (command === 'search_music') throw new Error('酷我搜索失败：请求超时')
    if (command === 'search_wy') return [song('晴天', '周杰伦', '04:29', 'wy')]
    return []
  })
  await search()
  assert.deepEqual(
    tracks.value.map(item => item.name),
    ['晴天'],
  )
  assert.equal(platformLabel.value, '网易云')
  assert.equal(error.value, '')
})

test('容错：两个平台都失败时提示搜索失败，而不是显示没有结果', async () => {
  const { tracks, error, searched, search } = setup(async () => {
    throw new Error('请求超时')
  })
  await search()
  assert.deepEqual(tracks.value, [])
  assert.equal(searched.value, true)
  assert.equal(error.value, '搜索失败，请检查网络后重试')
})

test('搜索：十几分钟的长歌保留，超长有声书仍被过滤', async () => {
  const { tracks, search } = setup(async (command, args) => {
    if (args && args.lyric) return []
    if (command === 'search_music') {
      return [
        song('劲歌. 金曲2 (情歌王)', '古巨基', '12:38', 'kw'),
        song('情歌王 第1集', '某主播', '16:00', 'kw'),
      ]
    }
    return []
  }, '情歌王')
  await search()
  assert.deepEqual(
    tracks.value.map(item => item.name),
    ['劲歌. 金曲2 (情歌王)'],
  )
})

test('相关性：长串乱码不会因为包含短歌名混进搜索结果', async () => {
  const { tracks, search } = setup(async (command, args) => {
    if (args && args.lyric) return []
    if (command === 'search_wy') return [song('ZZZZ', '99 God', '03:00', 'wy')]
    return []
  }, 'zzzzzzzzqqq')
  await search()
  assert.deepEqual(tracks.value, [])
})

test('相关性：歌手和歌名连写时仍能搜到', async () => {
  for (const query of ['周杰伦晴天', '周杰伦的晴天']) {
    const { tracks, search } = setup(async (command, args) => {
      if (args && args.lyric) return []
      if (command === 'search_music') return [song('晴天', '周杰伦', '04:29', 'kw')]
      return []
    }, query)
    await search()
    assert.deepEqual(
      tracks.value.map(item => item.name),
      ['晴天'],
      query,
    )
  }
})

test('相关性：单字歌名不会因为反向包含混进搜索结果', async () => {
  const { tracks, search } = setup(async (command, args) => {
    if (args && args.lyric) return []
    if (command === 'search_music') {
      return [
        song('爱', '某歌手', '03:20', 'kw'),
        song('轻轻的爱你', '陈海鑫', '01:58', 'kw'),
      ]
    }
    return []
  }, '轻轻的爱你')
  await search()
  assert.deepEqual(
    tracks.value.map(item => item.name),
    ['轻轻的爱你'],
  )
})

test('竞态：翻页被新搜索打断后不会卡住后续翻页', async () => {
  const { tracks, keyword, search, gotoPage, loadingMore, searchPage } = setup(
    async (command, { keyword: query, page }) => {
      if (command !== 'search_music') return []
      if (query === '晴天') {
        if (page > 0) await sleep(30)
        return manySongs(20, '晴天')
      }
      if (query === '稻香') {
        return page === 0 ? manySongs(20, '稻香') : [song('稻香番外', '周杰伦')]
      }
      return []
    },
    '晴天',
  )
  await search()
  const paging = gotoPage(1)
  await sleep(5)
  keyword.value = '稻香'
  await search()
  await paging
  assert.equal(loadingMore.value, false)
  await gotoPage(1)
  assert.equal(searchPage.value, 1)
  assert.deepEqual(
    tracks.value.map(item => item.name),
    ['稻香番外'],
  )
})
