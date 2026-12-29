import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core'
import type { ScanDiagnostic } from '../diagnostic'
import type { Photo } from '../layout'

export type { ScanDiagnostic, ScanDiagnosticSample } from '../diagnostic'

type Entry = { id: number; name: string; createdAtMs: number }
export type Directory = Entry & {
  relativePath: string
  parentId: number | null
  sortCount: number
  photoCount: number
  subfolderId: number | null
}
type MediaId = { mediaId: number }
type EntryId = { entryId: number }
export type Move = EntryId & MediaId & {
  fromDirectoryId: number | null
  toDirectoryId: number | null
  wasDeferred: boolean
  countedSort: boolean
}
export type DuplicateReceipt = EntryId & MediaId & {
  sourceEntryId: number
}
export type DeleteTransferOutcome = 'none' | 'cancelled' | 'target_changed' | 'sending' | 'saved'
export type DeleteReceipt = EntryId & MediaId & {
  fromDirectoryId: number | null
  wasDeferred: boolean
  transferOutcome: DeleteTransferOutcome
}
export type SourcePhoto = Photo & MediaId & { displayName: string; addedAtMs: number }
export type PicGrabPhoto = SourcePhoto & EntryId & {
  assignedDirectoryId: number | null
  deferredAtMs: number | null
  discoveredAtMs: number
  assignedSubfolderId: number | null
  /** Render storedUri ?? uri. uri always identifies the original. */
  storedUri: string | null
}
type Photos = { deferredCount: number; photos: PicGrabPhoto[] }
export type PicGrabState = Photos & {
  initialTimeMs: number | null
  lastScanEndMs: number | null
  watching: boolean
  directories: Directory[]
}

export type FolderMove = { sourceId: number; parentId: number | null; action?: 'merge' | 'replace'; token?: string }
export type Conflict = {
  token: string; source: string; target: string
  photos: number; folders: number; incoming: number; children: number
}
type FolderResult = { path?: string; backup?: string; conflict?: Conflict; pending?: boolean }

export interface PicGrabStore {
  moveDirectory(options: FolderMove): Promise<FolderResult>
  bootstrap(): Promise<PicGrabState>
  initialize(options: { initialTimeMs: number }): Promise<PicGrabState>
  updateInitialTime(options: { newInitialTimeMs: number }): Promise<{ scanned: boolean; addedCount: number }>
  importDirectories(options: { paths: string[] }): Promise<{ addedCount: number }>
  listDirectories(): Promise<{ directories: Directory[] }>
  createDirectory(options: { parentId: number | null; name: string }): Promise<Directory>
  listDirectoryPhotos(options: { directoryId: number | null; includeDeferred?: boolean }): Promise<Photos>
  sortPhotos?(options: { entryIds: number[]; targetDirectoryId: number; viaDirectoryId?: number }): Promise<{
    results: (EntryId & ({ move: Move } | { error: { code: string; message: string } }))[]
  }>
  sortPhoto(options: EntryId & { targetDirectoryId: number; viaDirectoryId?: number }): Promise<Move>
  returnPhotoToParent(options: EntryId): Promise<Move>
  deferPhoto(options: EntryId): Promise<void>
  restoreDeferredPhoto(options: EntryId): Promise<void>
  undoMove(options: EntryId & {
    expectedDirectoryId: number | null
    restoreDirectoryId: number | null
    restoreDeferred?: boolean
    viaDirectoryId?: number
    decrementDirectoryId?: number
  }): Promise<void>
  duplicatePhotoToRoot(options: EntryId): Promise<DuplicateReceipt>
  undoDuplicatePhoto(options: EntryId): Promise<void>
  deletePhotoEntry(options: EntryId): Promise<DeleteReceipt>
  undoDeletePhoto(options: EntryId & { transferOutcome: DeleteTransferOutcome }): Promise<void>
  diagnoseScan(): Promise<ScanDiagnostic>
  addListener(event: 'shaftSaved', listener: (photo: PicGrabPhoto) => void): Promise<PluginListenerHandle>
  addListener(event: 'inboxChanged' | 'watchFailed', listener: () => void): Promise<PluginListenerHandle>
}

const watcher = registerPlugin<PicGrabStore>('ShaftWatcher')

function minute(ms: number) {
  if (!Number.isSafeInteger(ms) || ms < 0) throw new Error('初始时间无效')
  return ms - ms % 60000
}

