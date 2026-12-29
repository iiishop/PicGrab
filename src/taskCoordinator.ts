import { commitBatch, undoBatch, type BatchReceipt, type Scope } from './batch'
import type { Directory, PicGrabPhoto, PicGrabStore } from './native/picgrabPlugin'
import type { SortChoice } from './Sorter'

export type TaskKind = 'sort' | 'return' | 'defer' | 'restore' | 'copy' | 'delete' | 'undo'
export type TaskEntryState = 'pending' | 'running' | 'succeeded' | 'failed'

export type TaskEntry = {
  photo: PicGrabPhoto
  state: TaskEntryState
  receipt?: BatchReceipt
  error?: unknown
  errorMessage?: string
}

export type ActiveTask = {
  id: number
  journalKey: string
  opSeq: number
  batchNo: number
  kind: TaskKind
  title: string
  sourceScope: Scope
  sourcePath: string
  targetDirectoryId: number | null
  targetDeferred: boolean
  viaDirectoryId?: number
  targetPath?: string
  leavesSource: boolean
  affectedDirectoryIds: number[]
  entries: TaskEntry[]
  startedAtMs: number
  batch: boolean
  choice?: SortChoice
  undoOfBatchNo?: number
  undoOriginPath?: string
  retryOfBatchNo?: number
}

export type CompletedReceipt = {
  id: number
  opSeq: number
  batchNo: number
  sourceScope: Scope
  sourcePath: string
  targetPath?: string
  summaryLabel: string
  entries: BatchReceipt[]
  scroll?: { before: number; directoryId: number | null; deferred: boolean }
  message: string
  choice: SortChoice
  directories: Directory[]
  batch: boolean
  completedAtMs: number
  end: number
  retryOfBatchNo?: number
}

export type FailedTask = {
  id: number
  opSeq: number
  batchNo: number
  kind: Exclude<TaskKind, 'undo'>
  title: string
  sourceScope: Scope
  sourcePath: string
  choice: SortChoice
  batch: boolean
  succeededCount: number
  failed: { photo: PicGrabPhoto; error: unknown; message: string }[]
  failedAtMs: number
}

export type EntryLock = {
  taskId: number
  batchNo: number
  title: string
  reason: string
}

export type InterruptedRecovery = {
  batchNo: number
  kind: TaskKind
  title: string
  sourcePath: string
  totalCount: number
  confirmedCount: number
  remainingCount: number
  summary: string
}

export type PendingCounts = {
  byDirectory: Map<number, number>
  toDeferred: number
  totalRemaining: number
}

export type TaskSnapshot = {
  activeTasks: ActiveTask[]
  receipts: CompletedReceipt[]
  failedTasks: FailedTask[]
  recoveries: InterruptedRecovery[]
  busyEntries: Map<number, string>
  pending: PendingCounts
  processing: boolean
}

