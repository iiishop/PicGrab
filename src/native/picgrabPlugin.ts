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
export type Move = MediaId & {
  fromDirectoryId: number | null
  toDirectoryId: number | null
  wasDeferred: boolean
  countedSort: boolean
}
export type SourcePhoto = Photo & MediaId & { displayName: string; addedAtMs: number }
export type PicGrabPhoto = SourcePhoto & {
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
  sortPhoto(options: MediaId & { targetDirectoryId: number }): Promise<Move>
  returnPhotoToParent(options: MediaId): Promise<Move>
  deferPhoto(options: MediaId): Promise<void>
  restoreDeferredPhoto(options: MediaId): Promise<void>
  undoMove(options: MediaId & {
    expectedDirectoryId: number | null
    restoreDirectoryId: number | null
    restoreDeferred?: boolean
    decrementDirectoryId?: number
  }): Promise<void>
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

export function createMockPicGrabStore(sources: SourcePhoto[] = []) {
  let initial: number | null = null
  let end: number | null = null
  const directories: Directory[] = []
  const rows = new Map<number, PicGrabPhoto>()
  const unavailable = new Set<number>()
  const changes = new Set<() => void>()
  const listeners = new Set<(photo: PicGrabPhoto) => void>()

  function scan(from: number, to: number) {
    const fresh: PicGrabPhoto[] = []
    for (const source of sources) {
      if (source.addedAtMs < from || source.addedAtMs > to || rows.has(source.mediaId)) continue
      const row = { ...source, discoveredAtMs: Date.now(), assignedSubfolderId: null, assignedDirectoryId: null, deferredAtMs: null, storedUri: null }
      rows.set(source.mediaId, row)
      fresh.push(row)
    }
    return fresh
  }

  function photos(filter: (row: PicGrabPhoto) => boolean) {
    return { photos: [...rows.values()].filter(filter).map(row => ({ ...row }))
      .sort((a, b) => b.addedAtMs - a.addedAtMs || b.mediaId - a.mediaId) }
  }

  function list(directoryId: number | null, includeDeferred = false) {
    const visible = photos(row => row.assignedDirectoryId === directoryId &&
      (!unavailable.has(row.mediaId) || !!row.storedUri)).photos
    return {
      photos: includeDeferred ? visible : visible.filter(p => p.deferredAtMs === null),
      deferredCount: visible.filter(p => p.deferredAtMs !== null).length,
    }
  }

  function photo(id: number) {
    const row = rows.get(id)
    if (!row || (unavailable.has(id) && !row.storedUri)) throw new Error('图片不存在')
    return row
  }

  function find(id: number) {
    const result = directories.find(d => d.id === id)
    if (!result) throw new Error('目录不存在')
    return result
  }

  let lastId = 0
  function add(parent: Directory | undefined, name: string) {
    const id = ++lastId
    const item = {
      id, name, createdAtMs: Date.now(), parentId: parent?.id ?? null, sortCount: 0, photoCount: 0,
      subfolderId: parent ? id : null, relativePath: parent ? parent.relativePath + '/' + name : name,
    }
    directories.push(item)
    return item
  }

  function queue() {
    return (globalThis as {
      __picgrabMockTransfer?: { enqueue(m: number, d: string, f: string): void; cancel(m: number): void }
    }).__picgrabMockTransfer
  }

  function move(row: PicGrabPhoto, toDirectoryId: number | null, countedSort: boolean) {
    const { mediaId, assignedDirectoryId: fromDirectoryId } = row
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
    row.storedUri = target || unavailable.has(mediaId) ? row.uri : null
    const hook = queue()
    if (target) hook?.enqueue(mediaId, target.relativePath, row.displayName)
    else hook?.cancel(mediaId)
    return { mediaId, fromDirectoryId, toDirectoryId, wasDeferred, countedSort }
  }

  function boot() {
    if (initial !== null) {
      const now = Date.now()
      scan(Math.max(initial, (end ?? initial) - 60000), now)
      end = now
    }
    return { initialTimeMs: initial, lastScanEndMs: end, watching: initial !== null,
      directories: structuredClone(directories), ...list(null) }
  }

  const store: PicGrabStore = {
    async bootstrap() { return boot() },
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
    async listDirectories() { return { directories: structuredClone(directories) } },
    async importDirectories({ paths }) {
      const parsed = paths.map(path => path.split('/').map(part => {
        if (directory(part, []) !== part) throw new Error('目录首尾不能有空格')
        return part
      }))
      const index = new Map(directories.map(t => [t.relativePath.toLowerCase(), t]))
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
        const revision = JSON.stringify([sourceId, parentId, items, old, [...rows.values()].map(r => [r.mediaId, r.assignedDirectoryId])])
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
        queue()?.enqueue(row.mediaId, d.relativePath, row.displayName)
      }
      result.path = targets.get(sourceId)!.relativePath
      return result
    },
    async createDirectory({ parentId, name }) {
      const parent = parentId === null ? undefined : find(parentId)
      return { ...add(parent, directory(name, directories.filter(t => t.parentId === parentId))) }
    },
    async listDirectoryPhotos({ directoryId, includeDeferred }) { return list(directoryId, includeDeferred) },
    async sortPhoto({ mediaId, targetDirectoryId }) {
      const row = photo(mediaId)
      if (find(targetDirectoryId).parentId !== row.assignedDirectoryId) throw new Error('目录不匹配')
      return move(row, targetDirectoryId, true)
    },
    async returnPhotoToParent({ mediaId }) {
      const row = photo(mediaId)
      if (row.assignedDirectoryId === null) throw new Error('已在根目录')
      return move(row, find(row.assignedDirectoryId).parentId, false)
    },
    async deferPhoto({ mediaId }) {
      const row = photo(mediaId)
      if (row.assignedDirectoryId !== null) throw new Error('图片已归档')
      row.deferredAtMs = Date.now()
    },
    async restoreDeferredPhoto({ mediaId }) { photo(mediaId).deferredAtMs = null },
    async undoMove({ mediaId, expectedDirectoryId, restoreDirectoryId, restoreDeferred, decrementDirectoryId }) {
      const row = photo(mediaId)
      if (row.assignedDirectoryId !== expectedDirectoryId) throw new Error('图片位置已变更')
      move(row, restoreDirectoryId, false)
      if (restoreDeferred) row.deferredAtMs = Date.now()
      if (decrementDirectoryId != null) {
        const target = find(decrementDirectoryId)
        target.sortCount = Math.max(0, target.sortCount - 1)
      }
    },
    async diagnoseScan() {
      const now = Date.now()
      const recentCutoff = now - 10 * 60 * 1000
      const sorted = [...new Map(sources.map((s) => [s.mediaId, s])).values()].sort(
        (a, b) => b.mediaId - a.mediaId,
      )
      const inWindow = sorted.filter((s) => initial !== null && s.addedAtMs >= initial && s.addedAtMs <= now)
      return {
        checkedAtMs: now,
        sdkInt: 35,
        hasFullAccess: true,
        hasPartialAccess: false,
        initialTimeMs: initial,
        lastScanEndMs: end,
        ledgerCount: rows.size,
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
