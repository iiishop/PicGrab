import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { transition } from './transition'
import { Create, TimeForm, type Creation } from './Forms'
import { Folders, type Path } from './Folders'
import { Gallery, Preview, src, type Source, type Press } from './Gallery'
import { picGrabStore as store, type Subfolder, type Theme, type PicGrabPhoto } from './native/picgrabPlugin'
import type { ComputerDraft } from './native/computer'
import { Transfer } from './Transfer'
import { Sorter } from './Sorter'
import { useLibrary, reason } from './useLibrary'

type Receipt = { id: number; photo: PicGrabPhoto; theme: Theme; folder?: Subfolder; end: number }
let sequence = 0

export default function App() {
  const [tab, switchTab] = useState<'inbox' | 'folders' | 'transfer'>('inbox')
  const inbox = tab === 'inbox'
  const [computerDraft, setComputerDraft] = useState<ComputerDraft>()
  const [savingComputer, setSavingComputer] = useState(false)
  const [path, go] = useState<Path>()
  const [source, preview] = useState<Source>()
  const [press, sort] = useState<Press>()
  const [creation, create] = useState<Creation>()
  const [settings, configure] = useState(false)
  const [sheet, pick] = useState(false)
  const [records, record] = useState<Receipt[]>([])
  const [all, expand] = useState(false)
  const [notice, tell] = useState<'found' | '原图已不可用' | ''>('')
  const [problem, warn] = useState('')
  const reduced = useReducedMotion()
  const feed = useRef<HTMLElement>(null)
  const [reading, read] = useState(false)
  const lib = useLibrary(!!source || !!press || !!creation, reading || !inbox)
  const { state, ready, stopped, busy, run, refresh } = lib
  const theme = state?.themes.find((t) => t.id === state.activeThemeId)
  const modal = !!(source || press || creation || settings || sheet)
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
      record([])
      create(undefined)
      configure(false)
      pick(false)
    }
  }, [stopped])
  useLayoutEffect(() => {
    const target = press ?? (inbox ? source : undefined)
    if (!target || !state || stopped || state.photos.some(p => p.mediaId === target.photo.mediaId)) return
    preview(undefined)
    sort(undefined)
    tell('原图已不可用')
  }, [state, stopped, inbox, source, press])
  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => tell(''), 2200)
    return () => clearTimeout(timer)
  }, [notice])
  useEffect(() => {
    if (!records.length) {
      expand(false)
      return
    }
    const timer = setTimeout(
      () => record((r) => r.filter((t) => t.end > Date.now())),
      Math.max(0, records.at(-1)!.end - Date.now()),
    )
    return () => clearTimeout(timer)
  }, [records])
  useEffect(() => {
    function back(e: Event) {
      if ((e instanceof KeyboardEvent && e.key !== 'Escape') || (press && !creation)) return
      if (busy || (tab === 'transfer' && savingComputer)) e.preventDefault()
      else if (creation) create(undefined)
      else if (source) preview(undefined)
      else if (settings) configure(false)
      else if (sheet) pick(false)
      else if (all) expand(false)
      else if (tab === 'transfer' && computerDraft !== undefined) setComputerDraft(undefined)
      else if (tab === 'folders' && path) go(path.parent)
      else if (!inbox) switchTab('inbox')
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
  function commit(folder: Subfolder | undefined, done: (ok: boolean) => void) {
    if (!press || !theme || blocked) {
      done(false)
      return
    }
    const { photo } = press,
      mediaId = photo.mediaId,
      themeId = theme.id
    warn('')
    void run(async () => {
      try {
        if (folder) await store.archivePhoto({ mediaId, subfolderId: folder.id })
        else await store.excludePhoto({ mediaId, themeId })
      } catch (e) {
        done(false)
        await refresh()
        warn(reason(e))
        return
      }
      lib.remove(photo)
      done(true)
      const item = { photo, folder, theme, id: ++sequence, end: Date.now() + (reduced ? 3100 : 3500) }
      record((list) => [item, ...list])
      await refresh()
    })
  }
  function undo(item: Receipt) {
    if (Date.now() >= item.end || busy) return
    void run(async () => {
      const mediaId = item.photo.mediaId
      try {
        if (item.folder) await store.undoArchivePhoto({ mediaId })
        else await store.undoExcludePhoto({ mediaId, themeId: item.theme.id })
        record((list) => list.filter((r) => r.id !== item.id))
      } catch (e) {
        warn(reason(e))
      }
      await refresh()
    })
  }
  const slide = (offset: number) => ({ opacity: 0, ...(reduced ? {} : { y: offset }) })
  const message = notice === 'found' ? '找到 ' + state.photos.length + ' 张' : notice
  const incoming = lib.incoming
  return (
    <>
      <main
        inert={modal}
        onFocusCapture={(event) => {
          opener.current = event.target
        }}
        className={
          records.length || incoming || message || !inbox || !state.photos.length ? 'neutral-tabs' : undefined
        }
      >
        {lib.error && (
          <button role="alert" onClick={() => run(refresh)}>
            {lib.error} · 重试刷新
          </button>
        )}
        {problem && (
          <button
            role="alert"
            onClick={() => {
              warn('')
              if (press === undefined && inbox) void run(refresh)
            }}
          >
            {problem} · 重新选择 ×
          </button>
        )}
        <div className="panel" hidden={!inbox}>
          <header>
            <button
              aria-haspopup="dialog"
              aria-expanded={sheet}
              className="selector"
              onClick={() => pick(true)}
            >
              <span>{theme?.relativePath ?? (state.themes.length ? '选择主题' : '新建主题')}</span>
              <i style={{ transform: sheet ? 'rotate(180deg)' : 'none' }} aria-hidden="true">
                <svg width="12" height="8" viewBox="0 0 12 8">
                  <path
                    d="M1 1.5 6 6.5 11 1.5"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                  />
                </svg>
              </i>
            </button>
            <small className={state.watching ? 'live' : ''}>{state.watching ? '监听中' : '未就绪'}</small>
            <button aria-label="设置" onClick={() => configure(true)}>
              设置
            </button>
          </header>
          <motion.section
            className="scroll"
            layoutScroll
            ref={feed}
            onScroll={(e) => read(e.currentTarget.scrollTop > 8)}
          >
            <h2>
              待分拣 <span key={state.photos.length}>{state.photos.length} 张</span>
            </h2>
            <p className="tip">
              {theme ? '长按归档，向下拖仅在当前主题隐藏。' : '先选一个主题，再长按图片分拣'}
            </p>
            {state.photos.length ? (
              <Gallery
                key={theme?.id ?? 0}
                photos={state.photos}
                preview={preview}
                hiddenId={press?.photo.mediaId}
                press={theme && !blocked ? sort : undefined}
              />
            ) : (
              <div className="empty">
                <strong className="brand">PicGrab</strong>
                <p>{theme ? '这个主题暂时没有待分拣图片' : '还没有待分拣图片'}</p>
                <button className="primary" onClick={() => pick(true)}>
                  {theme ? '切换主题' : state.themes.length ? '选择主题' : '新建主题'}
                </button>
              </div>
            )}
          </motion.section>
          {(incoming > 0 || message) && (
            <button
              className="news"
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
        <div className="panel" hidden={tab !== 'folders'}>
          <Folders
            lib={lib}
            path={path}
            go={go}
            create={create}
            preview={preview}
            inbox={() => switchTab('inbox')}
          />
        </div>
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
        <nav aria-label="主导航">
          <button aria-pressed={inbox} onClick={() => switchTab('inbox')}>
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
          <button aria-pressed={tab === 'folders'} onClick={() => switchTab('folders')}>
            <svg
              aria-hidden="true"
              width="22"
              height="22"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
            >
              <path
                className="folder-body"
                d="M2 7Q2 4 5 4H9L12 7H19Q22 7 22 10V17Q22 20 19 20H5Q2 20 2 17Z"
              />
              <path d="M2 10H22" />
            </svg>
            文件夹
          </button>
          <button aria-pressed={tab === 'transfer'} onClick={() => switchTab('transfer')}>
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
        {!modal && records.length > 0 && (
          <aside>
            {(all ? records : records.slice(0, 1)).map((r, i) => (
              <div key={r.id}>
                <img src={src(r.photo)} alt="" />
                <span>
                  {r.folder
                    ? '已归档到' + r.theme.relativePath + ' / ' + r.folder.name
                    : '已从' + r.theme.relativePath + '隐藏'}
                </span>
                {!i && records.length > 1 && (
                  <button onClick={() => expand(!all)}>{records.length} 笔</button>
                )}
                <button disabled={busy} onClick={() => undo(r)}>
                  撤销
                </button>
              </div>
            ))}
          </aside>
        )}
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
        {sheet && (
          <motion.div
            key="themes"
            className="veil"
            role="dialog"
            aria-modal="true"
            aria-label="选择主题"
            inert={!!creation}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={transition(reduced)}
            onClick={(e) => {
              if (!busy && e.target === e.currentTarget) pick(false)
            }}
          >
            <motion.div
              className="sheet"
              initial={slide(16)}
              animate={{ y: 0, opacity: 1 }}
              exit={slide(16)}
              transition={transition(reduced)}
            >
              <header>
                <h1>选择主题</h1>
                <button autoFocus onClick={() => !busy && pick(false)}>
                  取消
                </button>
              </header>
              <section>
                {(problem || lib.selectionError) && <p role="alert">{problem || lib.selectionError}</p>}
                {state.themes.map((t) => (
                  <button
                    className="row"
                    key={t.id}
                    disabled={busy}
                    onClick={() =>
                      run(async () => {
                        if (t.id !== theme?.id) await lib.choose(t)
                        pick(false)
                        warn('')
                        feed.current?.scrollTo(0, 0)
                      }, warn)
                    }
                  >
                    {t.relativePath}
                    {theme?.id === t.id && ' ✓'}
                  </button>
                ))}
              </section>
              <button
                className="add primary"
                disabled={busy}
                onClick={() => create({ siblings: state.themes.filter((t) => t.parentId === null), select: true })}
              >
                ＋ 新建主题
              </button>
            </motion.div>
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
                    preview(undefined)
                    if (theme && !blocked) sort(p)
                    else pick(true)
                  }
            }
          />
        )}
      </AnimatePresence>
      {press && theme && (
        <Sorter
          press={press}
          theme={theme}
          folders={lib.folders}
          covered={!!creation}
          create={() => create({ parent: theme, siblings: lib.folders })}
          close={() => sort(undefined)}
          commit={commit}
        />
      )}
      {creation && (
        <Create
          lib={lib}
          config={creation}
          close={(created) => {
            if (creation.select && created) {
              pick(false)
              feed.current?.scrollTo(0, 0)
            }
            create(undefined)
          }}
        />
      )}
    </>
  )
}
