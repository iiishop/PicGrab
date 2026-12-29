import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { BatchReceipt, Scope } from './batch'
import { picGrabStore as store, type Directory, type PicGrabState } from './native/picgrabPlugin'
import { errorReason, receiptRestoreDestination, sameScope, TaskCoordinator } from './taskCoordinator'

export const reason = errorReason

const root: Scope = { directoryId: null, deferred: false }

async function readPhotos({ directoryId, deferred }: Scope) {
  const { photos, deferredCount } = await store.listDirectoryPhotos({
    directoryId,
    includeDeferred: deferred,
  })
  return { deferredCount, photos: deferred ? photos.filter((p) => p.deferredAtMs != null) : photos }
}

function receiptDepartsScope(receipt: BatchReceipt, scope: Scope): number | null {
  switch (receipt.kind) {
    case 'move':
      return receipt.move.toDirectoryId === scope.directoryId && !scope.deferred
        ? receipt.photo.entryId
        : null
    case 'copy':
      return scope.directoryId === null && !scope.deferred ? receipt.createdEntryId : null
    case 'defer':
      return scope.directoryId === null && scope.deferred ? receipt.photo.entryId : null
    case 'restore':
      return scope.directoryId === null && !scope.deferred ? receipt.photo.entryId : null
    case 'delete':
      return null
  }
}

