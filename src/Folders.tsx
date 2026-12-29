import { transition } from './transition'
import { motion, useReducedMotion } from 'motion/react'
import { useEffect, useState } from 'react'
import { root, stamp, type Creation, type Library } from './Forms'
import { Gallery, center, type Source } from './Gallery'
import { picGrabStore as store, type Theme, type PicGrabPhoto, type Subfolder } from './native/picgrabPlugin'
import { FolderIcon } from './Sorter'
import { reason } from './useLibrary'
import type { Point } from './targets'

export type Path = { theme: Theme; folder?: Subfolder; origin?: Point }
export function Folders({
  lib,
  path,
  go,
  create,
  preview,
  inbox,
}: {
  lib: Library
  path?: Path
  go: (p?: Path) => void
  create: (c: Creation) => void
  preview: (s: Source) => void
  inbox: () => void
}) {
  const reduced = useReducedMotion()
  const { theme, folder, origin } = path ?? {}
  const [rows, set] = useState<{ id: number; items: Subfolder[] }>()
  const [gallery, load] = useState<{ id: number; photos: PicGrabPhoto[] }>()
  const [error, fail] = useState(''),
    [attempt, retry] = useState(0)
  const state = lib.state!
  useEffect(() => {
    let live = true
    fail('')
    if (theme)
      store
        .listSubfolders({ themeId: theme.id })
        .then(({ subfolders }) => {
          if (live) set({ id: theme.id, items: subfolders })
        })
        .catch((e) => live && fail(reason(e)))
    if (folder)
      store
        .listSubfolderPhotos({ subfolderId: folder.id })
        .then(({ photos }) => {
          if (live) load({ id: folder.id, photos })
        })
        .catch((e) => live && fail(reason(e)))
    return () => {
      live = false
    }
  }, [theme, folder, lib.revision, attempt])
  const current = state.activeThemeId === theme?.id
  const shared = (item: Theme) => (reduced ? undefined : 'theme-' + item.id)
  return (
    <>
      <header>
        {path && (
          <button aria-label="返回" onClick={() => go(folder ? { theme: path.theme } : undefined)}>
            返回
          </button>
        )}
        {theme && !folder ? (
          <motion.h1 layoutId={shared(theme)} transition={transition(reduced)}>
            {theme.name}
          </motion.h1>
        ) : (
          <h1>{folder ? theme!.name + ' / ' + folder.name : 'PicGrab'}</h1>
        )}
      </header>
      {error && (
        <button role="alert" onClick={() => retry((n) => n + 1)}>
          {error} · 重试
        </button>
      )}
      <motion.section layoutScroll className="scroll" hidden={!!theme}>
        <h2>文件夹</h2>
        <p className="tip">{root}</p>
        <button className="add primary" onClick={() => create({ siblings: state.themes })}>
          ＋ 新建主题
        </button>
        <div className="folders">
          {state.themes.map((t) => (
            <button className="folder" key={t.id} onClick={() => go({ theme: t })}>
              <FolderIcon />{' '}
              <motion.span layoutId={!theme ? shared(t) : undefined} transition={transition(reduced)}>
                {t.name}
              </motion.span>
              {state.activeThemeId === t.id && <small>✓ 当前主题</small>}
            </button>
          ))}
        </div>
      </motion.section>
      {theme && (
        <section className="scroll rise" hidden={!!folder}>
          <button
            className="add"
            disabled={current || lib.busy}
            onClick={() => lib.run(() => lib.choose(theme))}
          >
            {current ? '✓ 当前主题' : '设为当前主题'}
          </button>
          {rows?.id === theme.id && (
            <>
              <button className="add primary" onClick={() => create({ parent: theme, siblings: rows.items })}>
                ＋ 新建文件夹
              </button>
              {rows.items.map((f) => (
                <button
                  key={f.id}
                  className="row"
                  onClick={(e) => go({ theme, folder: f, origin: center(e.currentTarget) })}
                >
                  <FolderIcon />
                  <span>
                    {f.name}
                    <small>{stamp(f.createdAtMs)}</small>
                  </span>
                </button>
              ))}
            </>
          )}
        </section>
      )}
      {folder && (
        <motion.section layoutScroll className="scroll">
          {gallery?.id === folder.id &&
            (gallery.photos.length ? (
              <Gallery photos={gallery.photos} preview={preview} origin={origin} />
            ) : (
              <div className="empty">
                还没有归档图片
                <p>
                  <button
                    className="primary"
                    onClick={() =>
                      lib.run(async () => {
                        if (!current) await lib.choose(theme!)
                        inbox()
                      })
                    }
                  >
                    去「{theme!.name}」分拣
                  </button>
                </p>
              </div>
            ))}
        </motion.section>
      )}
    </>
  )
}