export function directory(raw: string, siblings: Pick<Entry, 'name'>[]) {
  const name = raw.trim()
  if (!name || /^\.|\.$|\.\.|[\p{Cc}\\/:*?"<>|]/u.test(name) || new TextEncoder().encode(name).length > 255)
    throw new Error('目录名称无效')
  if (siblings.some(item => item.name.toLowerCase() === name.toLowerCase())) throw new Error('目录重名')
  return name
}

type MockRow = PicGrabPhoto & { copiedAtMs: number | null; deletedAtMs: number | null }

export function createMockPicGrabStore(sources: SourcePhoto[] = []) {
  let initial: number | null = null
  let end: number | null = null
  let nextEntryId = 1
  const directories: Directory[] = []
  const discovered = new Set<number>()
  const rows = new Map<number, MockRow>()
  const unavailable = new Set<number>()
  const changes = new Set<() => void>()
  const listeners = new Set<(photo: PicGrabPhoto) => void>()

  function allocateEntryId(preferred?: number) {
    if (preferred != null && preferred > 0 && !rows.has(preferred)) {
      nextEntryId = Math.max(nextEntryId, preferred + 1)
      return preferred
    }
    while (rows.has(nextEntryId)) nextEntryId++
    return nextEntryId++
  }

  function toPublic(row: MockRow): PicGrabPhoto {
    const { copiedAtMs: _c, deletedAtMs: _d, ...photo } = row
    return { ...photo }
  }

  function scan(from: number, to: number) {
    const fresh: PicGrabPhoto[] = []
    for (const source of sources) {
      if (source.addedAtMs < from || source.addedAtMs > to || discovered.has(source.mediaId)) continue
      discovered.add(source.mediaId)
      const entryId = allocateEntryId(source.mediaId)
      const row: MockRow = {
        ...source,
        entryId,
        discoveredAtMs: Date.now(),
        assignedSubfolderId: null,
        assignedDirectoryId: null,
        deferredAtMs: null,
        storedUri: null,
        copiedAtMs: null,
        deletedAtMs: null,
      }
      rows.set(entryId, row)
      fresh.push(toPublic(row))
    }
    return fresh
  }

  function photos(filter: (row: MockRow) => boolean) {
    return {
      photos: [...rows.values()]
        .filter((row) => row.deletedAtMs === null && filter(row))
        .sort((a, b) => (b.copiedAtMs ?? b.addedAtMs) - (a.copiedAtMs ?? a.addedAtMs) || b.entryId - a.entryId)
        .map(toPublic),
    }
  }

  function list(directoryId: number | null, includeDeferred = false) {
    const visible = photos(
      (row) => row.assignedDirectoryId === directoryId && (!unavailable.has(row.mediaId) || !!row.storedUri),
    ).photos
    const deferredCount = [...rows.values()].filter(
      (row) =>
        row.deletedAtMs === null &&
        row.assignedDirectoryId === null &&
        row.deferredAtMs !== null &&
        (!unavailable.has(row.mediaId) || !!row.storedUri),
    ).length
    return {
      photos: includeDeferred ? visible : visible.filter((p) => p.deferredAtMs === null),
      deferredCount,
    }
  }

  function photo(entryId: number) {
    const row = rows.get(entryId)
    if (!row || row.deletedAtMs !== null || (unavailable.has(row.mediaId) && !row.storedUri))
      throw new Error('图片不存在')
    return row
  }

  function find(id: number) {
    const result = directories.find((d) => d.id === id)
    if (!result) throw new Error('目录不存在')
    return result
  }

  let lastId = 0
  function add(parent: Directory | undefined, name: string) {
    const id = ++lastId
    const item = {
      id,
      name,
      createdAtMs: Date.now(),
      parentId: parent?.id ?? null,
      sortCount: 0,
      photoCount: 0,
      subfolderId: parent ? id : null,
      relativePath: parent ? parent.relativePath + '/' + name : name,
    }
    directories.push(item)
    return item
  }

  function transferHook() {
    return (
      globalThis as {
        __picgrabMockTransfer?: {
          enqueue(e: number, m: number, d: string, f: string): void
          cancel(e: number): void
          deleteEntry(e: number): DeleteTransferOutcome
          restoreEntry(e: number, m: number, d: string | null, f: string, o: DeleteTransferOutcome): void
        }
      }
    ).__picgrabMockTransfer
  }

  function resolveId(opts: { entryId?: number; mediaId?: number }) {
    return opts.entryId ?? opts.mediaId!
  }

  function validSort(from: number | null, to: number, via?: number) {
    return find(to).parentId === (via ?? from) && (via == null || find(via).parentId === from)
  }

  function move(row: MockRow, toDirectoryId: number | null, countedSort: boolean): Move {
    const { entryId, mediaId, assignedDirectoryId: fromDirectoryId } = row
    const wasDeferred = row.deferredAtMs !== null
    const target = toDirectoryId === null ? undefined : find(toDirectoryId)
    if (fromDirectoryId !== null) find(fromDirectoryId).photoCount--
    if (target) {
      target.photoCount++
      if (countedSort) target.sortCount++
    }
    row.assignedDirectoryId = toDirectoryId
    row.deferredAtMs = null
    row.assignedSubfolderId = target?.subfolderId ?? null
    row.storedUri = target || unavailable.has(mediaId) ? (row.storedUri ?? row.uri) : null
    const hook = transferHook()
    if (target) hook?.enqueue(entryId, mediaId, target.relativePath, row.displayName)
    else hook?.cancel(entryId)
    return { entryId, mediaId, fromDirectoryId, toDirectoryId, wasDeferred, countedSort }
  }

  function boot() {
    if (initial !== null) {
      const now = Date.now()
      scan(Math.max(initial, (end ?? initial) - 60000), now)
      end = now
    }
    return {
      initialTimeMs: initial,
      lastScanEndMs: end,
      watching: initial !== null,
      directories: structuredClone(directories),
      ...list(null),
    }
  }

  const store: PicGrabStore = {
    async bootstrap() {
      return boot()
    },
    async initialize({ initialTimeMs }) {
      if (initial !== null) throw new Error('已经初始化')
      initial = minute(initialTimeMs)
      return boot()
    },
    async updateInitialTime({ newInitialTimeMs }) {
      if (initial === null) throw new Error('请先设置初始时间')
      const next = minute(newInitialTimeMs)
      const scanned = next < initial
      const addedCount = scanned ? scan(next, initial).length : 0
      initial = next
      return { scanned, addedCount }
    },
    async listDirectories() {
      return { directories: structuredClone(directories) }
    },
    async importDirectories({ paths }) {
      const parsed = paths.map((path) =>
        path.split('/').map((part) => {
          if (directory(part, []) !== part) throw new Error('目录首尾不能有空格')
          return part
        }),
      )
      const index = new Map(directories.map((t) => [t.relativePath.toLowerCase(), t]))
      const before = index.size
      for (const parts of parsed) {
        let parent: Directory | undefined
        let key = ''
        for (const part of parts) {
          key += (key ? '/' : '') + part.toLowerCase()
          parent = index.get(key) ?? add(parent, part)
          index.set(key, parent)
        }
      }
      return { addedCount: index.size - before }
    },
    async moveDirectory({ sourceId, parentId, token, action }) {
      const source = find(sourceId)
      const parent = parentId == null ? undefined : find(parentId)
      const child = (id: number | null, name: string) => directories.find(d =>
        d.parentId === id && d.name.toLowerCase() === name.toLowerCase())
      const tree = (root: Directory) => directories.filter(d =>
        d === root || d.relativePath.startsWith(root.relativePath + '/'))
      const items = tree(source)
      const other = child(parentId, source.name)
      if (source.parentId === parentId || (parent && items.includes(parent)) || (other && tree(other).includes(source)))
        throw new Error('不能移入自身、后代或覆盖上级目录')
      const result: FolderResult = { path: source.relativePath }
      const path = (d: Directory) => (d.parentId == null ? '' : find(d.parentId).relativePath + '/') + d.name
      const changed = new Set(items)
      if (other) {
        const old = tree(other)
        const count = (nodes: Directory[]) => nodes.reduce((n, d) => n + d.photoCount, 0)
        const revision = JSON.stringify([
          sourceId,
          parentId,
          items,
          old,
          [...rows.values()].filter((r) => r.deletedAtMs === null).map((r) => [r.entryId, r.assignedDirectoryId]),
        ])
        if (!action || revision !== token) return { conflict: {
          token: revision, source: source.relativePath, target: other.relativePath,
          photos: count(old), folders: old.length - 1, incoming: count(items), children: items.length - 1,
        }}
        if (action === 'replace') {
          let n = 1
          while (child(parentId, '替换备份 ' + n)) n++
          other.name = '替换备份 ' + n
          for (const d of old.sort((a,b) => a.relativePath.length - b.relativePath.length)) {
            d.relativePath = path(d)
            changed.add(d)
          }
          result.backup = other.relativePath
        }
      } else if (action) throw new Error('目录已变化，请重新拖动')
      const targets = new Map<number, Directory>()
      for (const d of items.sort((a,b) => a.relativePath.length - b.relativePath.length)) {
        const next = d === source ? parentId : targets.get(d.parentId!)!.id
        const match = child(next, d.name)
        if (match && match !== d) {
          match.sortCount += d.sortCount
          match.photoCount += d.photoCount
          directories.splice(directories.indexOf(d), 1)
          targets.set(d.id, match)
        } else {
          d.parentId = next
          d.subfolderId = next == null ? null : d.id
          d.relativePath = path(d)
          targets.set(d.id, d)
        }
      }
      for (const row of rows.values()) {
        const d = row.assignedDirectoryId == null ? undefined : targets.get(row.assignedDirectoryId) ?? find(row.assignedDirectoryId)
        if (!d || (!targets.has(row.assignedDirectoryId!) && !changed.has(d))) continue
        row.assignedDirectoryId = d.id
        row.assignedSubfolderId = d.subfolderId
        if (row.deletedAtMs === null) transferHook()?.enqueue(row.entryId, row.mediaId, d.relativePath, row.displayName)
      }
      result.path = targets.get(sourceId)!.relativePath
      return result
    },
    async createDirectory({ parentId, name }) {
      const parent = parentId === null ? undefined : find(parentId)
      return { ...add(parent, directory(name, directories.filter((t) => t.parentId === parentId))) }
    },
    async listDirectoryPhotos({ directoryId, includeDeferred }) {
      return list(directoryId, includeDeferred)
    },
    async sortPhoto(options) {
      const row = photo(resolveId(options))
      if (!validSort(row.assignedDirectoryId, options.targetDirectoryId, options.viaDirectoryId)) throw new Error('目录不匹配')
      return move(row, options.targetDirectoryId, true)
    },
    async returnPhotoToParent(options) {
      const row = photo(resolveId(options))
      if (row.assignedDirectoryId === null) throw new Error('已在根目录')
      return move(row, find(row.assignedDirectoryId).parentId, false)
    },
    async deferPhoto(options) {
      const row = photo(resolveId(options))
      if (row.assignedDirectoryId !== null) throw new Error('图片已归档')
      row.deferredAtMs = Date.now()
    },
    async restoreDeferredPhoto(options) {
      photo(resolveId(options)).deferredAtMs = null
    },
    async undoMove(options) {
      const { expectedDirectoryId, restoreDirectoryId, restoreDeferred, decrementDirectoryId } = options
      const row = photo(resolveId(options))
      if (row.assignedDirectoryId !== expectedDirectoryId) throw new Error('图片位置已变更')
      const via = options.viaDirectoryId
      const sort = expectedDirectoryId != null && validSort(restoreDirectoryId, expectedDirectoryId, via)
      const back = via == null && restoreDirectoryId != null && find(restoreDirectoryId).parentId === expectedDirectoryId
      if ((!sort && !back) || (restoreDeferred && restoreDirectoryId != null) ||
          (decrementDirectoryId != null && (!sort || expectedDirectoryId !== decrementDirectoryId))) {
        throw new Error('撤销目录无效')
      }
      move(row, restoreDirectoryId, false)
      if (restoreDeferred) row.deferredAtMs = Date.now()
      if (decrementDirectoryId != null) {
        const target = find(decrementDirectoryId)
        target.sortCount = Math.max(0, target.sortCount - 1)
      }
    },
    async duplicatePhotoToRoot({ entryId }) {
      const source = photo(entryId)
      const now = Date.now()
      const createdId = allocateEntryId()
      const copy: MockRow = {
        ...source,
        entryId: createdId,
        discoveredAtMs: now,
        assignedDirectoryId: null,
        assignedSubfolderId: null,
        deferredAtMs: null,
        storedUri: unavailable.has(source.mediaId) ? (source.storedUri ?? source.uri) : null,
        copiedAtMs: now,
        deletedAtMs: null,
      }
      rows.set(createdId, copy)
      return { entryId: createdId, sourceEntryId: source.entryId, mediaId: source.mediaId }
    },
    async undoDuplicatePhoto({ entryId }) {
      const row = rows.get(entryId)
      if (!row || row.deletedAtMs !== null || row.assignedDirectoryId !== null || row.copiedAtMs === null)
        throw new Error('副本位置已变化')
      rows.delete(entryId)
    },
    async deletePhotoEntry({ entryId }) {
      const row = photo(entryId)
      const fromDirectoryId = row.assignedDirectoryId
      const wasDeferred = row.deferredAtMs !== null
      row.deletedAtMs = Date.now()
      if (fromDirectoryId !== null) find(fromDirectoryId).photoCount--
      const transferOutcome = transferHook()?.deleteEntry(entryId) ?? 'none'
      return { entryId, mediaId: row.mediaId, fromDirectoryId, wasDeferred, transferOutcome }
    },
    async undoDeletePhoto({ entryId, transferOutcome }) {
      const row = rows.get(entryId)
      if (!row || row.deletedAtMs === null) throw new Error('记录不存在或已恢复')
      row.deletedAtMs = null
      const dir = row.assignedDirectoryId === null ? null : find(row.assignedDirectoryId)
      if (dir) dir.photoCount++
      transferHook()?.restoreEntry(entryId, row.mediaId, dir?.relativePath ?? null, row.displayName, transferOutcome)
    },
    async diagnoseScan() {
      const now = Date.now()
      const recentCutoff = now - 10 * 60 * 1000
      const sorted = [...new Map(sources.map((s) => [s.mediaId, s])).values()].sort(
        (a, b) => b.mediaId - a.mediaId,
      )
      const inWindow = sorted.filter((s) => initial !== null && s.addedAtMs >= initial && s.addedAtMs <= now)
      const activeCount = [...rows.values()].filter((r) => r.deletedAtMs === null).length
      return {
        checkedAtMs: now,
        sdkInt: 35,
        hasFullAccess: true,
        hasPartialAccess: false,
        initialTimeMs: initial,
        lastScanEndMs: end,
        ledgerCount: activeCount,
        expectedPath: 'Pictures/ 及 ShaftImages',
        expectedOwner: '空 / Shaft / vivo.xspace',
        queryError: null,
        totalVisible: sorted.length,
        recent10mCount: sorted.filter((s) => s.addedAtMs >= recentCutoff && s.addedAtMs <= now).length,
        inWindowCount: inWindow.length,
        pathMatchedCount: inWindow.length,
        ownerMatchedCount: inWindow.length,
        nameMatchedCount: inWindow.length,
        readyMatchedCount: inWindow.length,
        anyPathExactCount: sorted.length,
        anyPathShaftLikeCount: sorted.length,
        anyOwnerExactCount: sorted.length,
        anyOwnerNullCount: 0,
        anyNameMatchedCount: sorted.length,
        volumes: [{ name: 'external_primary', imageCount: sorted.length }],
        shaftPathGroups: sorted.length
          ? [
              {
                path: 'Pictures/ShaftImages/',
                owner: 'ceui.pixiv',
                count: sorted.length,
                latestAddedAtMs: sorted[0].addedAtMs,
                sampleShape: '<文本>_<8位>.png',
              },
            ]
          : [],
        samples: sorted.slice(0, 5).map((s) => ({
          mediaId: s.mediaId,
          uri: s.uri,
          path: 'Pictures/ShaftImages/',
          bucket: 'ShaftImages',
          volume: 'external_primary',
          dataPath: '/storage/emulated/0/Pictures/ShaftImages/<文本>_<8位>.png',
          owner: 'ceui.pixiv',
          nameShape: '<文本>_<8位>.png',
          mimeType: 'image/png',
          width: s.width,
          height: s.height,
          addedAtMs: s.addedAtMs,
          dateAddedSec: Math.floor(s.addedAtMs / 1000),
          dateModifiedSec: Math.floor(s.addedAtMs / 1000),
          dateTakenMs: s.addedAtMs,
          inWindow: initial !== null && s.addedAtMs >= initial && s.addedAtMs <= now,
          pathMatched: true,
          ownerMatched: true,
          nameMatched: true,
          ready: true,
          pending: false,
          sizeBytes: 1024,
          extraColumns: {},
          exif: {},
        })),
      }
    },
    async addListener(event: 'shaftSaved' | 'inboxChanged' | 'watchFailed', listener: ((photo: PicGrabPhoto) => void) | (() => void)) {
      if (event === 'inboxChanged') {
        const changed = listener as () => void
        changes.add(changed)
        return { async remove() { changes.delete(changed) } }
      }
      if (event === 'shaftSaved') listeners.add(listener)
      return { async remove() { listeners.delete(listener) } }
    },
  }
  return Object.assign(store, {
    simulateVisibility(mediaId: number, visible: boolean) {
      if (unavailable.has(mediaId) !== visible) return
      if (visible) unavailable.delete(mediaId)
      else unavailable.add(mediaId)
      changes.forEach(listener => listener())
    },
    simulateSave(source: SourcePhoto) {
      sources.push(source)
      if (initial === null || end === null) return
      for (const row of scan(Math.max(initial, end - 60000), Date.now()))
        listeners.forEach(listener => listener({ ...row }))
    },
  })
}

export const picGrabStore: PicGrabStore = Capacitor.getPlatform() === 'android' ? watcher : createMockPicGrabStore()