export type TaskStorage = {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

type PersistedUndoEntry =
  | {
      kind: 'move'
      entryId: number
      fromDirectoryId: number | null
      toDirectoryId: number | null
      toDeferred: boolean
    }
  | {
      kind: 'copy'
      entryId: number
      sourceEntryId: number
    }
  | {
      kind: 'delete'
      entryId: number
      toDirectoryId: number | null
      toDeferred: boolean
    }
  | {
      kind: 'defer'
      entryId: number
    }
  | {
      kind: 'restore'
      entryId: number
    }

type PersistedTaskRecord = {
  id: number
  journalKey?: string
  batchNo: number
  kind: TaskKind
  title: string
  sourceScope: Scope
  sourcePath: string
  targetDirectoryId: number | null
  targetDeferred: boolean
  undoOriginPath?: string
  undoEntries?: PersistedUndoEntry[]
  entryIds: number[]
  completedEntryIds: number[]
  startedAtMs: number
}

export type CommitTaskOutcome = {
  taskId: number
  opSeq: number
  batchNo: number
  sourceScope: Scope
  leavesSource: boolean
  batch: boolean
  succeeded: BatchReceipt[]
  ownedSucceeded: BatchReceipt[]
  failed: { photo: PicGrabPhoto; error: unknown; message: string }[]
  receipt?: CompletedReceipt
  failedTask?: FailedTask
  permissionError?: unknown
}

export type UndoTaskOutcome = {
  taskId: number
  opSeq: number
  batchNo: number
  receiptId: number
  scroll?: CompletedReceipt['scroll']
  succeeded: BatchReceipt[]
  ownedSucceeded: BatchReceipt[]
  failed: { photo: PicGrabPhoto; receipt: BatchReceipt; error: unknown }[]
  permissionError?: unknown
}

export type SubmitCommitOptions = {
  photos: readonly PicGrabPhoto[]
  choice: SortChoice
  sourceScope: Scope
  sourcePath: string
  directories: readonly Directory[]
  batch: boolean
  scrollBefore?: number
  retryOfBatchNo?: number
  onSettled?: (outcome: CommitTaskOutcome) => void
}

export type SubmitCommitResult =
  | { accepted: false; blockedReason: string; lockedCount: number }
  | {
      accepted: true
      taskId: number
      batchNo: number
      submittedEntryIds: number[]
      lockedWarning?: string
      promise: Promise<CommitTaskOutcome>
    }

export type SubmitUndoResult =
  | { accepted: false; blockedReason: string }
  | { accepted: true; taskId: number; batchNo: number; promise: Promise<UndoTaskOutcome> }

export type CoordinatorCallbacks = {
  onCommitEntry?: (task: ActiveTask, receipt: BatchReceipt) => void
  onCommitSettled?: (outcome: CommitTaskOutcome) => void
  onUndoEntry?: (task: ActiveTask, receipt: BatchReceipt) => void
  onUndoSettled?: (outcome: UndoTaskOutcome) => void
  onPermissionError?: (error: unknown) => void
}

const STORAGE_KEY = 'picgrab:inflight-tasks:v1'

let journalNonce = 0
function createJournalKey(): string {
  try {
    if (typeof globalThis.crypto?.randomUUID === 'function') {
      return globalThis.crypto.randomUUID()
    }
  } catch {
    // Fallback below.
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}-${++journalNonce}`
}

function mutatedEntryId(r: BatchReceipt): number {
  return r.kind === 'copy' ? r.createdEntryId : r.photo.entryId
}

export function errorReason(error: unknown) {
  const { code, message } = (error ?? {}) as { code?: string; message?: string }
  if (code === 'PERMISSION') return '请在系统设置中允许访问所有照片，再重试'
  if (code === 'STORAGE') return '请检查照片权限和可用空间，再重试'
  return message || '操作失败，请重试'
}

export function sameScope(a: Scope, b: Scope) {
  return a.directoryId === b.directoryId && a.deferred === b.deferred
}

export function scopePath(scope: Scope, directories: readonly Directory[]) {
  if (scope.deferred) return '暂不分拣'
  if (scope.directoryId == null) return '根目录'
  return directories.find((d) => d.id === scope.directoryId)?.relativePath ?? '根目录'
}

function uniqueNonNull(ids: (number | null | undefined)[]): number[] {
  const set = new Set<number>()
  for (const id of ids) if (id != null) set.add(id)
  return [...set]
}

function defaultStorage(): TaskStorage | null {
  try {
    if (typeof globalThis.localStorage !== 'undefined') return globalThis.localStorage
  } catch {
    // Ignore restricted environments.
  }
  return null
}

function classifyCommit(
  choice: SortChoice,
  sourceScope: Scope,
  directories: readonly Directory[],
): {
  kind: Exclude<TaskKind, 'undo'>
  title: string
  targetDirectoryId: number | null
  targetDeferred: boolean
  viaDirectoryId?: number
  targetPath?: string
  leavesSource: boolean
  affectedDirectoryIds: number[]
} {
  if (choice.action === 'copy') {
    return {
      kind: 'copy',
      title: '复制到根目录',
      targetDirectoryId: null,
      targetDeferred: false,
      targetPath: '根目录',
      leavesSource: false,
      affectedDirectoryIds: uniqueNonNull([sourceScope.directoryId]),
    }
  }
  if (choice.action === 'delete') {
    return {
      kind: 'delete',
      title: '从应用删除',
      targetDirectoryId: null,
      targetDeferred: false,
      leavesSource: true,
      affectedDirectoryIds: uniqueNonNull([sourceScope.directoryId]),
    }
  }
  if (choice.folder) {
    const viaDirectoryId =
      choice.folder.parentId === sourceScope.directoryId ? undefined : choice.folder.parentId ?? undefined
    return {
      kind: 'sort',
      title: '归档到 ' + choice.folder.relativePath,
      targetDirectoryId: choice.folder.id,
      targetDeferred: false,
      viaDirectoryId,
      targetPath: choice.folder.relativePath,
      leavesSource: true,
      affectedDirectoryIds: uniqueNonNull([sourceScope.directoryId, viaDirectoryId, choice.folder.id]),
    }
  }
  if (sourceScope.directoryId !== null) {
    const current = directories.find((d) => d.id === sourceScope.directoryId)
    const parentId = current?.parentId ?? null
    const parent = parentId != null ? directories.find((d) => d.id === parentId) : undefined
    const targetPath = parent?.relativePath ?? '根目录'
    return {
      kind: 'return',
      title: '退回 ' + targetPath,
      targetDirectoryId: parentId,
      targetDeferred: false,
      targetPath,
      leavesSource: true,
      affectedDirectoryIds: uniqueNonNull([sourceScope.directoryId, parentId]),
    }
  }
  if (sourceScope.deferred) {
    return {
      kind: 'restore',
      title: '恢复到根目录',
      targetDirectoryId: null,
      targetDeferred: false,
      targetPath: '根目录',
      leavesSource: true,
      affectedDirectoryIds: [],
    }
  }
  return {
    kind: 'defer',
    title: '暂缓分拣',
    targetDirectoryId: null,
    targetDeferred: true,
    targetPath: '暂不分拣',
    leavesSource: true,
    affectedDirectoryIds: [],
  }
}

function buildReceiptMessage(
  succeeded: readonly BatchReceipt[],
  choice: SortChoice,
  sourceScope: Scope,
  directories: readonly Directory[],
  batch: boolean,
): string {
  const first = succeeded[0]
  const outcome = first.kind === 'delete' ? first.deleteReceipt.transferOutcome : undefined
  const parent = directories.find((d) => first.kind === 'move' && d.id === first.move.toDirectoryId)
  let message = choice.folder
    ? '已归档到 ' + choice.folder.relativePath
    : sourceScope.directoryId !== null
      ? '已退回 ' + (parent?.relativePath ?? '根目录')
      : sourceScope.deferred
        ? '已恢复到根目录'
        : '已暂缓分拣'
  if (choice.action === 'copy') message = '已复制到根目录'
  if (choice.action === 'delete') {
    message = batch
      ? '已从应用移除 · 原图保留'
      : outcome === 'saved'
        ? '已从应用删除（电脑已存文件保留）'
        : outcome === 'sending'
          ? '已从应用删除（传输中，若已写入将保留）'
          : outcome === 'cancelled' || outcome === 'target_changed'
            ? '已从应用删除，已取消待传 · 保留相册原图'
            : '已从应用删除 · 保留相册原图'
  }
  return batch ? succeeded.length + ' 张' + message : message
}

function collectSubtreeIds(rootId: number, directories: readonly Directory[]): Set<number> {
  const result = new Set<number>([rootId])
  let grew = true
  while (grew) {
    grew = false
    for (const d of directories) {
      if (d.parentId != null && result.has(d.parentId) && !result.has(d.id)) {
        result.add(d.id)
        grew = true
      }
    }
  }
  return result
}

function receiptAffectedDirectories(entries: readonly BatchReceipt[]): number[] {
  const ids: (number | null | undefined)[] = []
  for (const r of entries) {
    if (r.kind === 'move') {
      ids.push(r.move.fromDirectoryId, r.move.toDirectoryId, r.viaDirectoryId)
    } else if (r.kind === 'delete') {
      ids.push(r.deleteReceipt.fromDirectoryId)
    }
  }
  return uniqueNonNull(ids)
}

function receiptDepartureScope(r: BatchReceipt): Scope | null {
  switch (r.kind) {
    case 'move':
      return { directoryId: r.move.toDirectoryId, deferred: false }
    case 'copy':
      return { directoryId: null, deferred: false }
    case 'defer':
      return { directoryId: null, deferred: true }
    case 'restore':
      return { directoryId: null, deferred: false }
    case 'delete':
      return null
  }
}

function receiptDepartureEntryId(r: BatchReceipt): number {
  return r.kind === 'copy' ? r.createdEntryId : r.photo.entryId
}

export function receiptRestoreDestination(
  r: BatchReceipt,
): { directoryId: number | null; deferred: boolean } | null {
  switch (r.kind) {
    case 'move':
      return { directoryId: r.move.fromDirectoryId, deferred: r.move.wasDeferred }
    case 'delete':
      return { directoryId: r.deleteReceipt.fromDirectoryId, deferred: r.deleteReceipt.wasDeferred }
    case 'defer':
      return { directoryId: null, deferred: false }
    case 'restore':
      return { directoryId: null, deferred: true }
    case 'copy':
      return null
  }
}

function serializeUndoEntry(r: BatchReceipt): PersistedUndoEntry {
  switch (r.kind) {
    case 'move':
      return {
        kind: 'move',
        entryId: r.photo.entryId,
        fromDirectoryId: r.move.toDirectoryId,
        toDirectoryId: r.move.fromDirectoryId,
        toDeferred: r.move.wasDeferred,
      }
    case 'copy':
      return {
        kind: 'copy',
        entryId: r.createdEntryId,
        sourceEntryId: r.photo.entryId,
      }
    case 'delete':
      return {
        kind: 'delete',
        entryId: r.photo.entryId,
        toDirectoryId: r.deleteReceipt.fromDirectoryId,
        toDeferred: r.deleteReceipt.wasDeferred,
      }
    case 'defer':
      return { kind: 'defer', entryId: r.photo.entryId }
    case 'restore':
      return { kind: 'restore', entryId: r.photo.entryId }
  }
}

export function formatEntryPreview(entries: readonly { photo: PicGrabPhoto }[], maxNames = 2): string {
  const names = entries.map((e) => e.photo.displayName).filter(Boolean)
  if (!names.length) return ''
  if (names.length <= maxNames) return names.join('、')
  return names.slice(0, maxNames).join('、') + ' 等 ' + names.length + ' 张'
}

export function pendingEntriesOf(task: ActiveTask): TaskEntry[] {
  return task.entries.filter((e) => e.state === 'pending' || e.state === 'running')
}

export class TaskCoordinator {
  private readonly store: PicGrabStore
  private readonly storage: TaskStorage | null
  private readonly now: () => number
  private readonly callbacks: CoordinatorCallbacks
  private ttlMs: number
  private hidden = false
  private nextId = 0
  private nextBatchNo = 0
  private nextOpSeq = 0
  private entryLatestOp = new Map<number, number>()
  private entryLatestMutationSubmitOp = new Map<number, number>()
  private activeTasks: ActiveTask[] = []
  private receipts: CompletedReceipt[] = []
  private failedTasks: FailedTask[] = []
  private recoveries: InterruptedRecovery[] = []
  private unresolvedJournal: PersistedTaskRecord[] = []
  private reconciledJournalKeys = new Set<string>()
  private reconcilePromise: Promise<InterruptedRecovery[]> | null = null
  private listeners = new Set<() => void>()
  private cachedSnapshot: TaskSnapshot | null = null

  constructor(options: {
    store: PicGrabStore
    storage?: TaskStorage | null
    now?: () => number
    ttlMs?: number
    callbacks?: CoordinatorCallbacks
  }) {
    this.store = options.store
    this.storage = options.storage === undefined ? defaultStorage() : options.storage
    this.now = options.now ?? (() => Date.now())
    this.ttlMs = options.ttlMs ?? 3500
    this.callbacks = options.callbacks ?? {}
    this.hydrateJournalFromStorage()
  }

  setTtlMs(ms: number) {
    this.ttlMs = ms
  }

  setHidden(hidden: boolean) {
    if (this.hidden === hidden) return
    const wasPaused = this.isExpiryPaused()
    this.hidden = hidden
    const nowPaused = this.isExpiryPaused()
    if (wasPaused && !nowPaused && this.receipts.length > 0) {
      this.refreshReceiptDeadlines()
      this.emit()
    }
  }

  isExpiryPaused() {
    return this.hidden || this.activeTasks.length > 0
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  getSnapshot = (): TaskSnapshot => {
    if (!this.cachedSnapshot) {
      this.cachedSnapshot = {
        activeTasks: this.activeTasks.map((t) => ({ ...t, entries: t.entries.map((e) => ({ ...e })) })),
        receipts: [...this.receipts],
        failedTasks: [...this.failedTasks],
        recoveries: [...this.recoveries],
        busyEntries: this.computeBusyEntries(),
        pending: this.computePendingCounts(),
        processing: this.activeTasks.length > 0,
      }
    }
    return this.cachedSnapshot
  }

  private emit() {
    this.cachedSnapshot = null
    this.listeners.forEach((fn) => fn())
  }

  private refreshReceiptDeadlines() {
    const deadline = this.now() + this.ttlMs
    this.receipts = this.receipts.map((r) => ({ ...r, end: Math.max(r.end, deadline) }))
  }

  private computeBusyEntries(): Map<number, string> {
    const map = new Map<number, string>()
    for (const task of this.activeTasks) {
      const reason = `批次 #${task.batchNo} 正在${task.title}，完成后自动恢复`
      for (const entry of task.entries) {
        if (entry.state !== 'pending' && entry.state !== 'running') continue
        map.set(entry.photo.entryId, reason)
        if (task.kind === 'undo' && entry.receipt?.kind === 'copy') {
          map.set(entry.receipt.createdEntryId, reason)
        }
      }
    }
    return map
  }

  private computePendingCounts(): PendingCounts {
    const byDirectory = new Map<number, number>()
    let toDeferred = 0
    let totalRemaining = 0
    for (const task of this.activeTasks) {
      for (const entry of task.entries) {
        if (entry.state !== 'pending' && entry.state !== 'running') continue
        totalRemaining++
        if (task.kind === 'undo') {
          const dest = entry.receipt ? receiptRestoreDestination(entry.receipt) : null
          if (dest) {
            if (dest.deferred) toDeferred++
            else if (dest.directoryId != null) {
              byDirectory.set(dest.directoryId, (byDirectory.get(dest.directoryId) ?? 0) + 1)
            }
          }
        } else if (task.targetDeferred) {
          toDeferred++
        } else if (task.targetDirectoryId != null) {
          byDirectory.set(task.targetDirectoryId, (byDirectory.get(task.targetDirectoryId) ?? 0) + 1)
        }
      }
    }
    return { byDirectory, toDeferred, totalRemaining }
  }

  getEntryLock(entryId: number): EntryLock | undefined {
    for (const task of this.activeTasks) {
      for (const entry of task.entries) {
        if (entry.state !== 'pending' && entry.state !== 'running') continue
        const matches =
          entry.photo.entryId === entryId ||
          (task.kind === 'undo' && entry.receipt?.kind === 'copy' && entry.receipt.createdEntryId === entryId)
        if (matches) {
          return {
            taskId: task.id,
            batchNo: task.batchNo,
            title: task.title,
            reason: `批次 #${task.batchNo} 正在${task.title}，完成后自动恢复`,
          }
        }
      }
    }
    return undefined
  }

  getReceiptConflict(receipt: CompletedReceipt): string | undefined {
    for (const item of receipt.entries) {
      const lock =
        this.getEntryLock(item.photo.entryId) ??
        (item.kind === 'copy' ? this.getEntryLock(item.createdEntryId) : undefined)
      if (lock) return lock.reason
    }
    return undefined
  }

  getFailedTaskConflict(item: FailedTask): {
    runnableCount: number
    lockedCount: number
    lockReason?: string
  } {
    let runnableCount = 0
    let lockedCount = 0
    let lockReason: string | undefined
    for (const f of item.failed) {
      if (this.isEntrySuperseded(f.photo.entryId, item.opSeq)) continue
      const lock = this.getEntryLock(f.photo.entryId)
      if (lock) {
        lockedCount++
        if (!lockReason) lockReason = lock.reason
      } else {
        runnableCount++
      }
    }
    return { runnableCount, lockedCount, lockReason }
  }

  explainActiveTaskUndoProtection(taskId: number): string | undefined {
    const task = this.activeTasks.find((t) => t.id === taskId)
    if (!task) return undefined
    const remaining = pendingEntriesOf(task).length
    return `批次 #${task.batchNo}（${task.title}）还有 ${remaining} 张正在处理，完成后自动开放撤销`
  }

  getDirectoryMoveConflict(
    sourceId: number,
    parentId: number | null,
    directories: readonly Directory[],
  ): string | undefined {
    if (!this.activeTasks.length) return undefined
    const source = directories.find((d) => d.id === sourceId)
    if (!source) return undefined
    const affected = collectSubtreeIds(sourceId, directories)
    const colliding = directories.find(
      (d) =>
        d.parentId === parentId &&
        d.id !== sourceId &&
        d.name.toLowerCase() === source.name.toLowerCase(),
    )
    if (colliding) {
      for (const id of collectSubtreeIds(colliding.id, directories)) affected.add(id)
    }
    for (const task of this.activeTasks) {
      const remaining = pendingEntriesOf(task).length
      if (!remaining) continue
      const hitId = task.affectedDirectoryIds.find((id) => affected.has(id))
      if (hitId != null) {
        const dirName = directories.find((d) => d.id === hitId)?.name ?? source.name
        return `目录「${dirName}」还有 ${remaining} 张图片正在处理，完成后自动恢复移动目录`
      }
    }
    return undefined
  }

  isEntryOwnedBy(entryId: number, opSeq: number): boolean {
    return (this.entryLatestOp.get(entryId) ?? 0) === opSeq
  }

  private isEntrySuperseded(entryId: number, opSeq: number): boolean {
    return (
      (this.entryLatestOp.get(entryId) ?? 0) > opSeq ||
      (this.entryLatestMutationSubmitOp.get(entryId) ?? 0) > opSeq
    )
  }

  private recordEntryMutation(entryId: number, opSeq: number) {
    const prev = this.entryLatestOp.get(entryId) ?? 0
    if (opSeq > prev) this.entryLatestOp.set(entryId, opSeq)
    // Prune ONLY the superseded entry from any older completed receipt so untouched
    // sibling entries in that older batch keep full undo capability.
    let changed = false
    const updated: CompletedReceipt[] = []
    for (const r of this.receipts) {
      if (r.opSeq >= opSeq) {
        updated.push(r)
        continue
      }
      const kept = r.entries.filter((item) => mutatedEntryId(item) !== entryId)
      if (kept.length === r.entries.length) {
        updated.push(r)
        continue
      }
      changed = true
      if (kept.length > 0) {
        updated.push({
          ...r,
          entries: kept,
          message: buildReceiptMessage(kept, r.choice, r.sourceScope, r.directories, r.batch || kept.length > 1),
        })
      }
    }
    if (changed) this.receipts = updated
    // Also prune superseded entries from older failed tasks so stale retries never touch newer mutations.
    this.pruneFailedEntries(new Set([entryId]), opSeq)
  }

  projectPhotos(rawPhotos: readonly PicGrabPhoto[], scope: Scope): PicGrabPhoto[] {
    if (!this.activeTasks.length || !rawPhotos.length) return [...rawPhotos]
    const hiddenIds = new Set<number>()
    for (const task of this.activeTasks) {
      if (task.kind === 'undo') {
        for (const entry of task.entries) {
          if (entry.state === 'failed' || !entry.receipt) continue
          const departId = receiptDepartureEntryId(entry.receipt)
          // For already-succeeded items, stop hiding if a newer committed operation took ownership
          // of that entry (e.g. moved it back into `scope`).
          if (
            entry.state === 'succeeded' &&
            (this.entryLatestOp.get(departId) ?? 0) > task.opSeq
          ) {
            continue
          }
          const departScope = receiptDepartureScope(entry.receipt)
          if (departScope && sameScope(departScope, scope)) {
            hiddenIds.add(departId)
          }
        }
      } else if (task.leavesSource && sameScope(task.sourceScope, scope)) {
        for (const entry of task.entries) {
          if (entry.state === 'failed') continue
          if (
            entry.state === 'succeeded' &&
            (this.entryLatestOp.get(entry.photo.entryId) ?? 0) > task.opSeq
          ) {
            continue
          }
          hiddenIds.add(entry.photo.entryId)
        }
      }
    }
    if (!hiddenIds.size) return [...rawPhotos]
    return rawPhotos.filter((p) => !hiddenIds.has(p.entryId))
  }

  private ensureJournalKey(rec: PersistedTaskRecord): string {
    return rec.journalKey || `legacy:${rec.id}:${rec.batchNo}:${rec.startedAtMs}`
  }

  private hydrateJournalFromStorage(): 'ok' | 'invalid' | 'empty' | 'error' {
    if (!this.storage) return 'empty'
    let raw: string | null = null
    try {
      raw = this.storage.getItem(STORAGE_KEY)
    } catch {
      return 'error'
    }
    if (!raw) return 'empty'
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      return 'invalid'
    }
    if (!Array.isArray(parsed)) return 'invalid'

    const activeKeys = new Set(this.activeTasks.map((t) => t.journalKey))
    const existingKeys = new Set(this.unresolvedJournal.map((r) => this.ensureJournalKey(r)))
    for (const rec of parsed as PersistedTaskRecord[]) {
      if (!rec || !Array.isArray(rec.entryIds) || !rec.entryIds.length) continue
      const key = this.ensureJournalKey(rec)
      if (rec.id > this.nextId) this.nextId = rec.id
      if (rec.batchNo > this.nextBatchNo) this.nextBatchNo = rec.batchNo
      if (activeKeys.has(key) || this.reconciledJournalKeys.has(key) || existingKeys.has(key)) continue
      existingKeys.add(key)
      this.unresolvedJournal.push({ ...rec, journalKey: key })
    }
    return 'ok'
  }

  hasUnresolvedJournal() {
    return this.unresolvedJournal.length > 0
  }

  private persistJournal() {
    if (!this.storage) return
    try {
      const activeRecords: PersistedTaskRecord[] = this.activeTasks.map((task) => ({
        id: task.id,
        journalKey: task.journalKey,
        batchNo: task.batchNo,
        kind: task.kind,
        title: task.title,
        sourceScope: task.sourceScope,
        sourcePath: task.sourcePath,
        targetDirectoryId: task.targetDirectoryId,
        targetDeferred: task.targetDeferred,
        undoOriginPath: task.undoOriginPath,
        undoEntries:
          task.kind === 'undo'
            ? task.entries.flatMap((e) => (e.receipt ? [serializeUndoEntry(e.receipt)] : []))
            : undefined,
        entryIds: task.entries.map((e) => e.photo.entryId),
        completedEntryIds: task.entries
          .filter((e) => e.state === 'succeeded')
          .map((e) => (task.kind === 'undo' && e.receipt?.kind === 'copy' ? e.receipt.createdEntryId : e.photo.entryId)),
        startedAtMs: task.startedAtMs,
      }))
      const activeKeys = new Set(activeRecords.map((r) => r.journalKey))
      const unresolved = this.unresolvedJournal.filter((r) => !activeKeys.has(this.ensureJournalKey(r)))
      const combined = [...unresolved, ...activeRecords]
      if (!combined.length) {
        this.storage.removeItem(STORAGE_KEY)
        return
      }
      this.storage.setItem(STORAGE_KEY, JSON.stringify(combined))
    } catch {
      // Never block task execution on storage quota or private mode failures.
    }
  }

  reconcileInterrupted(): Promise<InterruptedRecovery[]> {
    if (this.reconcilePromise) return this.reconcilePromise
    this.reconcilePromise = this.runReconcileInterrupted().finally(() => {
      this.reconcilePromise = null
    })
    return this.reconcilePromise
  }

  private async runReconcileInterrupted(): Promise<InterruptedRecovery[]> {
    if (!this.storage) return []
    const status = this.hydrateJournalFromStorage()
    if (status === 'error') return []
    if (status === 'invalid') {
      if (!this.unresolvedJournal.length) this.persistJournal()
      return []
    }
    if (!this.unresolvedJournal.length) {
      return []
    }

    // Snapshot records to verify while keeping them in `this.unresolvedJournal` throughout all
    // async reads so any concurrent `submitCommit` -> `persistJournal` never overwrites them.
    const records = [...this.unresolvedJournal]
    const activeKeys = new Set(this.activeTasks.map((t) => t.journalKey))
    const scopeCache = new Map<string, Set<number>>()
    const readScopeIds = async (scope: Scope): Promise<Set<number>> => {
      const key = `${scope.directoryId ?? 'root'}:${scope.deferred ? 1 : 0}`
      const cached = scopeCache.get(key)
      if (cached) return cached
      const res = await this.store.listDirectoryPhotos({
        directoryId: scope.directoryId,
        includeDeferred: scope.deferred,
      })
      const visible = scope.deferred ? res.photos.filter((p) => p.deferredAtMs != null) : res.photos
      const ids = new Set(visible.map((p) => p.entryId))
      scopeCache.set(key, ids)
      return ids
    }

    let cachedDirectories: Directory[] | null = null
    const readDirectories = async () => {
      if (!cachedDirectories) cachedDirectories = (await this.store.listDirectories()).directories
      return cachedDirectories
    }

    const found: InterruptedRecovery[] = []
    const resolvedKeys = new Set<string>()

    for (const rec of records) {
      if (!rec) continue
      const recKey = this.ensureJournalKey(rec)
      if (activeKeys.has(recKey)) continue
      if (!Array.isArray(rec.entryIds) || !rec.entryIds.length) {
        resolvedKeys.add(recKey)
        continue
      }
      // Advance counters above any persisted record even if DB verification fails below.
      if (rec.id > this.nextId) this.nextId = rec.id
      if (rec.batchNo > this.nextBatchNo) this.nextBatchNo = rec.batchNo
      const idSet = new Set<number>(rec.entryIds)
      let confirmedCount = 0
      let remainingCount = 0
      let summary = ''
      try {
        if (rec.kind === 'undo') {
          const completedSet = new Set<number>(rec.completedEntryIds ?? [])
          if (Array.isArray(rec.undoEntries) && rec.undoEntries.length > 0) {
            for (const item of rec.undoEntries) {
              if (item.kind === 'move') {
                const beforeIds = await readScopeIds({ directoryId: item.fromDirectoryId, deferred: false })
                const afterIds = await readScopeIds({
                  directoryId: item.toDirectoryId,
                  deferred: item.toDeferred,
                })
                if (afterIds.has(item.entryId) && !beforeIds.has(item.entryId)) confirmedCount++
                else if (beforeIds.has(item.entryId)) remainingCount++
              } else if (item.kind === 'copy') {
                const rootIds = await readScopeIds({ directoryId: null, deferred: false })
                if (rootIds.has(item.entryId)) {
                  remainingCount++
                } else {
                  const srcIds = await readScopeIds(rec.sourceScope)
                  if (srcIds.has(item.sourceEntryId) || completedSet.has(item.entryId)) confirmedCount++
                }
              } else if (item.kind === 'delete') {
                const afterIds = await readScopeIds({
                  directoryId: item.toDirectoryId,
                  deferred: item.toDeferred,
                })
                if (afterIds.has(item.entryId)) {
                  confirmedCount++
                } else {
                  const dirs = await readDirectories()
                  const rootIds = await readScopeIds({ directoryId: null, deferred: false })
                  const targetExists =
                    item.toDirectoryId == null || dirs.some((d) => d.id === item.toDirectoryId)
                  if (targetExists && (dirs.length > 0 || rootIds.size > 0 || afterIds.size > 0)) {
                    remainingCount++
                  }
                }
              } else if (item.kind === 'defer') {
                const beforeIds = await readScopeIds({ directoryId: null, deferred: true })
                const afterIds = await readScopeIds({ directoryId: null, deferred: false })
                if (afterIds.has(item.entryId) && !beforeIds.has(item.entryId)) confirmedCount++
                else if (beforeIds.has(item.entryId)) remainingCount++
              } else if (item.kind === 'restore') {
                const beforeIds = await readScopeIds({ directoryId: null, deferred: false })
                const afterIds = await readScopeIds({ directoryId: null, deferred: true })
                if (afterIds.has(item.entryId) && !beforeIds.has(item.entryId)) confirmedCount++
                else if (beforeIds.has(item.entryId)) remainingCount++
              }
            }
          } else {
            // Fallback for minimal undo records: items actually back in restore scope are confirmed.
            const restoreIds = await readScopeIds(rec.sourceScope)
            confirmedCount = [...idSet].filter((id) => restoreIds.has(id)).length
            remainingCount = Math.max(0, idSet.size - confirmedCount)
          }
          if (confirmedCount === 0 && remainingCount === 0) {
            resolvedKeys.add(recKey)
            continue
          }
          const originPath = rec.undoOriginPath || '目标目录'
          const restorePath = rec.sourcePath || '原目录'
          summary =
            confirmedCount > 0 && remainingCount > 0
              ? `上次中断已恢复：批次 #${rec.batchNo}（${rec.title}）已撤销 ${confirmedCount} 张，剩余 ${remainingCount} 张仍留在 ${originPath}`
              : confirmedCount > 0
                ? `上次撤销已确认完成：批次 #${rec.batchNo}（共 ${confirmedCount} 张已恢复到 ${restorePath}）`
                : `上次撤销已中断：批次 #${rec.batchNo} 的 ${remainingCount} 张尚未撤销，仍留在 ${originPath}`
        } else if (rec.kind === 'copy') {
          const srcIds = await readScopeIds(rec.sourceScope)
          const present = [...idSet].filter((id) => srcIds.has(id)).length
          if (present === 0) {
            resolvedKeys.add(recKey)
            continue
          }
          confirmedCount = Math.min(rec.completedEntryIds?.length ?? 0, idSet.size)
          remainingCount = Math.max(0, idSet.size - confirmedCount)
        } else if (rec.kind === 'delete') {
          const srcIds = await readScopeIds(rec.sourceScope)
          remainingCount = [...idSet].filter((id) => srcIds.has(id)).length
          confirmedCount = Math.max(0, idSet.size - remainingCount)
          if (remainingCount === 0 && (rec.completedEntryIds?.length ?? 0) === 0) {
            resolvedKeys.add(recKey)
            continue
          }
        } else {
          // sort / return / defer / restore
          const srcIds = await readScopeIds(rec.sourceScope)
          const dstIds = await readScopeIds({
            directoryId: rec.targetDirectoryId,
            deferred: rec.targetDeferred,
          })
          confirmedCount = [...idSet].filter((id) => dstIds.has(id) && !srcIds.has(id)).length
          remainingCount = [...idSet].filter((id) => srcIds.has(id)).length
          if (confirmedCount === 0 && remainingCount === 0) {
            resolvedKeys.add(recKey)
            continue
          }
        }
      } catch {
        // Preserve record in `this.unresolvedJournal` when reading the store fails so retry/resume can verify later.
        continue
      }
      resolvedKeys.add(recKey)
      if (!summary) {
        summary =
          confirmedCount > 0 && remainingCount > 0
            ? `上次中断已恢复：批次 #${rec.batchNo}（${rec.title}）已确认 ${confirmedCount} 张，剩余 ${remainingCount} 张留在 ${rec.sourcePath}`
            : confirmedCount > 0
              ? `上次任务已确认完成：批次 #${rec.batchNo}（${rec.title}，共 ${confirmedCount} 张）`
              : `上次处理已中断：批次 #${rec.batchNo} 的 ${remainingCount} 张仍留在 ${rec.sourcePath}`
      }
      found.push({
        batchNo: rec.batchNo,
        kind: rec.kind,
        title: rec.title,
        sourcePath: rec.sourcePath,
        totalCount: idSet.size,
        confirmedCount,
        remainingCount,
        summary,
      })
    }

    if (resolvedKeys.size > 0) {
      for (const key of resolvedKeys) this.reconciledJournalKeys.add(key)
      this.unresolvedJournal = this.unresolvedJournal.filter(
        (r) => !resolvedKeys.has(this.ensureJournalKey(r)),
      )
    }
    this.persistJournal()

    if (found.length) {
      this.recoveries = [...found, ...this.recoveries]
      this.emit()
    }
    return found
  }

  dismissRecoveries() {
    if (!this.recoveries.length) return
    this.recoveries = []
    this.emit()
  }

  dismissFailedTask(failedTaskId?: number) {
    if (failedTaskId == null) {
      if (!this.failedTasks.length) return
      this.failedTasks = []
      this.emit()
      return
    }
    const next = this.failedTasks.filter((f) => f.id !== failedTaskId)
    if (next.length !== this.failedTasks.length) {
      this.failedTasks = next
      this.emit()
    }
  }

  private pruneFailedEntries(entryIds: ReadonlySet<number>, newerThanOpSeq?: number) {
    let changed = false
    const next: FailedTask[] = []
    for (const item of this.failedTasks) {
      if (newerThanOpSeq != null && item.opSeq >= newerThanOpSeq) {
        next.push(item)
        continue
      }
      const remaining = item.failed.filter((f) => !entryIds.has(f.photo.entryId))
      if (remaining.length !== item.failed.length) changed = true
      if (remaining.length > 0) next.push({ ...item, failed: remaining })
    }
    if (changed) this.failedTasks = next
  }

  submitCommit(options: SubmitCommitOptions): SubmitCommitResult {
    const deduped = [...new Map(options.photos.map((p) => [p.entryId, p])).values()]
    const locked: { photo: PicGrabPhoto; lock: EntryLock }[] = []
    const runnable: PicGrabPhoto[] = []
    for (const photo of deduped) {
      const lock = this.getEntryLock(photo.entryId)
      if (lock) locked.push({ photo, lock })
      else runnable.push(photo)
    }
    if (!runnable.length) {
      return {
        accepted: false,
        blockedReason: locked[0]?.lock.reason ?? '图片正在处理中，完成后自动恢复',
        lockedCount: locked.length,
      }
    }

    const meta = classifyCommit(options.choice, options.sourceScope, options.directories)
    const id = ++this.nextId
    const opSeq = ++this.nextOpSeq
    const batchNo = ++this.nextBatchNo
    const task: ActiveTask = {
      id,
      journalKey: createJournalKey(),
      opSeq,
      batchNo,
      kind: meta.kind,
      title: meta.title,
      sourceScope: options.sourceScope,
      sourcePath: options.sourcePath,
      targetDirectoryId: meta.targetDirectoryId,
      targetDeferred: meta.targetDeferred,
      viaDirectoryId: meta.viaDirectoryId,
      targetPath: meta.targetPath,
      leavesSource: meta.leavesSource,
      affectedDirectoryIds: meta.affectedDirectoryIds,
      entries: runnable.map((photo) => ({ photo, state: 'pending' })),
      startedAtMs: this.now(),
      batch: options.batch,
      choice: options.choice,
      retryOfBatchNo: options.retryOfBatchNo,
    }

    const runnableIds = new Set(runnable.map((p) => p.entryId))
    if (meta.kind !== 'copy') {
      for (const entryId of runnableIds) {
        const prev = this.entryLatestMutationSubmitOp.get(entryId) ?? 0
        if (opSeq > prev) this.entryLatestMutationSubmitOp.set(entryId, opSeq)
      }
      this.pruneFailedEntries(runnableIds, opSeq)
    } else {
      // A newer copy supersedes older failed copies of the same source entry, without
      // discarding an unrelated failed move/delete of the untouched source entry.
      let changed = false
      const next: FailedTask[] = []
      for (const item of this.failedTasks) {
        if (item.kind !== 'copy' || item.opSeq >= opSeq) {
          next.push(item)
          continue
        }
        const remaining = item.failed.filter((f) => !runnableIds.has(f.photo.entryId))
        if (remaining.length !== item.failed.length) changed = true
        if (remaining.length > 0) next.push({ ...item, failed: remaining })
      }
      if (changed) this.failedTasks = next
    }
    this.activeTasks = [...this.activeTasks, task]
    this.persistJournal()
    this.emit()

    const lockedWarning = locked.length
      ? `${locked.length} 张冲突图片已跳过（${locked[0].lock.reason}），其余 ${runnable.length} 张继续处理`
      : undefined

    const promise = this.runCommitTask(task, options)
    return {
      accepted: true,
      taskId: id,
      batchNo,
      submittedEntryIds: runnable.map((p) => p.entryId),
      lockedWarning,
      promise,
    }
  }

  private async runCommitTask(task: ActiveTask, options: SubmitCommitOptions): Promise<CommitTaskOutcome> {
    const entryIndex = new Map(task.entries.map((entry, idx) => [entry.photo.entryId, idx]))
    const { succeeded, failed } = await commitBatch(
      this.store,
      task.entries.map((e) => e.photo),
      options.choice,
      options.sourceScope,
      {
        onStart: (photo) => {
          const idx = entryIndex.get(photo.entryId)
          if (idx == null) return
          task.entries[idx].state = 'running'
          this.emit()
        },
        onSuccess: (receipt) => {
          const idx = entryIndex.get(receipt.photo.entryId)
          if (idx != null) {
            task.entries[idx].state = 'succeeded'
            task.entries[idx].receipt = receipt
          }
          this.recordEntryMutation(mutatedEntryId(receipt), task.opSeq)
          this.persistJournal()
          this.emit()
          this.callbacks.onCommitEntry?.(task, receipt)
        },
        onError: (photo, error) => {
          const idx = entryIndex.get(photo.entryId)
          if (idx != null) {
            task.entries[idx].state = 'failed'
            task.entries[idx].error = error
            task.entries[idx].errorMessage = errorReason(error)
          }
          this.emit()
        },
      },
    )

    // Remove finished task before settling receipts so pause/expiry state reflects remaining tasks.
    this.activeTasks = this.activeTasks.filter((t) => t.id !== task.id)
    this.persistJournal()

    let receipt: CompletedReceipt | undefined
    // Exclude any entry already superseded by a newer committed operation while this batch was in flight,
    // preserving full undo capability and settle-pruning scope strictly for still-owned entries.
    const ownedSucceeded = succeeded.filter((item) =>
      this.isEntryOwnedBy(mutatedEntryId(item), task.opSeq),
    )
    if (ownedSucceeded.length > 0) {
      const completedAtMs = this.now()
      const useBatchLabel = options.batch || ownedSucceeded.length > 1
      const dirsCopy = [...options.directories]
      const message = buildReceiptMessage(
        ownedSucceeded,
        options.choice,
        options.sourceScope,
        dirsCopy,
        useBatchLabel,
      )
      const targetPart = task.targetPath ? ` → ${task.targetPath}` : ''
      const retryPart = task.retryOfBatchNo ? `（重试 #${task.retryOfBatchNo}）` : ''
      receipt = {
        id: ++this.nextId,
        opSeq: task.opSeq,
        batchNo: task.batchNo,
        sourceScope: options.sourceScope,
        sourcePath: options.sourcePath,
        targetPath: task.targetPath,
        summaryLabel: `#${task.batchNo}${retryPart} · ${options.sourcePath}${targetPart}`,
        entries: ownedSucceeded,
        scroll:
          options.batch && options.scrollBefore != null
            ? {
                before: options.scrollBefore,
                directoryId: options.sourceScope.directoryId,
                deferred: options.sourceScope.deferred,
              }
            : undefined,
        message,
        choice: options.choice,
        directories: dirsCopy,
        batch: useBatchLabel,
        completedAtMs,
        end: completedAtMs + this.ttlMs,
        retryOfBatchNo: task.retryOfBatchNo,
      }
      // Keep batchNo descending so a late-completing older batch never jumps above a newer batch in slot 0.
      this.receipts = [receipt, ...this.receipts].sort((a, b) => b.batchNo - a.batchNo)
    }

    // Exclude any failed entry that has already been superseded by a newer submitted or committed
    // mutating operation while this batch was still in flight, keeping untouched failures retryable.
    const formattedFailed = failed
      .filter((f) => !this.isEntrySuperseded(f.photo.entryId, task.opSeq))
      .map((f) => ({
        photo: f.photo,
        error: f.error,
        message: errorReason(f.error),
      }))
    let failedTask: FailedTask | undefined
    if (formattedFailed.length > 0) {
      failedTask = {
        id: ++this.nextId,
        opSeq: task.opSeq,
        batchNo: task.batchNo,
        kind: task.kind as Exclude<TaskKind, 'undo'>,
        title: task.title,
        sourceScope: options.sourceScope,
        sourcePath: options.sourcePath,
        choice: options.choice,
        batch: options.batch,
        succeededCount: succeeded.length,
        failed: formattedFailed,
        failedAtMs: this.now(),
      }
      this.failedTasks = [failedTask, ...this.failedTasks]
    }

    if (!this.isExpiryPaused() && this.receipts.length > 0) {
      this.refreshReceiptDeadlines()
    }

    const permissionError = failed.find((f) => (f.error as { code?: string })?.code === 'PERMISSION')?.error
    const outcome: CommitTaskOutcome = {
      taskId: task.id,
      opSeq: task.opSeq,
      batchNo: task.batchNo,
      sourceScope: options.sourceScope,
      leavesSource: task.leavesSource,
      batch: options.batch,
      succeeded,
      ownedSucceeded,
      failed: formattedFailed,
      receipt,
      failedTask,
      permissionError,
    }

    this.emit()
    if (permissionError) this.callbacks.onPermissionError?.(permissionError)
    this.callbacks.onCommitSettled?.(outcome)
    options.onSettled?.(outcome)
    return outcome
  }

  retryFailedTask(
    failedTaskId: number,
    directories: readonly Directory[],
    onSettled?: (outcome: CommitTaskOutcome) => void,
  ): SubmitCommitResult {
    const item = this.failedTasks.find((f) => f.id === failedTaskId)
    if (!item) {
      return { accepted: false, blockedReason: '没有可重试的失败条目', lockedCount: 0 }
    }
    const runnableFailed: FailedTask['failed'] = []
    const lockedFailed: FailedTask['failed'] = []
    let firstLockReason: string | undefined
    for (const f of item.failed) {
      if (this.isEntrySuperseded(f.photo.entryId, item.opSeq)) continue
      const lock = this.getEntryLock(f.photo.entryId)
      if (lock) {
        lockedFailed.push(f)
        if (!firstLockReason) firstLockReason = lock.reason
      } else {
        runnableFailed.push(f)
      }
    }
    if (!runnableFailed.length && !lockedFailed.length) {
      this.failedTasks = this.failedTasks.filter((f) => f.id !== failedTaskId)
      this.emit()
      return { accepted: false, blockedReason: '相关图片已被新操作更新，无需重试', lockedCount: 0 }
    }
    if (!runnableFailed.length) {
      // Preserve temporarily locked valid failures so retry recovers automatically once the lock clears.
      if (lockedFailed.length !== item.failed.length) {
        this.failedTasks = this.failedTasks.map((f) =>
          f.id === failedTaskId ? { ...f, failed: lockedFailed } : f,
        )
        this.emit()
      }
      return {
        accepted: false,
        blockedReason: firstLockReason ?? '图片正在处理中，完成后自动恢复',
        lockedCount: lockedFailed.length,
      }
    }
    if (lockedFailed.length > 0) {
      this.failedTasks = this.failedTasks.map((f) =>
        f.id === failedTaskId ? { ...f, failed: lockedFailed } : f,
      )
    } else {
      this.failedTasks = this.failedTasks.filter((f) => f.id !== failedTaskId)
    }
    this.emit()
    const result = this.submitCommit({
      photos: runnableFailed.map((f) => f.photo),
      choice: item.choice,
      sourceScope: item.sourceScope,
      sourcePath: item.sourcePath,
      directories,
      batch: item.batch || runnableFailed.length > 1,
      retryOfBatchNo: item.batchNo,
      onSettled,
    })
    if (result.accepted && lockedFailed.length > 0) {
      const reason = firstLockReason ?? '图片正在处理中，完成后自动恢复'
      return {
        ...result,
        lockedWarning: `${lockedFailed.length} 张暂被占用已保留待重试（${reason}），其余 ${runnableFailed.length} 张已重新提交`,
      }
    }
    return result
  }

  submitUndo(
    receiptId: number,
    onSettled?: (outcome: UndoTaskOutcome) => void,
  ): SubmitUndoResult {
    const receipt = this.receipts.find((r) => r.id === receiptId)
    if (!receipt) {
      return { accepted: false, blockedReason: '该撤销记录已失效或已撤销' }
    }
    if (!this.isExpiryPaused() && this.now() >= receipt.end) {
      this.pruneExpiredReceipts()
      return { accepted: false, blockedReason: '该撤销记录已超时' }
    }
    const conflict = this.getReceiptConflict(receipt)
    if (conflict) {
      return { accepted: false, blockedReason: conflict }
    }

    // Remove receipt immediately so rapid double-taps cannot double-undo the same batch.
    this.receipts = this.receipts.filter((r) => r.id !== receiptId)

    const id = ++this.nextId
    const opSeq = ++this.nextOpSeq
    const firstKind = receipt.entries[0]?.kind
    const undoOriginPath =
      receipt.targetPath ??
      (firstKind === 'copy'
        ? '根目录'
        : firstKind === 'defer'
          ? '暂不分拣'
          : firstKind === 'delete'
            ? '已移除列表'
            : receipt.sourcePath)
    const task: ActiveTask = {
      id,
      journalKey: createJournalKey(),
      opSeq,
      batchNo: receipt.batchNo,
      kind: 'undo',
      title: `撤销批次 #${receipt.batchNo}`,
      sourceScope: receipt.sourceScope,
      sourcePath: receipt.sourcePath,
      targetDirectoryId: receipt.sourceScope.directoryId,
      targetDeferred: receipt.sourceScope.deferred,
      leavesSource: false,
      affectedDirectoryIds: receiptAffectedDirectories(receipt.entries),
      entries: receipt.entries.map((entry) => ({
        photo: entry.photo,
        state: 'pending',
        receipt: entry,
      })),
      startedAtMs: this.now(),
      batch: receipt.entries.length > 1,
      undoOfBatchNo: receipt.batchNo,
      undoOriginPath,
    }

    const undoTargetIds = new Set(receipt.entries.map((entry) => mutatedEntryId(entry)))
    for (const entryId of undoTargetIds) {
      const prev = this.entryLatestMutationSubmitOp.get(entryId) ?? 0
      if (opSeq > prev) this.entryLatestMutationSubmitOp.set(entryId, opSeq)
    }
    this.pruneFailedEntries(undoTargetIds, opSeq)

    this.activeTasks = [...this.activeTasks, task]
    this.persistJournal()
    this.emit()

    const promise = this.runUndoTask(task, receipt, onSettled)
    return { accepted: true, taskId: id, batchNo: receipt.batchNo, promise }
  }

  private async runUndoTask(
    task: ActiveTask,
    receipt: CompletedReceipt,
    onSettled?: (outcome: UndoTaskOutcome) => void,
  ): Promise<UndoTaskOutcome> {
    const keyIndex = new Map(task.entries.map((entry, idx) => [entry.receipt!.key, idx]))
    const { succeeded, failed } = await undoBatch(this.store, receipt.entries, {
      onStart: (item) => {
        const idx = keyIndex.get(item.key)
        if (idx != null) {
          task.entries[idx].state = 'running'
          this.emit()
        }
      },
      onSuccess: (item) => {
        const idx = keyIndex.get(item.key)
        if (idx != null) {
          task.entries[idx].state = 'succeeded'
        }
        this.recordEntryMutation(mutatedEntryId(item), task.opSeq)
        this.persistJournal()
        this.emit()
        this.callbacks.onUndoEntry?.(task, item)
      },
      onError: (item, error) => {
        const idx = keyIndex.get(item.key)
        if (idx != null) {
          task.entries[idx].state = 'failed'
          task.entries[idx].error = error
          task.entries[idx].errorMessage = errorReason(error)
        }
        this.emit()
      },
    })

    this.activeTasks = this.activeTasks.filter((t) => t.id !== task.id)
    this.persistJournal()

    const ownedSucceeded = succeeded.filter((item) =>
      this.isEntryOwnedBy(mutatedEntryId(item), task.opSeq),
    )
    const remainingFailed = failed.filter(
      (f) => !this.isEntrySuperseded(mutatedEntryId(f.receipt), task.opSeq),
    )

    if (remainingFailed.length > 0) {
      const remainingReceipt: CompletedReceipt = {
        ...receipt,
        opSeq: task.opSeq,
        entries: remainingFailed.map((f) => f.receipt),
        message: remainingFailed.length + ' 张未撤销',
        end: this.now() + this.ttlMs,
      }
      this.receipts = [remainingReceipt, ...this.receipts].sort((a, b) => b.batchNo - a.batchNo)
    }

    if (!this.isExpiryPaused() && this.receipts.length > 0) {
      this.refreshReceiptDeadlines()
    }

    const permissionError = failed.find((f) => (f.error as { code?: string })?.code === 'PERMISSION')?.error
    const outcome: UndoTaskOutcome = {
      taskId: task.id,
      opSeq: task.opSeq,
      batchNo: receipt.batchNo,
      receiptId: receipt.id,
      scroll: receipt.scroll,
      succeeded,
      ownedSucceeded,
      failed: remainingFailed,
      permissionError,
    }

    this.emit()
    if (permissionError) this.callbacks.onPermissionError?.(permissionError)
    this.callbacks.onUndoSettled?.(outcome)
    onSettled?.(outcome)
    return outcome
  }

  invalidateReceiptsForDirectories(directories: readonly Directory[]) {
    const next = this.receipts.filter(({ entries }) =>
      entries.every((item) => {
        if (item.kind === 'delete' && item.deleteReceipt?.fromDirectoryId != null)
          return directories.some((d) => d.id === item.deleteReceipt!.fromDirectoryId)
        if (item.kind !== 'move') return true
        const { move } = item
        if (move.fromDirectoryId == null && move.toDirectoryId == null) return true
        const child = move.countedSort ? move.toDirectoryId : move.fromDirectoryId
        const parent = move.countedSort ? move.fromDirectoryId : move.toDirectoryId
        const via = item.viaDirectoryId
        return (
          directories.some((d) => d.id === child && d.parentId === (via ?? parent)) &&
          (via == null || directories.some((d) => d.id === via && d.parentId === parent))
        )
      }),
    )
    if (next.length !== this.receipts.length) {
      this.receipts = next
      this.emit()
    }
  }

  nextExpiryMs(): number | null {
    if (this.isExpiryPaused() || !this.receipts.length) return null
    let earliest = Infinity
    for (const r of this.receipts) if (r.end < earliest) earliest = r.end
    return Math.max(0, earliest - this.now())
  }

  pruneExpiredReceipts() {
    if (this.isExpiryPaused() || !this.receipts.length) return
    const current = this.now()
    const next = this.receipts.filter((r) => r.end > current)
    if (next.length !== this.receipts.length) {
      this.receipts = next
      this.emit()
    }
  }

  reset() {
    this.activeTasks = []
    this.receipts = []
    this.failedTasks = []
    this.recoveries = []
    this.unresolvedJournal = []
    this.reconciledJournalKeys.clear()
    this.reconcilePromise = null
    this.entryLatestOp.clear()
    this.entryLatestMutationSubmitOp.clear()
    this.persistJournal()
    this.emit()
  }
}
