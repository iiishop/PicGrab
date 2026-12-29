import { useEffect, useRef, useState } from 'react'
import {
  picGrabStore as store,
  type PicGrabState,
  type Subfolder,
  type Theme,
  type PicGrabPhoto,
} from './native/picgrabPlugin'

export function reason(error: unknown) {
  const { code, message } = (error ?? {}) as { code?: string; message?: string }
  if (code === 'PERMISSION') return '请在系统设置中允许访问所有照片，再重试'
  if (code === 'STORAGE') return '请检查照片权限和可用空间，再重试'
  return message || '操作失败，请重试'
}

export function useLibrary(hold: boolean, reading: boolean) {
  const [state, set] = useState<PicGrabState>()
  const [folders, setFolders] = useState<Subfolder[]>([])
  const [stopped, stop] = useState(false)
  const [busy, working] = useState(false)
  const [selectionError, selectionFailed] = useState('')
  const [error, report] = useState('')
  const [revision, bump] = useState(0)
  const [events, notify] = useState(0)
  const [incoming, announce] = useState(0)
  const locked = useRef(false),
    failed = useRef(false),
    generation = useRef(0)
  const subscribed = useRef(false)
  const active = useRef<number | null>(null)
  const pending = useRef(new Set<number>())
  const ready = state?.initialTimeMs != null
  // All writes share one synchronous lock. Refresh errors never replay the write.
  async function run(task: () => Promise<void>, onError = report) {
    if (locked.current) return
    locked.current = true
    working(true)
    try {
      await task()
    } catch (e) {
      if ((e as { code?: string }).code === 'PERMISSION' && ready) fail()
      onError(reason(e))
    } finally {
      locked.current = false
      working(false)
    }
  }
  function fail() {
    failed.current = true
    generation.current++
    pending.current.clear()
    announce(0)
    stop(true)
  }
  async function refresh() {
    const token = generation.current,
      themeId = active.current
    try {
      const [{ themes }, { photos }, { subfolders }] = await Promise.all([
        store.listThemes(),
        store.listInboxPhotos({ themeId }),
        themeId ? store.listSubfolders({ themeId }) : { subfolders: [] },
      ])
      if (token !== generation.current || failed.current) return
      set((old) => old && { ...old, activeThemeId: themeId, themes, photos })
      setFolders(subfolders)
      bump((n) => n + 1)
      report('')
    } catch (e) {
      report(reason(e))
    }
  }
  async function open(initialTimeMs?: number) {
    failed.current = false
    report('')
    const data =
      initialTimeMs === undefined ? await store.bootstrap() : await store.initialize({ initialTimeMs })
    if (failed.current) return
    active.current = data.activeThemeId
    set(data)
    stop(data.initialTimeMs !== null && !data.watching)
    if (data.activeThemeId) await refresh()
    return data
  }
  const [attempt, retry] = useState(0)
  useEffect(() => {
    let live = true
    const handles: { remove: () => Promise<void> }[] = []
    async function start() {
      const saved = await store.addListener('shaftSaved', (p) => {
        if (!live || failed.current) return
        pending.current.add(p.mediaId)
        notify((n) => n + 1)
      })
      if (!live) return saved.remove()
      handles.push(saved)
      const failure = await store.addListener('watchFailed', () => {
        if (live) fail()
      })
      if (!live) return failure.remove()
      handles.push(failure)
      subscribed.current = true
      await open()
    }
    // Defer registration past StrictMode's synchronous cleanup/replay.
    void Promise.resolve().then(() => {
      if (live) void run(start)
    })
    return () => {
      live = false
      subscribed.current = false
      handles.forEach((h) => void h.remove())
    }
  }, [attempt])
  useEffect(() => {
    if (!ready || hold || busy || stopped || !pending.current.size) return
    if (reading) {
      announce(pending.current.size)
      return
    }
    announce(0)
    const ids = pending.current
    pending.current = new Set()
    const count = [...ids].filter((id) => !state.photos.some((p) => p.mediaId === id)).length
    if (!count) return
    void run(refresh)
  }, [events, ready, hold, busy, stopped, reading])
  async function choose(theme: Theme) {
    selectionFailed('')
    await store.setActiveTheme({ themeId: theme.id })
    active.current = theme.id
    announce(0)
    await refresh()
  }
  function remove(photo: PicGrabPhoto) {
    set((old) => old && { ...old, photos: old.photos.filter((p) => p.mediaId !== photo.mediaId) })
  }
  function update(initialTimeMs: number) {
    set((old) => old && { ...old, initialTimeMs })
  }
  return {
    selectionError,
    selectionFailed,
    state,
    ready,
    stopped,
    folders,
    busy,
    error,
    revision,
    incoming,
    announce,
    choose,
    remove,
    run,
    open,
    refresh,
    update,
    retry: () =>
      subscribed.current
        ? run(async () => {
            await open()
          })
        : retry((n) => n + 1),
  }
}
