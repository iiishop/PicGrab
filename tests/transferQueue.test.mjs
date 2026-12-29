import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  computeNextFlushDelayMs,
  EMPTY_TRANSFER_SNAPSHOT,
  formatRelativeDir,
  summarizeQueueHeadline,
  transferStateLabel,
} from '../src/transferQueue.ts'

test('transfer queue headline and labels accurately reflect waiting, sending, failed, and saved states', () => {
  assert.equal(summarizeQueueHeadline(EMPTY_TRANSFER_SNAPSHOT), '暂无传输任务')
  assert.equal(
    summarizeQueueHeadline({ ...EMPTY_TRANSFER_SNAPSHOT, waiting: 2, saved: 1 }),
    '待传 2 张',
  )
  assert.equal(
    summarizeQueueHeadline({ ...EMPTY_TRANSFER_SNAPSHOT, waiting: 1, sending: 1, saved: 1 }),
    '正在补传到电脑',
  )
  assert.equal(
    summarizeQueueHeadline({ ...EMPTY_TRANSFER_SNAPSHOT, saved: 3, failed: 1 }),
    '有 1 张失败，可重试',
  )
  assert.equal(
    summarizeQueueHeadline({ ...EMPTY_TRANSFER_SNAPSHOT, saved: 4 }),
    '传输完成',
  )
  assert.equal(transferStateLabel('waiting', 'OFFLINE'), '等待连接')
  assert.equal(transferStateLabel('waiting', null), '待传')
  assert.equal(transferStateLabel('failed', 'ACCESS_DENIED'), '失败')
  assert.equal(transferStateLabel('saved', null), '已存电脑')
})

test('relative directory formatting preserves full multi-level parent context and flush delay honors undo hold', () => {
  assert.equal(formatRelativeDir('收藏/角色/甲/立绘'), '收藏 / 角色 / 甲 / 立绘')
  assert.equal(formatRelativeDir('/收藏/角色/乙/立绘/'), '收藏 / 角色 / 乙 / 立绘')
  assert.equal(
    computeNextFlushDelayMs({ ...EMPTY_TRANSFER_SNAPSHOT, waiting: 1, nextEligibleAtMs: 5500 }, 2000),
    3500,
  )
  assert.equal(
    computeNextFlushDelayMs({ ...EMPTY_TRANSFER_SNAPSHOT, waiting: 1, nextEligibleAtMs: 1000 }, 2000),
    0,
  )
  assert.equal(
    computeNextFlushDelayMs({ ...EMPTY_TRANSFER_SNAPSHOT, waiting: 1, sending: 1, nextEligibleAtMs: 1000 }, 2000),
    null,
  )
})
