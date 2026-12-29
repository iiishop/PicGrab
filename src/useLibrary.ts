import { useEffect, useRef, useState } from 'react'
import { picGrabStore as store, type PicGrabState, type PicGrabPhoto } from './native/picgrabPlugin'

export function reason(error: unknown) {
  const { code, message } = (error ?? {}) as { code?: string; message?: string }
  if (code === 'PERMISSION') return '请在系统设置中允许访问所有照片，再重试'
  if (code === 'STORAGE') return '请检查照片权限和可用空间，再重试'
  return message || '操作失败，请重试'
}

type Scope = { directoryId: number | null; deferred: boolean }
const root: Scope = { directoryId: null, deferred: false }

async function readPhotos({ directoryId, deferred }: Scope) {
  const { photos, deferredCount } = await store.listDirectoryPhotos({
    directoryId,
    includeDeferred: deferred,
  })
  return { deferredCount, photos: deferred ? photos.filter((p) => p.deferredAtMs != null) : photos }
}

export function useLibrary(hold: boolean, reading: boolean) {
  const [state, set] = useState<PicGrabState>()
  const [scope, enter] = useState(root)
  const [stopped, stop] = useState(false)
  const [busy, working] = useState(false)
  const [error, report] = useState('')
  const [events, notify] = useState(0)
  const [incoming, announce] = useState(0)
  const locked = useRef(false),
    failed = useRef(false),
    generation = useRef(0)
  const subscribed = useRef(false)
  const dirty = useRef<symbol | null>(null)
  const ready = state?.initialTimeMs != null
  // All writes share one synchronous lock. Refresh errors never replay the write.
  async function run(task: () => Promise<unknown>, onError: (message: string) => void = report) {
    if (locked.current) return
    locked.current = true
    generation.current++
    working(true)
    try {
      await task()
    } catch (e) {
      if ((e as { code?: string }).code === 'PERMISSION' && ready) fail()
      onError(reason(e))
    } finally {
      locked.current = false
      working(false)
      if (dirty.current) notify((n) => n + 1)
    }
  }
  // One FIFO owns the current scope until it drains. Gestures may append work
  // while a native write or a final read is in flight.
  const queue = useRef<(() => Promise<void>)[] | null>(null)
  const [processing, setProcessing] = useState(false)
  function enqueue(task: () => Promise<void>, onError: (message: string) => void) {
    if (failed.current || (locked.current && !queue.current)) return false
    generation.current++
    if (queue.current) {
      queue.current.push(task)
    } else {
      const pending = [task]
      queue.current = pending
      setProcessing(true)
      void run(async () => {
        try {
          do {
            while (pending.length && !failed.current) {
              const next = pending.shift()!
              try {
                await next()
              } catch (e) {
                if ((e as { code?: string }).code === 'PERMISSION') throw e
                onError(reason(e))
              }
            }
            if (!failed.current) await refresh()
          } while (pending.length && !failed.current)
        } finally {
          queue.current = null
          setProcessing(false)
        }
      }, onError)
    }
    return true
  }
  function fail() {
    failed.current = true
    generation.current++
    dirty.current = null
    announce(0)
    stop(true)
  }
  async function refresh(next = scope) {
    const token = generation.current
    try {
      const [{ directories }, result] = await Promise.all([store.listDirectories(), readPhotos(next)])
      if (token !== generation.current || failed.current) return
      enter(next)
      set((old) => old && { ...old, directories, ...result })
      announce(0)
      report('')
      return directories
    } catch (e) {
      if (token !== generation.current) return
      if ((e as { code?: string }).code === 'PERMISSION') fail()
      report(reason(e))
    }
  }
  async function open(initialTimeMs?: number) {
    failed.current = false
    report('')
    const data =
      initialTimeMs === undefined ? await store.bootstrap() : await store.initialize({ initialTimeMs })
    if (failed.current) return
    enter(root)
    set(data)
    stop(data.initialTimeMs !== null && !data.watching)
    return data
  }
  const [attempt, retry] = useState(0)
  useEffect(() => {
    let live = true
    const handles: { remove: () => Promise<void> }[] = []
    async function start() {
      function changed() {
        if (!live || failed.current) return
        dirty.current = Symbol()
        notify((n) => n + 1)
      }
      const inbox = await store.addListener('inboxChanged', changed)
      if (!live) return inbox.remove()
      handles.push(inbox)
      const saved = await store.addListener('shaftSaved', changed)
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
    if (!ready || busy || stopped || locked.current) return
    const defer = hold || reading
    if (!dirty.current && (!incoming || defer)) return
    // Reconcile removals even during a gesture. Only insertions can wait.
    // A write invalidates this read and replays outstanding events on unlock.
    const token = generation.current
    const change = dirty.current
    let live = true
    const current = () => live && token === generation.current && change === dirty.current && !failed.current
    void Promise.all([readPhotos(scope), store.listDirectories()]).then(
      ([{ photos, deferredCount }, { directories }]) => {
        if (!current()) return
        dirty.current = null
        const shown = new Set(state.photos.map((p) => p.entryId))
        const visible = defer ? photos.filter((p) => shown.has(p.entryId)) : photos
        announce(photos.length - visible.length)
        set((old) => old && { ...old, directories, deferredCount, photos: visible })
      },
      (e) => {
        if (!current()) return
        dirty.current = null
        if (e?.code === 'PERMISSION') fail()
        report(reason(e))
      },
    )
    return () => {
      live = false
    }
  }, [events, ready, hold, busy, stopped, reading, incoming])
  function remove(photos: PicGrabPhoto[]) {
    const ids = new Set(photos.map((p) => p.entryId))
    set((old) => old && { ...old, photos: old.photos.filter((p) => !ids.has(p.entryId)) })
  }
  function update(initialTimeMs: number) {
    set((old) => old && { ...old, initialTimeMs })
  }
  return {
    scope,
    state,
    ready,
    stopped,
    busy,
    processing,
    enqueue,
    error,
    incoming,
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
