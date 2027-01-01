import { ref } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { downloadFileName, friendlyError, resolvedKey, sameTrack, saveJson } from './utils.js'

const DOWNLOADS_KEY = 'some-music-downloads'
// 下载记录只保留最近 300 条，避免长期使用占满 localStorage
const DOWNLOADS_LIMIT = 300

// 下载记录只保存已完成的歌曲（带本地路径），它同时是应用内播放已下载歌曲的入口。
// 下载中状态只保存在本次会话内存里，不做队列、进度、取消和重试。
export function useDownloads(options = {}) {
  const { resolveTrackUrl, fetchExtras, extras, playTrack, request = invoke, onError } = options

  const downloads = ref([])
  // 正在下载的曲目 key：只用于按钮显示“下载中…”和防止重复点击
  const pendingKeys = ref(new Set())

  function loadDownloads() {
    try {
      const raw = localStorage.getItem(DOWNLOADS_KEY)
      const parsed = raw ? JSON.parse(raw) : []
      if (Array.isArray(parsed)) {
        downloads.value = parsed
          // 旧版本的失败/取消记录没有 path，加载时直接丢弃
          .filter(item => item?.id && item?.name && item?.path)
          .map(item => ({
            id: item.id,
            name: item.name,
            singer: item.singer || '',
            albumName: item.albumName || '',
            source: item.source || '',
            songmid: item.songmid || '',
            interval: item.interval || '',
            img: item.img || '',
            path: item.path,
          }))
          .slice(0, DOWNLOADS_LIMIT)
      }
    } catch (_) {}
  }

  function saveDownloads() {
    if (downloads.value.length > DOWNLOADS_LIMIT) {
      downloads.value = downloads.value.slice(0, DOWNLOADS_LIMIT)
    }
    saveJson(DOWNLOADS_KEY, downloads.value)
  }

  // 本地曲目没有下载意义；已下载/下载中只展示状态，不重复触发
  function downloadStateOf(track) {
    if (!track || track.source === 'local') return 'hidden'
    if (pendingKeys.value.has(resolvedKey(track))) return 'busy'
    return downloads.value.some(entry => sameTrack(entry, track)) ? 'done' : 'idle'
  }

  async function downloadTrack(track) {
    if (!track?.id || downloadStateOf(track) !== 'idle') return
    const key = resolvedKey(track)
    pendingKeys.value.add(key)
    try {
      const { url } = await resolveTrackUrl(track)
      await fetchExtras(track)
      const extra = extras.value[key] || {}
      const path = await request('download_music', {
        url,
        fileName: downloadFileName(track, url),
        dir: null,
        coverUrl: extra.cover || null,
        lyric: extra.lyric || null,
        title: track.name || null,
        artist: track.singer || null,
        album: track.albumName || null,
      })
      if (!path) throw new Error('未返回保存路径')
      downloads.value = [
        {
          id: track.id,
          name: track.name,
          singer: track.singer || '',
          albumName: track.albumName || '',
          source: track.source || '',
          songmid: track.songmid || '',
          interval: track.interval || '',
          img: track.img || '',
          path,
        },
        ...downloads.value.filter(item => !sameTrack(item, track)),
      ]
      saveDownloads()
    } catch (e) {
      onError?.('下载失败：' + friendlyError(e))
    } finally {
      pendingKeys.value.delete(key)
    }
  }

  // 点击已下载的文件：和以前一致，插到当前曲之后播放，不替换整个队列
  function playDownload(item) {
    if (!item?.path) return
    const track = {
      id: item.id,
      name: item.name,
      singer: item.singer,
      albumName: item.albumName || '',
      interval: item.interval || '',
      source: 'local',
      path: item.path,
    }
    playTrack(track)
  }

  // 只移除下载记录，不删除磁盘文件
  function removeDownload(item) {
    if (!item) return
    downloads.value = downloads.value.filter(candidate => !sameTrack(candidate, item))
    saveDownloads()
  }

  function clearDownloads() {
    downloads.value = []
    saveDownloads()
  }

  loadDownloads()

  return {
    downloads,
    downloadStateOf,
    downloadTrack,
    playDownload,
    removeDownload,
    clearDownloads,
  }
}