export function useLibrary(hold: boolean, reading: boolean, reducedMotion = false) {
  const [rawState, setRaw] = useState<PicGrabState>()
  const [scope, setScopeState] = useState<Scope>(root)
  const scopeRef = useRef<Scope>(root)
  const [stopped, stop] = useState(false)
  const [busy, working] = useState(false)
  const [error, report] = useState('')
  const [events, notify] = useState(0)
  const [incoming, announce] = useState(0)

  const structLocked = useRef(false)
  const failed = useRef(false)
  const navSeq = useRef(0)
  const navPending = useRef(false)
  const reconcileAfterNav = useRef(false)
  const readSeq = useRef(0)
  const dirSeq = useRef(0)
  const subscribed = useRef(false)
  const dirty = useRef<symbol | null>(null)
  const ready = rawState?.initialTimeMs != null
  const readyRef = useRef(false)
  readyRef.current = ready

  function setScope(next: Scope) {
    scopeRef.current = next
    setScopeState(next)
  }

  function fail() {
    failed.current = true
    navSeq.current++
    navPending.current = false
    reconcileAfterNav.current = false
    readSeq.current++
    dirSeq.current++
    dirty.current = null
    announce(0)
    stop(true)
  }

  // Lightweight metadata-only reconciliation so background commits update folder counts
  // without perturbing the current gallery's photo array reference.
  async function reconcileDirectoriesOnly() {
    if (failed.current || !readyRef.current) return
    const token = ++dirSeq.current
    try {
      const { directories } = await store.listDirectories()
      if (token !== dirSeq.current || failed.current) return
      setRaw((old) => (old ? { ...old, directories } : old))
    } catch {
      // Directory count refresh is best-effort; full reconcile runs on settle.
    }
  }

  // Reconcile the user's CURRENT scope without changing navigation, scroll, or selection.
  async function reconcileCurrentScope(options?: { allowInsert?: boolean }) {
    if (failed.current || !readyRef.current) return
    if (navPending.current) {
      reconcileAfterNav.current = true
      return
    }
    const targetScope = scopeRef.current
    const nToken = navSeq.current
    const rToken = ++readSeq.current
    const dToken = ++dirSeq.current
    try {
      const [{ directories }, result] = await Promise.all([
        store.listDirectories(),
        readPhotos(targetScope),
      ])
      if (nToken !== navSeq.current || rToken !== readSeq.current || failed.current) return
      setRaw((old) => {
        if (!old) return old
        if (options?.allowInsert === false) {
          const shown = new Set(old.photos.map((p) => p.entryId))
          const visible = result.photos.filter((p) => shown.has(p.entryId))
          announce(result.photos.length - visible.length)
          return {
            ...old,
            directories: dToken === dirSeq.current ? directories : old.directories,
            deferredCount: result.deferredCount,
            photos: visible,
          }
        }
        announce(0)
        return {
          ...old,
          directories: dToken === dirSeq.current ? directories : old.directories,
          ...result,
        }
      })
      report('')
      return directories
    } catch (e) {
      if (nToken !== navSeq.current || rToken !== readSeq.current) return
      if ((e as { code?: string }).code === 'PERMISSION') fail()
      report(reason(e))
    }
  }

  const coordinatorRef = useRef<TaskCoordinator | null>(null)
  if (!coordinatorRef.current) {
    coordinatorRef.current = new TaskCoordinator({
      store,
      ttlMs: reducedMotion ? 3100 : 3500,
      callbacks: {
        onCommitEntry: (task, receipt) => {
          const current = scopeRef.current
          // Immediately prune succeeded departure from rawState only while this task still owns
          // the entry so staying on the source page never resurrects committed items or drops
          // an entry already returned/mutated by a newer operation.
          if (
            task.leavesSource &&
            sameScope(task.sourceScope, current) &&
            coordinatorRef.current!.isEntryOwnedBy(receipt.photo.entryId, task.opSeq)
          ) {
            const removedId = receipt.photo.entryId
            setRaw((old) => old && { ...old, photos: old.photos.filter((p) => p.entryId !== removedId) })
          }
          if (
            (task.targetDirectoryId === current.directoryId && task.targetDeferred === current.deferred) ||
            (task.kind === 'copy' && current.directoryId === null && !current.deferred)
          ) {
            void reconcileCurrentScope()
          } else {
            void reconcileDirectoriesOnly()
          }
        },
        onCommitSettled: (outcome) => {
          // Synchronously drop ONLY still-owned confirmed departures before the async read completes
          // so superseded/returned entries are never briefly stripped (which would clear user selection).
          if (
            outcome.leavesSource &&
            outcome.ownedSucceeded.length > 0 &&
            sameScope(outcome.sourceScope, scopeRef.current)
          ) {
            const removedIds = new Set(outcome.ownedSucceeded.map((r) => r.photo.entryId))
            setRaw((old) => old && { ...old, photos: old.photos.filter((p) => !removedIds.has(p.entryId)) })
          }
          if (!navPending.current) readSeq.current++
          void reconcileCurrentScope()
        },
        onUndoEntry: (task, receipt) => {
          const current = scopeRef.current
          const departedId = receiptDepartsScope(receipt, current)
          if (departedId != null && coordinatorRef.current!.isEntryOwnedBy(departedId, task.opSeq)) {
            setRaw((old) => old && { ...old, photos: old.photos.filter((p) => p.entryId !== departedId) })
          }
          const restoreDest = receiptRestoreDestination(receipt)
          if (restoreDest && sameScope(restoreDest, current)) {
            void reconcileCurrentScope()
          } else {
            void reconcileDirectoriesOnly()
          }
        },
        onUndoSettled: (outcome) => {
          if (outcome.ownedSucceeded.length > 0) {
            const current = scopeRef.current
            const departedIds = new Set<number>()
            for (const r of outcome.ownedSucceeded) {
              const id = receiptDepartsScope(r, current)
              if (id != null) departedIds.add(id)
            }
            if (departedIds.size > 0) {
              setRaw((old) => old && { ...old, photos: old.photos.filter((p) => !departedIds.has(p.entryId)) })
            }
          }
          if (!navPending.current) readSeq.current++
          void reconcileCurrentScope()
        },
        onPermissionError: () => {
          if (readyRef.current) fail()
        },
      },
    })
  }
  const coordinator = coordinatorRef.current
  useEffect(() => {
    coordinator.setTtlMs(reducedMotion ? 3100 : 3500)
  }, [coordinator, reducedMotion])

  const tasks = useSyncExternalStore(coordinator.subscribe, coordinator.getSnapshot)

  // Structural/system writes (bootstrap, initialize, updateInitialTime, create/move/import directories).
  // Background photo tasks never acquire this lock, so navigation and disjoint operations stay non-blocking.
  async function run(task: () => Promise<unknown>, onError: (message: string) => void = report) {
    if (structLocked.current) return
    structLocked.current = true
    readSeq.current++
    working(true)
    try {
      await task()
    } catch (e) {
      if ((e as { code?: string }).code === 'PERMISSION' && readyRef.current) fail()
      onError(reason(e))
    } finally {
      structLocked.current = false
      working(false)
      if (dirty.current) notify((n) => n + 1)
    }
  }

  function cancelPendingNav() {
    if (!navPending.current) return
    navSeq.current++
    navPending.current = false
    reconcileAfterNav.current = false
  }

  // Explicit navigation to a scope. Never blocked by background photo tasks; latest nav always wins.
  async function refresh(next: Scope = scopeRef.current): Promise<Directory[] | undefined> {
    if (failed.current) return
    const changingScope = !sameScope(next, scopeRef.current)
    const nToken = changingScope ? ++navSeq.current : navSeq.current
    const rToken = ++readSeq.current
    const dToken = ++dirSeq.current
    if (changingScope) navPending.current = true
    try {
      const [{ directories }, result] = await Promise.all([store.listDirectories(), readPhotos(next)])
      if (nToken !== navSeq.current || rToken !== readSeq.current || failed.current) return
      if (changingScope) navPending.current = false
      setScope(next)
      setRaw((old) => old && { ...old, directories: dToken === dirSeq.current ? directories : old.directories, ...result })
      announce(0)
      report('')
      if (coordinator.hasUnresolvedJournal()) {
        void coordinator.reconcileInterrupted()
      }
      if (reconcileAfterNav.current) {
        reconcileAfterNav.current = false
        void reconcileCurrentScope()
      }
      return directories
    } catch (e) {
      if (nToken !== navSeq.current || rToken !== readSeq.current) return
      if (changingScope) navPending.current = false
      if ((e as { code?: string }).code === 'PERMISSION') fail()
      report(reason(e))
    }
  }

  async function open(initialTimeMs?: number) {
    failed.current = false
    report('')
    const nToken = ++navSeq.current
    navPending.current = false
    reconcileAfterNav.current = false
    const rToken = ++readSeq.current
    const dToken = ++dirSeq.current
    const data =
      initialTimeMs === undefined ? await store.bootstrap() : await store.initialize({ initialTimeMs })
    if (failed.current || nToken !== navSeq.current || rToken !== readSeq.current) return
    dirSeq.current = dToken
    setScope(root)
    setRaw(data)
    const isStopped = data.initialTimeMs !== null && !data.watching
    stop(isStopped)
    if (data.initialTimeMs !== null && !isStopped) {
      void coordinator.reconcileInterrupted().then((recovered) => {
        if (recovered.length) void reconcileCurrentScope()
      })
    }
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

  // Background/foreground visibility reconciliation.
  useEffect(() => {
    function handleVisibility() {
      const hidden = document.hidden
      coordinator.setHidden(hidden)
      if (!hidden && readyRef.current && !failed.current && !structLocked.current) {
        if (coordinator.hasUnresolvedJournal()) {
          void coordinator.reconcileInterrupted().then((recovered) => {
            if (recovered.length) void reconcileCurrentScope({ allowInsert: !(hold || reading) })
          })
        }
        void reconcileCurrentScope({ allowInsert: !(hold || reading) })
      }
    }
    coordinator.setHidden(document.hidden)
    document.addEventListener('visibilitychange', handleVisibility)
    return () => document.removeEventListener('visibilitychange', handleVisibility)
  }, [coordinator, hold, reading])

  // External gallery/MediaStore events reconcile even while background photo tasks are running.
  useEffect(() => {
    if (!ready || busy || stopped || structLocked.current || navPending.current) return
    const defer = hold || reading
    if (!dirty.current && (!incoming || defer)) return
    const currentScope = scopeRef.current
    const nToken = navSeq.current
    const rToken = ++readSeq.current
    const dToken = ++dirSeq.current
    const change = dirty.current
    let live = true
    const stillCurrent = () =>
      live &&
      nToken === navSeq.current &&
      rToken === readSeq.current &&
      change === dirty.current &&
      !failed.current
    void Promise.all([readPhotos(currentScope), store.listDirectories()]).then(
      ([{ photos, deferredCount }, { directories }]) => {
        if (!stillCurrent()) return
        dirty.current = null
        setRaw((old) => {
          if (!old) return old
          const shown = new Set(old.photos.map((p) => p.entryId))
          const visible = defer ? photos.filter((p) => shown.has(p.entryId)) : photos
          announce(photos.length - visible.length)
          return {
            ...old,
            directories: dToken === dirSeq.current ? directories : old.directories,
            deferredCount,
            photos: visible,
          }
        })
      },
      (e) => {
        if (!stillCurrent()) return
        dirty.current = null
        if (e?.code === 'PERMISSION') fail()
        report(reason(e))
      },
    )
    return () => {
      live = false
    }
  }, [events, ready, hold, busy, stopped, reading, incoming])

  // Receipt auto-dismiss timer (paused during active tasks or background).
  useEffect(() => {
    const delay = coordinator.nextExpiryMs()
    if (delay == null) return
    const timer = window.setTimeout(() => coordinator.pruneExpiredReceipts(), delay)
    return () => window.clearTimeout(timer)
  }, [coordinator, tasks.receipts, tasks.processing])

  // Overlay in-flight departures on top of rawState so returning to a source scope mid-batch
  // never ghosts departing items back into the selectable grid.
  const state = useMemo<PicGrabState | undefined>(() => {
    if (!rawState) return undefined
    const projected = coordinator.projectPhotos(rawState.photos, scope)
    if (
      projected.length === rawState.photos.length &&
      projected.every((p, idx) => p === rawState.photos[idx])
    ) {
      return rawState
    }
    return { ...rawState, photos: projected }
  }, [rawState, scope, coordinator, tasks.activeTasks])

  function update(initialTimeMs: number) {
    setRaw((old) => old && { ...old, initialTimeMs })
  }

  return {
    scope,
    scopeRef,
    state,
    ready,
    stopped,
    busy,
    processing: tasks.processing,
    tasks,
    coordinator,
    error,
    incoming,
    run,
    open,
    refresh,
    cancelPendingNav,
    reconcileCurrentScope,
    update,
    retry: () =>
      subscribed.current
        ? run(async () => {
            await open()
          })
        : retry((n) => n + 1),
  }
}
