import test from 'node:test'
import assert from 'node:assert/strict'
import { DAILY_LYRICS, dateKey, pickDailyLyric } from './dailyLyric.js'

test('每日歌词：同一天返回同一句', () => {
  const morning = new Date(2026, 11, 21, 8, 0)
  const evening = new Date(2026, 11, 21, 23, 30)
  assert.deepEqual(pickDailyLyric(morning), pickDailyLyric(evening))
})

test('每日歌词：相邻两天切换到不同句子', () => {
  const today = pickDailyLyric(new Date(2026, 11, 21))
  const tomorrow = pickDailyLyric(new Date(2026, 11, 22))
  assert.notEqual(today.text, tomorrow.text)
})

test('每日歌词：内置池内容完整且不重复', () => {
  assert.ok(DAILY_LYRICS.length >= 10)
  const texts = new Set(DAILY_LYRICS.map(item => item.text))
  assert.equal(texts.size, DAILY_LYRICS.length)
  for (const item of DAILY_LYRICS) {
    assert.ok(item.text.trim().length >= 4)
    assert.ok(item.from.trim().length > 0)
  }
})

test('日期键按本地时间补零', () => {
  assert.equal(dateKey(new Date(2026, 0, 5)), '2026-01-05')
  assert.equal(dateKey(new Date(2026, 11, 21)), '2026-12-21')
})
