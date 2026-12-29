export type TransferState = 'waiting' | 'sending' | 'saved' | 'failed'

export type TransferJobItem = {
  jobId: string
  entryId: number
  mediaId: number
  phoneRelativeDir: string | null
  entryDeleted?: boolean
  relativeDir: string
  fileName: string
  state: TransferState
  attempts: number
  remotePath: string | null
  lastError: string | null
  lastErrorCode: string | null
  updatedAtMs: number
}

export type TransferSnapshot = {
  waiting: number
  sending: number
  saved: number
  failed: number
  nextEligibleAtMs: number | null
  items: TransferJobItem[]
}

export const EMPTY_TRANSFER_SNAPSHOT: TransferSnapshot = {
  waiting: 0,
  sending: 0,
  saved: 0,
  failed: 0,
  nextEligibleAtMs: null,
  items: [],
}

export function transferStateLabel(state: TransferState, errorCode?: string | null): string {
  if (state === 'sending') return '传输中'
  if (state === 'saved') return '已存电脑'
  if (state === 'failed') return '失败'
  if (errorCode === 'OFFLINE') return '等待连接'
  return '待传'
}

export function formatRelativeDir(relativeDir: string): string {
  return relativeDir
    .split('/')
    .map((part) => part.trim())
    .filter(Boolean)
    .join(' / ')
}

export function summarizeQueueHeadline(snapshot: TransferSnapshot): string {
  const total = snapshot.waiting + snapshot.sending + snapshot.saved + snapshot.failed
  if (total === 0) return '暂无传输任务'
  if (snapshot.sending > 0) return '正在补传到电脑'
  if (snapshot.failed > 0) return '有 ' + snapshot.failed + ' 张失败，可重试'
  if (snapshot.waiting > 0) return '待传 ' + snapshot.waiting + ' 张'
  return '传输完成'
}

export function computeNextFlushDelayMs(snapshot: TransferSnapshot, nowMs: number): number | null {
  if (snapshot.waiting <= 0 || snapshot.sending > 0) return null
  if (snapshot.nextEligibleAtMs == null) return 0
  return Math.max(0, snapshot.nextEligibleAtMs - nowMs)
}
