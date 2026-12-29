import { DirectoryLabel } from './DirectoryLabel'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { transition } from './transition'
import { Create, TimeForm, type Creation } from './Forms'
import { rank } from './targets'
import { Gallery, Preview, src, type Source, type Press } from './Gallery'
import {
  picGrabStore as store,
  type Conflict,
  type FolderMove,
  type PicGrabPhoto,
} from './native/picgrabPlugin'
import type { ComputerDraft } from './native/computer'
import { Transfer } from './Transfer'
import { Sorter, FolderIcon, type SortChoice } from './Sorter'
import { FolderConflict, useFolderDrag } from './FolderDrag'
import { FolderBrowser } from './FolderBrowser'
import {
  formatEntryPreview,
  pendingEntriesOf,
  sameScope,
  type CompletedReceipt,
} from './taskCoordinator'
import { reason, useLibrary } from './useLibrary'

function ReceiptMessage({ message }: { message: string }) {
  const destination = message.match(/^(.*?已(?:归档到|退回) )(.+)$/)
  if (!destination) return <span>{message}</span>
  return (
    <span className="receipt-message">
      {destination[1]}
      <DirectoryLabel path={destination[2]} />
    </span>
  )
}

export default function App() {
  const [tab, switchTab] = useState<'inbox' | 'folders' | 'transfer'>('inbox')
  const tabRef = useRef(tab)
  tabRef.current = tab
  const browser = useRef<{ back: () => boolean }>(null)
  const [visit, setVisit] = useState<{
    target: number
    scope: { directoryId: number | null; deferred: boolean }
  }>()
  const visitRef = useRef(visit)
  visitRef.current = visit
  const savedTop = useRef<number | null>(null)
  const inbox = tab === 'inbox' || !!visit
  const [computerDraft, setComputerDraft] = useState<ComputerDraft>()
  const [savingComputer, setSavingComputer] = useState(false)
  const [source, preview] = useState<Source>()
  const [selected, select] = useState<Map<number, PicGrabPhoto>>()
  const selectedRef = useRef<Map<number, PicGrabPhoto> | undefined>(selected)
  selectedRef.current = selected
  const selectionVersion = useRef(0)

  function clearSelection() {
    selectionVersion.current++
    selectedRef.current = undefined
    select(undefined)
  }

  function openPreview(next: Source) {
    selectionVersion.current++
    preview(next)
  }
  const [press, sort] = useState<Press>()
  const [creation, create] = useState<Creation>()
  const [settings, configure] = useState(false)
  const [all, expand] = useState(false)
  const [guardedTaskId, setGuardedTaskId] = useState<number | null>(null)
  const [notice, tell] = useState('')
  const [collision, ask] = useState<{ move: FolderMove; conflict: Conflict }>()
  const [problem, warn] = useState('')
  const reduced = useReducedMotion()
  const feed = useRef<HTMLElement>(null)
  const [reading, read] = useState(false)
  const lib = useLibrary(!!source || !!press || !!creation, reading || !inbox, !!reduced)
  const { state, ready, stopped, busy, run, refresh, tasks, coordinator } = lib
  const { directoryId, deferred } = lib.scope
  const current = state?.directories.find((d) => d.id === directoryId)
  const folders = rank(state?.directories.filter((d) => d.parentId === directoryId) ?? [])
  const path = deferred ? '暂不分拣' : (current?.relativePath ?? '根目录')
  const modal = !!(source || press || creation || settings || collision)
  const records = tasks.receipts
  const activeTasks = tasks.activeTasks
  const latestFailed = tasks.failedTasks[0]
  const latestFailedConflict = latestFailed ? coordinator.getFailedTaskConflict(latestFailed) : undefined

  useEffect(() => {
    if (!activeTasks.length && notice.includes('完成后自动恢复')) tell('')
  }, [activeTasks.length, notice])

  function moveFolder(move: FolderMove) {
    ask(undefined)
    const conflictReason = coordinator.getDirectoryMoveConflict(
      move.sourceId,
      move.parentId,
      state?.directories ?? [],
    )
    if (conflictReason) {
      warn(conflictReason)
      return
    }
    void run(async () => {
      const result = await store.moveDirectory(move)
      if (result.conflict) {
        ask({ move, conflict: result.conflict })
        return
      }
      // Only invalidate undo receipts whose parent-child relation or deleted folder disappeared.
      const directories = await refresh()
      if (!directories) return
      coordinator.invalidateReceiptsForDirectories(directories)
      tell('已移至 ' + result.path + (result.backup ? ' · 原目录已存入 ' + result.backup : ''))
      if (result.pending) warn('图库副本路径待同步，重启后自动重试')
    }, warn)
  }

  const drag = useFolderDrag(ready && inbox && !modal && !busy && !stopped && !lib.error, current, moveFolder)

  function go(id: number | null, nextDeferred = false) {
    if (busy) return
    void refresh({ directoryId: id, deferred: nextDeferred })
  }

  function openFolder(target: number) {
    if (busy) return
    const originScope = lib.scopeRef.current
    void refresh({ directoryId: target, deferred: false }).then((directories) => {
      if (directories) setVisit({ target, scope: originScope })
    })
  }

  function navigate(next: typeof tab) {
    if (busy) return
    if (!visit) {
      lib.cancelPendingNav()
      if (tab === 'inbox' && next !== tab) savedTop.current = feed.current?.scrollTop ?? 0
      return switchTab(next)
    }
    const previous = visit.scope.directoryId
    const removed = previous !== null && !state?.directories.some((d) => d.id === previous)
    const destination = removed ? { directoryId: null, deferred: false } : visit.scope
    void refresh(destination).then((directories) => {
      if (directories) {
        setVisit(undefined)
        switchTab(next)
      }
    })
  }

  useLayoutEffect(() => {
    feed.current?.scrollTo(0, 0)
    read(false)
    tell('')
    warn('')
  }, [directoryId, deferred, visit])

  useLayoutEffect(() => {
    if (tab !== 'inbox' || savedTop.current === null) return
    feed.current?.scrollTo(0, savedTop.current)
    read(savedTop.current > 8)
    savedTop.current = null
  }, [tab])

  useLayoutEffect(() => {
    clearSelection()
    setGuardedTaskId(null)
  }, [directoryId, deferred, visit, tab, stopped])

  useLayoutEffect(() => {
    if (!state || !selected || press || busy) return
    const ids = new Set(state.photos.map((p) => p.entryId))
    const valid = new Map([...selected].filter(([id]) => ids.has(id)))
    if (valid.size !== selected.size) {
      const next = valid.size ? valid : undefined
      selectedRef.current = next
      select(next)
      tell(`${selected.size - valid.size} 张已不可用`)
    }
  }, [state, selected, press, busy])

  const opener = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    if (!modal) opener.current?.focus({ preventScroll: true })
  }, [modal])

  useEffect(() => {
    // Install before pointerdown so WebView keeps the first move cancelable.
    const prevent = (e: TouchEvent) => {
      if (e.cancelable && document.querySelector('.sort:not([inert]) .spoke')) e.preventDefault()
    }
    window.addEventListener('touchmove', prevent, { passive: false })
    return () => window.removeEventListener('touchmove', prevent)
  }, [])

  useEffect(() => {
    if (stopped) {
      preview(undefined)
      sort(undefined)
      coordinator.reset()
      setVisit(undefined)
      savedTop.current = null
      switchTab('inbox')
      create(undefined)
      configure(false)
      ask(undefined)
    }
  }, [stopped, coordinator])

  useLayoutEffect(() => {
    const target = press ?? (inbox ? source : undefined)
    if (!target || !state || stopped || state.photos.some((p) => p.entryId === target.photo.entryId)) return
    preview(undefined)
    sort(undefined)
    tell('原图已不可用')
  }, [state, stopped, inbox, source, press])

  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => tell(''), 2600)
    return () => clearTimeout(timer)
  }, [notice])

  useEffect(() => {
    if (guardedTaskId == null) return
    if (!activeTasks.some((t) => t.id === guardedTaskId)) {
      setGuardedTaskId(null)
      return
    }
    const timer = setTimeout(() => setGuardedTaskId(null), 3200)
    return () => clearTimeout(timer)
  }, [guardedTaskId, activeTasks])

  useEffect(() => {
    if (records.length <= 1) expand(false)
  }, [records.length])

  useEffect(() => {
    function back(e: Event) {
      if ((e instanceof KeyboardEvent && (e.key !== 'Escape' || e.isComposing)) || (press && !creation))
        return
      if (drag.cancel()) return e.preventDefault()
      if (collision) ask(undefined)
      else if (busy || (tab === 'transfer' && savingComputer)) e.preventDefault()
      else if (creation) create(undefined)
      else if (source) preview(undefined)
      else if (settings) configure(false)
      else if (all) expand(false)
      else if (tab === 'transfer' && computerDraft !== undefined) setComputerDraft(undefined)
      else if (selected) clearSelection()
      else if (visit && directoryId === visit.target) navigate('folders')
      else if (tab === 'folders' && !visit) {
        if (!browser.current?.back()) switchTab('inbox')
      } else if (!inbox) switchTab('inbox')
      else if (current || deferred) go(current?.parentId ?? null)
      else return
      e.preventDefault()
    }
    window.addEventListener('picgrab-back', back)
    window.addEventListener('keydown', back)
    return () => {
      window.removeEventListener('picgrab-back', back)
      window.removeEventListener('keydown', back)
    }
  })

  if (stopped || !state)
    return (
      <main className="empty">
        <strong className="brand">PicGrab</strong>
        <p>{lib.error || (stopped ? '监听中断，请检查照片访问权限' : '补扫中…')}</p>
        {(stopped || lib.error) && (
          <button disabled={busy} className="primary" onClick={lib.retry}>
            重试
          </button>
        )}
      </main>
    )

  if (!ready)
    return (
      <main className="center">
        <TimeForm lib={lib} found={() => tell('found')} />
      </main>
    )

  const blocked = busy || !!lib.error

  function startSort(next: Press) {
    if (!next.batch) {
      const lock = coordinator.getEntryLock(next.photo.entryId)
      if (lock) {
        tell(lock.reason)
        return
      }
    }
    selectionVersion.current++
    sort(next)
  }

  function handleCommitSettled(
    outcome: import('./taskCoordinator').CommitTaskOutcome,
    version: number,
    done?: (ok: boolean) => void,
    allowAutoSelect = false,
  ) {
    const stillHere =
      sameScope(lib.scopeRef.current, outcome.sourceScope) &&
      (tabRef.current === 'inbox' || !!visitRef.current)
    if (outcome.succeeded.length > 0 && version === selectionVersion.current && stillHere) {
      done?.(true)
    }
    if (outcome.failed.length > 0) {
      if (
        allowAutoSelect &&
        outcome.batch &&
        version === selectionVersion.current &&
        stillHere &&
        !selectedRef.current
      ) {
        const next = new Map(outcome.failed.map(({ photo }) => [photo.entryId, photo]))
        selectedRef.current = next
        select(next)
      }
      // When outcome.failedTask exists, latestFailed in tasks.failedTasks drives problemText live
      // so superseding those entries via a newer operation clears the error bar automatically.
      if (!outcome.failedTask) {
        warn(
          outcome.batch
            ? `批次 #${outcome.batchNo}：成功 ${outcome.succeeded.length} 张，失败 ${outcome.failed.length} 张`
            : outcome.failed[0].message,
        )
      }
    }
  }

  function commit(choice: SortChoice, done: (ok: boolean) => void) {
    if (!press || blocked || document.hidden) return done(false)
    const { photo, batch } = press
    const before = feed.current?.scrollTop ?? 0
    const photos = batch ?? [photo]
    const version = ++selectionVersion.current
    const sourceScope = { directoryId, deferred }
    const result = coordinator.submitCommit({
      photos,
      choice,
      sourceScope,
      sourcePath: path,
      directories: state?.directories ?? [],
      batch: !!batch,
      scrollBefore: before,
      onSettled: (outcome) => handleCommitSettled(outcome, version, done, true),
    })
    if (!result.accepted) {
      warn(result.blockedReason)
      return done(false)
    }
    if (result.lockedWarning) tell(result.lockedWarning)
    warn('')
    sort(undefined)
    selectedRef.current = undefined
    select(undefined)
  }

  function retryFailed(failedTaskId: number) {
    if (blocked) return
    const version = ++selectionVersion.current
    const result = coordinator.retryFailedTask(
      failedTaskId,
      state?.directories ?? [],
      (outcome) => handleCommitSettled(outcome, version, undefined, false),
    )
    if (!result.accepted) {
      if (result.lockedCount > 0) tell(result.blockedReason)
      else warn(result.blockedReason)
      return
    }
    warn('')
    // Actively retried entries leave the current selection cleanly without triggering "已不可用".
    if (result.submittedEntryIds.length > 0) {
      const submitted = new Set(result.submittedEntryIds)
      select((previous) => {
        if (!previous) return previous
        let removed = false
        const next = new Map<number, PicGrabPhoto>()
        for (const [id, photo] of previous) {
          if (submitted.has(id)) removed = true
          else next.set(id, photo)
        }
        if (!removed) return previous
        const updated = next.size ? next : undefined
        selectedRef.current = updated
        return updated
      })
    }
    tell(result.lockedWarning ?? `已重新提交失败条目（批次 #${result.batchNo}）`)
  }

  function undo(item: CompletedReceipt) {
    if (busy) return
    const scroll = item.scroll
    const view = feed.current
    const restoreCandidate =
      scroll &&
      view &&
      directoryId === scroll.directoryId &&
      deferred === scroll.deferred &&
      view.scrollTop === Math.min(scroll.before, view.scrollHeight - view.clientHeight)
        ? { before: scroll.before, expectedTop: view.scrollTop, scope: { directoryId, deferred } }
        : undefined
    const result = coordinator.submitUndo(item.id, (outcome) => {
      if (outcome.failed.length > 0) {
        warn(reason(outcome.failed[0].error))
        return
      }
      if (
        restoreCandidate &&
        feed.current &&
        sameScope(lib.scopeRef.current, restoreCandidate.scope) &&
        (tabRef.current === 'inbox' || !!visitRef.current) &&
        Math.abs(feed.current.scrollTop - restoreCandidate.expectedTop) <= 2
      ) {
        const targetTop = restoreCandidate.before
        requestAnimationFrame(() => feed.current?.scrollTo(0, targetTop))
      }
    })
    if (!result.accepted) {
      tell(result.blockedReason)
      return
    }
    selectionVersion.current++
    const undoneIds = new Set(
      item.entries.map((e) => (e.kind === 'copy' ? e.createdEntryId : e.photo.entryId)),
    )
    select((previous) => {
      if (!previous) return previous
      let removed = false
      const next = new Map<number, PicGrabPhoto>()
      for (const [id, photo] of previous) {
        if (undoneIds.has(id)) removed = true
        else next.set(id, photo)
      }
      if (!removed) return previous
      const updated = next.size ? next : undefined
      selectedRef.current = updated
      return updated
    })
  }

  const message = notice === 'found' ? '找到 ' + state.photos.length + ' 张' : notice
  const incoming = lib.incoming
  const displayedFailed = problem ? undefined : latestFailed
  const displayedFailedConflict = displayedFailed ? latestFailedConflict : undefined
  const failedBaseText = displayedFailed
    ? displayedFailed.batch
      ? `批次 #${displayedFailed.batchNo}：成功 ${displayedFailed.succeededCount} 张，失败 ${displayedFailed.failed.length} 张`
      : displayedFailed.failed[0]?.message ?? '操作失败'
    : ''
  const failedDisplayText =
    displayedFailed && displayedFailedConflict && displayedFailedConflict.lockedCount > 0
      ? displayedFailedConflict.runnableCount > 0
        ? `${failedBaseText}（${displayedFailedConflict.lockedCount} 张暂被占用，可先重试 ${displayedFailedConflict.runnableCount} 张）`
        : `${failedBaseText}（${displayedFailedConflict.lockReason ?? '正在处理中，完成后自动恢复'}）`
      : failedBaseText
  const problemText = problem || failedDisplayText
  const showDock = !modal && (inbox || tab === 'folders') && (activeTasks.length > 0 || records.length > 0)

  return (
    <>
      <main
        inert={modal}
        onFocusCapture={(event) => {
          opener.current = event.target
        }}
        className={
          records.length || activeTasks.length || incoming || message || !inbox || !state.photos.length
            ? 'neutral-tabs'
            : undefined
        }
      >
        {lib.error && (
          <button role="alert" onClick={() => run(refresh)}>
            {lib.error} · 重试刷新
          </button>
        )}
        <div className="panel" hidden={!inbox}>
          <header>
            {visit && directoryId === visit.target ? (
              <button disabled={busy} onClick={() => navigate('folders')}>
                ‹ 文件夹
              </button>
            ) : (
              (current || deferred) && (
                <button
                  disabled={busy}
                  aria-label="上一级"
                  data-up={current ? true : undefined}
                  onClick={() => go(current?.parentId ?? null)}
                >
                  ‹ 返回
                </button>
              )
            )}
            <h1 className="directory-path" title={path}>
              <DirectoryLabel path={path} />
            </h1>
            {selected ? (
              <button className="select-mode" disabled={blocked} onClick={clearSelection}>
                取消 · {selected.size} 张
              </button>
            ) : !!state.photos.length && (
              <button
                className="select-mode"
                disabled={blocked}
                onClick={() => {
                  selectionVersion.current++
                  const empty = new Map<number, PicGrabPhoto>()
                  selectedRef.current = empty
                  select(empty)
                }}
              >
                多选
              </button>
            )}
            {lib.processing ? (
              <small className="library-status" role="status">
                <span>正在处理</span>
                {tasks.pending.totalRemaining > 0 ? (
                  <>
                    <span className="sr-sep"> · </span>
                    <em>剩 {tasks.pending.totalRemaining} 张</em>
                  </>
                ) : (
                  '…'
                )}
              </small>
            ) : !selected && (
              <small className={state.watching ? 'library-status live' : 'library-status'}>
                {state.watching ? '监听中' : '未就绪'}
              </small>
            )}
            {!selected && (
              <button disabled={busy} aria-label="设置" onClick={() => configure(true)}>
                设置
              </button>
            )}
          </header>
          <div key={path} className="directory-strip" {...drag.handlers}>
            <button disabled={busy} onClick={() => create({ parent: current, siblings: folders })}>
              ＋ 新建
            </button>
            {!current && !deferred && (state.deferredCount > 0 || tasks.pending.toDeferred > 0) && (
              <button disabled={busy} onClick={() => go(null, true)}>
                暂不分拣{' '}
                <small>
                  {state.deferredCount}
                  {tasks.pending.toDeferred > 0 && (
                    <em className="folder-pending">+{tasks.pending.toDeferred}</em>
                  )}
                </small>
              </button>
            )}
            {folders.map((d) => {
              const pending = tasks.pending.byDirectory.get(d.id) ?? 0
              return (
                <button data-folder={d.id} key={d.id} disabled={busy} onClick={() => go(d.id)}>
                  <DirectoryLabel path={d.name} />
                  <small>
                    {d.photoCount}
                    {pending > 0 && <em className="folder-pending">+{pending}</em>}
                  </small>
                </button>
              )
            })}
          </div>
          <section
            className="scroll"
            ref={feed}
            onScroll={(e) => read(e.currentTarget.scrollTop > 8)}
          >
            <h2>
              {deferred ? '已暂缓' : current ? '本层图片' : '待分拣'}{' '}
              <span key={state.photos.length}>{state.photos.length} 张</span>
            </h2>
            <p className="tip">
              {selected ? (
                '轻点勾选，长按已选图片一起拖动'
              ) : (
                <>
                  长按拖入目录，上拖复制或移除，下拖
                  {current ? '退回上一级' : deferred ? '恢复到根目录' : '暂不分拣'}
                </>
              )}
            </p>
            {state.photos.length ? (
              <Gallery
                key={deferred ? 'deferred' : (directoryId ?? 0)}
                photos={state.photos}
                selected={selected}
                busyEntries={tasks.busyEntries}
                preview={
                  selected
                    ? ({ photo }) => {
                        if (blocked) return
                        const lock = coordinator.getEntryLock(photo.entryId)
                        if (lock) {
                          tell(lock.reason)
                          return
                        }
                        selectionVersion.current++
                        select((previous) => {
                          if (!previous) return previous
                          const next = new Map(previous)
                          if (!next.delete(photo.entryId)) next.set(photo.entryId, photo)
                          selectedRef.current = next
                          return next
                        })
                      }
                    : openPreview
                }
                hiddenId={press?.photo.entryId}
                press={!blocked ? startSort : undefined}
              />
            ) : (
              <div className="empty">
                <p>{deferred ? '没有暂缓的图片' : current ? '本层还没有图片' : '暂无待分拣图片'}</p>
                {visit && directoryId === visit.target ? (
                  <button className="primary" disabled={busy} onClick={() => navigate('folders')}>
                    返回文件夹
                  </button>
                ) : (
                  (current || deferred) && (
                    <button className="primary" disabled={busy} onClick={() => go(current?.parentId ?? null)}>
                      返回上一级
                    </button>
                  )
                )}
              </div>
            )}
          </section>
          {(incoming > 0 || message) && (
            <button
              className={message.startsWith('已移至') ? 'news folder-news' : 'news'}
              onClick={() => {
                read(false)
                tell('')
                feed.current?.scrollTo(0, 0)
              }}
            >
              {incoming ? '有 ' + incoming + ' 张新图' : message}
            </button>
          )}
        </div>
        <FolderBrowser
          ref={browser}
          directories={state.directories}
          active={tab === 'folders' && !visit}
          busy={busy}
          processing={lib.processing}
          pendingTotal={tasks.pending.totalRemaining}
          pendingByDirectory={tasks.pending.byDirectory}
          open={openFolder}
        />
        <div className="panel" hidden={tab !== 'transfer'}>
          <Transfer
            active={tab === 'transfer'}
            draft={computerDraft}
            setDraft={setComputerDraft}
            saving={savingComputer}
            setSaving={setSavingComputer}
            onImportDirectories={async (paths) => {
              let added = 0
              let err: string | undefined
              await run(
                async () => {
                  const res = await store.importDirectories({ paths })
                  added = res.addedCount
                  await refresh()
                },
                (msg) => {
                  err = typeof msg === 'string' ? msg : '导入失败'
                },
              )
              if (err) throw new Error(err)
              return added
            }}
          />
        </div>
        {problemText && (
          <div className="problem-bar">
            <button
              role="alert"
              onClick={() => {
                if (problem) {
                  warn('')
                } else if (displayedFailed) {
                  coordinator.dismissFailedTask(displayedFailed.id)
                }
                if (press === undefined && inbox) void lib.reconcileCurrentScope()
              }}
            >
              {problemText} · <span className="nowrap">重新选择 ×</span>
            </button>
            {displayedFailed && (
              <button
                type="button"
                className="retry-failed"
                disabled={
                  blocked || (displayedFailedConflict != null && displayedFailedConflict.runnableCount === 0)
                }
                title={
                  displayedFailedConflict && displayedFailedConflict.runnableCount === 0
                    ? displayedFailedConflict.lockReason
                    : undefined
                }
                onClick={() => retryFailed(displayedFailed.id)}
              >
                重试失败 (
                {displayedFailedConflict && displayedFailedConflict.runnableCount > 0
                  ? displayedFailedConflict.runnableCount
                  : displayedFailed.failed.length}
                )
              </button>
            )}
          </div>
        )}
        {tasks.recoveries.length > 0 && (
          <div className="recovery-bar" aria-live="polite">
            <span>{tasks.recoveries.map((r) => r.summary).join('；')}</span>
            <button type="button" onClick={() => coordinator.dismissRecoveries()}>
              知道了
            </button>
          </div>
        )}
        {showDock && (
          <div className="activity-dock">
            {activeTasks.length > 0 && (
              <section className="task-activity" aria-label="处理中任务">
                {activeTasks.map((t) => {
                  const remaining = pendingEntriesOf(t)
                  const doneCount = t.entries.length - remaining.length
                  const guardNote =
                    guardedTaskId === t.id ? coordinator.explainActiveTaskUndoProtection(t.id) : undefined
                  return (
                    <div key={t.id} className="task-row" data-batch={t.batchNo}>
                      <div className="task-row-main">
                        <div className="task-thumbs" aria-hidden="true">
                          {remaining.slice(0, 3).map((e) => (
                            <img key={e.photo.entryId} src={src(e.photo)} alt="" />
                          ))}
                        </div>
                        <div className="task-info">
                          <div className="task-headline">
                            <span className="task-batch">批次 #{t.batchNo} ·&nbsp;</span>
                            <strong className="task-title" title={t.title}>
                              {t.title}
                            </strong>
                            <span className="task-progress">
                              （{doneCount}/{t.entries.length}）
                            </span>
                          </div>
                          <small>处理中：{formatEntryPreview(remaining, 3)}</small>
                        </div>
                        {t.kind !== 'undo' && (
                          <button
                            type="button"
                            className="task-guard"
                            aria-expanded={guardedTaskId === t.id}
                            aria-label={`批次 #${t.batchNo} 处理中，暂不可撤销`}
                            onClick={() => setGuardedTaskId((prev) => (prev === t.id ? null : t.id))}
                          >
                            写入中
                          </button>
                        )}
                      </div>
                      {guardNote && (
                        <p className="task-guard-note" aria-live="polite">
                          {guardNote}
                        </p>
                      )}
                    </div>
                  )
                })}
              </section>
            )}
            {records.length > 0 && (
              <aside aria-label="可撤销记录">
                {(all ? records : records.slice(0, 1)).map((r, i) => {
                  const conflict = coordinator.getReceiptConflict(r)
                  return (
                    <div key={r.id} data-batch={r.batchNo}>
                      {r.entries[0].photo.storedUri ? (
                        <FolderIcon />
                      ) : (
                        <img src={src(r.entries[0].photo)} alt="" />
                      )}
                      <p className="receipt-body">
                        <ReceiptMessage message={r.message} />
                        <small className="receipt-meta">
                          {r.summaryLabel} · {formatEntryPreview(r.entries, 2)}
                        </small>
                      </p>
                      {!i && records.length > 1 && (
                        <button onClick={() => expand(!all)}>{all ? '收起' : `${records.length} 笔`}</button>
                      )}
                      <button
                        disabled={busy || !!conflict}
                        title={conflict}
                        aria-label={`撤销批次 #${r.batchNo}：${r.message}`}
                        onClick={() => undo(r)}
                      >
                        撤销
                      </button>
                    </div>
                  )
                })}
              </aside>
            )}
          </div>
        )}
        <nav aria-label="主导航">
          <button disabled={busy} aria-pressed={tab === 'inbox'} onClick={() => navigate('inbox')}>
            <svg
              aria-hidden="true"
              width="22"
              height="22"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
            >
              <rect x="3" y="3" width="7" height="7" rx="2" />
              <rect x="14" y="3" width="7" height="7" rx="2" />
              <rect x="3" y="14" width="7" height="7" rx="2" />
              <rect x="14" y="14" width="7" height="7" rx="2" />
            </svg>
            分拣
          </button>
          <button disabled={busy} aria-pressed={tab === 'folders'} onClick={() => navigate('folders')}>
            <FolderIcon />
            文件夹
          </button>
          <button disabled={busy} aria-pressed={tab === 'transfer'} onClick={() => navigate('transfer')}>
            <svg
              aria-hidden="true"
              width="22"
              height="22"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M7 20V4L2.5 8.5M7 4l4.5 4.5M17 4v16l-4.5-4.5M17 20l4.5-4.5" />
            </svg>
            传输
          </button>
        </nav>
      </main>
      <AnimatePresence>
        {settings && (
          <motion.div
            key="settings"
            className="page"
            initial={{ opacity: 0, x: reduced ? 0 : 12 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: reduced ? 0 : 12 }}
            transition={transition(reduced)}
          >
            <TimeForm
              lib={lib}
              close={() => {
                if (!busy) configure(false)
              }}
            />
          </motion.div>
        )}
        {source && (
          <Preview
            key="preview"
            source={source}
            close={() => preview(undefined)}
            sort={
              !inbox
                ? undefined
                : (p) => {
                    const lock = coordinator.getEntryLock(p.photo.entryId)
                    preview(undefined)
                    if (lock) {
                      tell(lock.reason)
                      return
                    }
                    if (!blocked) startSort(p)
                  }
            }
          />
        )}
      </AnimatePresence>
      {press && (
        <Sorter
          press={press}
          path={path}
          bottom={current ? '不属于' : deferred ? '恢复分拣' : '暂不分拣'}
          folders={folders}
          directories={state?.directories ?? []}
          covered={!!creation}
          create={() => create({ parent: current, siblings: folders })}
          close={() => sort(undefined)}
          commit={commit}
        />
      )}
      {collision && (
        <FolderConflict
          conflict={collision.conflict}
          close={() => ask(undefined)}
          choose={(action) => moveFolder({ ...collision.move, action, token: collision.conflict.token })}
        />
      )}
      {creation && <Create lib={lib} config={creation} close={() => create(undefined)} />}
    </>
  )
}
