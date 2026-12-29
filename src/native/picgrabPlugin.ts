import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core'
import type { ScanDiagnostic } from '../diagnostic'
import type { Photo } from '../layout'

export type { ScanDiagnostic, ScanDiagnosticSample } from '../diagnostic'

type Entry = { id: number; name: string; createdAtMs: number }
export type Theme = Entry & {
  relativePath: string
  parentId: number | null
  /** V1 archive identity. Never substitute the theme ID. */
  subfolderId: number | null
}
type ThemeId = { themeId: number }
type FolderId = { subfolderId: number }
type MediaId = { mediaId: number }
export type Subfolder = Entry & ThemeId
export type SourcePhoto = Photo & MediaId & { displayName: string; addedAtMs: number }
export type PicGrabPhoto = SourcePhoto & {
  discoveredAtMs: number
  assignedSubfolderId: number | null
  /** Render storedUri ?? uri. uri always identifies the original. */
  storedUri: string | null
}
type Photos = { photos: PicGrabPhoto[] }
export type PicGrabState = Photos & {
  initialTimeMs: number | null
  lastScanEndMs: number | null
  activeThemeId: number | null
  watching: boolean
  themes: Theme[]
}

export interface PicGrabStore {
  bootstrap(): Promise<PicGrabState>
  initialize(options: { initialTimeMs: number }): Promise<PicGrabState>
  updateInitialTime(options: { newInitialTimeMs: number }): Promise<{ scanned: boolean; addedCount: number }>
  importDirectories(options: { paths: string[] }): Promise<{ addedCount: number }>
  listThemes(): Promise<{ themes: Theme[] }>
  createTheme(options: { name: string }): Promise<Theme>
  setActiveTheme(options: ThemeId): Promise<void>
  listSubfolders(options: ThemeId): Promise<{ subfolders: Subfolder[] }>
  createSubfolder(options: ThemeId & { name: string }): Promise<Subfolder>
  listInboxPhotos(options?: { themeId?: number | null }): Promise<Photos>
  listSubfolderPhotos(options: FolderId): Promise<Photos>
  excludePhoto(options: MediaId & ThemeId): Promise<void>
  undoExcludePhoto(options: MediaId & ThemeId): Promise<void>
  archivePhoto(options: MediaId & FolderId): Promise<void>
  undoArchivePhoto(options: MediaId): Promise<void>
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

function newest(a: Entry, b: Entry) {
  return b.createdAtMs - a.createdAtMs || b.id - a.id
}

export function createMockPicGrabStore(sources: SourcePhoto[] = []) {
  let initial: number | null = null
  let end: number | null = null
  let active: number | null = null
  const themes: Theme[] = []
  const folders: Subfolder[] = []
  const rows = new Map<number, PicGrabPhoto>()
  const unavailable = new Set<number>()
  const changes = new Set<() => void>()
  const excluded = new Set<string>()
  const listeners = new Set<(photo: PicGrabPhoto) => void>()

  function scan(from: number, to: number) {
    const fresh: PicGrabPhoto[] = []
    for (const source of sources) {
      if (source.addedAtMs < from || source.addedAtMs > to || rows.has(source.mediaId)) continue
      const row = { ...source, discoveredAtMs: Date.now(), assignedSubfolderId: null, storedUri: null }
      rows.set(source.mediaId, row)
      fresh.push(row)
    }
    return fresh
  }

  function photos(filter: (row: PicGrabPhoto) => boolean) {
    return { photos: [...rows.values()].filter(filter).map(row => ({ ...row }))
      .sort((a, b) => b.addedAtMs - a.addedAtMs || b.mediaId - a.mediaId) }
  }

  function inbox(themeId?: number | null) {
    return photos(row => !unavailable.has(row.mediaId) && row.assignedSubfolderId === null && !excluded.has(row.mediaId + ':' + themeId))
  }

  function photo(id: number) {
    const row = rows.get(id)
    if (!row || (unavailable.has(id) && !row.storedUri)) throw new Error('图片不存在')
    return row
  }

  function checkTheme(id: number) {
    if (!themes.some(item => item.id === id)) throw new Error('主题不存在')
  }

  function add(parent: Theme | undefined, name: string) {
    const createdAtMs = Date.now()
    const folder = parent && { id: folders.length + 1, themeId: parent.id, name, createdAtMs }
    if (folder) folders.push(folder)
    const theme = {
      id: themes.length + 1, name, createdAtMs, parentId: parent?.id ?? null,
      subfolderId: folder?.id ?? null, relativePath: parent ? parent.relativePath + '/' + name : name,
    }
    themes.push(theme)
    return theme
  }

  function boot() {
    if (initial !== null) {
      const now = Date.now()
      scan(Math.max(initial, (end ?? initial) - 60000), now)
      end = now
    }
    return { initialTimeMs: initial, lastScanEndMs: end, activeThemeId: active, watching: initial !== null,
      themes: [...themes].sort(newest), ...inbox(active) }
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
    async listThemes() { return { themes: [...themes].sort(newest) } },
    async importDirectories({ paths }) {
      const parsed = paths.map(path => path.split('/').map(part => {
        if (directory(part, []) !== part) throw new Error('目录首尾不能有空格')
        return part
      }))
      const index = new Map(themes.map(t => [t.relativePath.toLowerCase(), t]))
      const before = index.size
      for (const parts of parsed) {
        let parent: Theme | undefined
        let key = ''
        for (const part of parts) {
          key += (key ? '/' : '') + part.toLowerCase()
          parent = index.get(key) ?? add(parent, part)
          index.set(key, parent)
        }
      }
      return { addedCount: index.size - before }
    },
    async createTheme({ name }) {
      return add(undefined, directory(name, themes.filter(t => t.parentId === null)))
    },
    async setActiveTheme({ themeId }) { checkTheme(themeId); active = themeId },
    async listSubfolders({ themeId }) {
      return { subfolders: folders.filter(item => item.themeId === themeId).sort(newest) }
    },
    async createSubfolder({ themeId, name }) {
      checkTheme(themeId)
      const siblings = folders.filter(item => item.themeId === themeId)
      add(themes.find(t => t.id === themeId), directory(name, siblings))
      return folders[folders.length - 1]
    },
    async listInboxPhotos(options) { return inbox(options?.themeId) },
    async listSubfolderPhotos({ subfolderId }) { return photos(row => row.assignedSubfolderId === subfolderId) },
    async excludePhoto({ mediaId, themeId }) {
      checkTheme(themeId)
      photo(mediaId)
      excluded.add(mediaId + ':' + themeId)
    },
    async undoExcludePhoto({ mediaId, themeId }) { excluded.delete(mediaId + ':' + themeId) },
    async archivePhoto({ mediaId, subfolderId }) {
      const row = photo(mediaId)
      const folder = folders.find(item => item.id === subfolderId)
      if (!folder) throw new Error('目录不存在')
      if (row.assignedSubfolderId !== null && row.assignedSubfolderId !== subfolderId) throw new Error('图片已归档')
      row.assignedSubfolderId = subfolderId
      row.storedUri = row.uri
      const parent = themes.find(item => item.id === folder.themeId)
      const rel = parent ? parent.relativePath + '/' + folder.name : folder.name
      const hook = (globalThis as {
        __picgrabMockTransfer?: { enqueue(m: number, d: string, f: string): void; cancel(m: number): void }
      }).__picgrabMockTransfer
      hook?.enqueue(mediaId, rel, row.displayName)
    },
    async undoArchivePhoto({ mediaId }) {
      const row = photo(mediaId)
      row.assignedSubfolderId = row.storedUri = null
      const hook = (globalThis as {
        __picgrabMockTransfer?: { enqueue(m: number, d: string, f: string): void; cancel(m: number): void }
      }).__picgrabMockTransfer
      hook?.cancel(mediaId)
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
