import test from 'node:test'
import assert from 'node:assert/strict'
import { ref } from 'vue'
import { useDownloads } from './useDownloads.js'

// 下载记录会写 localStorage，Node 环境用内存实现
const store = new Map()
globalThis.localStorage = {
  getItem: key => (store.has(key) ? store.get(key) : null),
  setItem: (key, value) => store.set(key, String(value)),
  removeItem: key => store.delete(key),
  clear: () => store.clear(),
}

const track = {
  id: '1',
  name: '晴天',
  singer: '周杰伦',
  albumName: '叶惠美',
  source: 'kw',
  songmid: '1',
  interval: '4:29',
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

function setup(overrides = {}) {
  const played = []
  const errors = []
  const api = useDownloads({
    resolveTrackUrl: async () => ({ url: 'https://a/1.mp3' }),
    fetchExtras: async () => {},
    extras: ref({ 'kw:1': { cover: 'https://c/1.jpg', lyric: '[00:00]晴天' } }),
    playTrack: item => played.push(item),
    request: async () => '/tmp/晴天.mp3',
    onError: message => errors.push(message),
    ...overrides,
  })
  return { api, played, errors }
}

test('下载完成后记录保存路径并进入已下载状态', async () => {
  store.clear()
  const calls = []
  const { api } = setup({
    request: async (command, args) => {
      calls.push({ command, args })
      return '/tmp/晴天.mp3'
    },
  })
  assert.equal(api.downloadStateOf(track), 'idle')
  api.downloadTrack(track)
  assert.equal(api.downloadStateOf(track), 'busy')

  await sleep(10)
  assert.equal(api.downloadStateOf(track), 'done')
  assert.equal(api.downloads.value.length, 1)
  assert.equal(api.downloads.value[0].path, '/tmp/晴天.mp3')
  assert.equal(api.downloads.value[0].source, 'kw')
  // 下载命令不再需要 taskId，封面和歌词直接作为标签写入
  assert.equal(calls.length, 1)
  assert.equal(calls[0].command, 'download_music')
  assert.equal(calls[0].args.url, 'https://a/1.mp3')
  assert.equal(calls[0].args.coverUrl, 'https://c/1.jpg')
  assert.equal(calls[0].args.lyric, '[00:00]晴天')
  assert.equal('taskId' in calls[0].args, false)
})

test('下载中重复点击不会重复发起请求', async () => {
  store.clear()
  let requests = 0
  const { api } = setup({
    request: async () => {
      requests += 1
      await sleep(5)
      return '/tmp/晴天.mp3'
    },
  })
  api.downloadTrack(track)
  api.downloadTrack(track)
  assert.equal(api.downloadStateOf(track), 'busy')
  await sleep(15)
  assert.equal(requests, 1)
  assert.equal(api.downloads.value.length, 1)
  assert.equal(api.downloadStateOf(track), 'done')
})

test('下载失败时提示错误且不写入记录', async () => {
  store.clear()
  const { api, errors } = setup({
    request: async () => {
      throw new Error('HTTP status 500')
    },
  })
  api.downloadTrack(track)
  await sleep(10)
  assert.equal(api.downloads.value.length, 0)
  assert.equal(api.downloadStateOf(track), 'idle')
  assert.equal(errors.length, 1)
  assert.match(errors[0], /^下载失败：/)
})

test('加载旧记录时只保留已完成（带路径）的歌曲', () => {
  store.clear()
  store.set(
    'some-music-downloads',
    JSON.stringify([
      { id: 'kw:1', name: '晴天', singer: '周杰伦', source: 'kw', status: 'done', progress: 100, path: '/tmp/1.mp3' },
      { id: 'kw:2', name: '失败曲', source: 'kw', status: 'error', progress: 0, path: '', message: '超时' },
      { id: 'kw:3', name: '下载中', source: 'kw', status: 'downloading', progress: 30, path: '' },
    ]),
  )
  const { api } = setup()
  assert.equal(api.downloads.value.length, 1)
  assert.equal(api.downloads.value[0].path, '/tmp/1.mp3')
  assert.equal('status' in api.downloads.value[0], false)
})

test('播放已下载歌曲时转为本地文件曲目', async () => {
  store.clear()
  const { api, played } = setup()
  api.downloadTrack(track)
  await sleep(10)
  api.playDownload(api.downloads.value[0])
  assert.equal(played.length, 1)
  assert.equal(played[0].source, 'local')
  assert.equal(played[0].path, '/tmp/晴天.mp3')
  assert.equal(played[0].name, '晴天')
})

test('移除和清空记录只改列表不删文件', async () => {
  store.clear()
  const { api } = setup()
  api.downloadTrack(track)
  await sleep(10)
  api.removeDownload(api.downloads.value[0])
  assert.equal(api.downloads.value.length, 0)
  assert.equal(JSON.parse(store.get('some-music-downloads')).length, 0)

  api.downloadTrack(track)
  await sleep(10)
  api.clearDownloads()
  assert.equal(api.downloads.value.length, 0)
})

test('本地曲目不提供下载入口', () => {
  store.clear()
  const { api } = setup()
  assert.equal(api.downloadStateOf({ id: 'local:/tmp/a.mp3', source: 'local', path: '/tmp/a.mp3' }), 'hidden')
})
