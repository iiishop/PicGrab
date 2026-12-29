import { transition } from './transition'
import { motion, useReducedMotion } from 'motion/react'
import { useEffect, useState } from 'react'
import { stamp, type Creation, type Library } from './Forms'
import { Gallery, center, type Source } from './Gallery'
import { picGrabStore as store, type Theme, type PicGrabPhoto } from './native/picgrabPlugin'
import { FolderIcon } from './Sorter'
import { reason } from './useLibrary'
import type { Point } from './targets'

export type Path = { theme: Theme; parent?: Path; origin?: Point }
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
  const theme = path?.theme
  const folder = theme?.subfolderId
  const parent = path?.parent?.theme
  const [gallery, load] = useState<{ id: number; photos: PicGrabPhoto[] }>()
  const [error, fail] = useState(''),
    [attempt, retry] = useState(0)
  const state = lib.state!
  const children = state.themes.filter((t) => t.parentId === (theme?.id ?? null))
  useEffect(() => {
    let live = true
    fail('')
    if (folder)
      store
        .listSubfolderPhotos({ subfolderId: folder })
        .then(({ photos }) => {
          if (live) load({ id: folder, photos })
        })
        .catch((e) => live && fail(reason(e)))
    return () => {
      live = false
    }
  }, [folder, lib.revision, attempt])
  const current = state.activeThemeId === theme?.id
  const shared = (item: Theme) => (reduced ? undefined : 'theme-' + item.id)
  return (
    <>
      <header>
        {path && <button aria-label="返回" onClick={() => go(path.parent)}>返回</button>}
        {theme ? (
          <motion.h1 layoutId={shared(theme)} transition={transition(reduced)}>
            {theme.name}
          </motion.h1>
        ) : <h1>PicGrab</h1>}
      </header>
      {error && (
        <button role="alert" onClick={() => retry((n) => n + 1)}>
          {error} · 重试
        </button>
      )}
      <motion.section layoutScroll key={theme?.id ?? 0} className="scroll">
        {!theme && <h2>文件夹</h2>}
        <p className="tip directory-path">{theme?.relativePath ?? '根目录'}</p>
        {theme && (
          <button
            className="add"
            disabled={lib.busy}
            onClick={() => lib.run(async () => {
              if (!current) await lib.choose(theme)
              inbox()
            })}
          >
            {current ? '✓ 当前主题 · 去分拣' : '设为当前主题并分拣'}
          </button>
        )}
        <button className="add primary" onClick={() => create({ parent: theme, siblings: children })}>
          {theme ? '＋ 新建文件夹' : '＋ 新建主题'}
        </button>
        <div className={theme ? undefined : 'folders'}>
          {children.map((t) => (
            <button
              className={theme ? 'row' : 'folder'}
              key={t.id}
              onClick={(e) => go({ theme: t, parent: path, origin: center(e.currentTarget) })}
            >
              <FolderIcon />
              <motion.span layoutId={shared(t)} transition={transition(reduced)}>
                {t.name}
                {state.activeThemeId === t.id ? <small>✓ 当前主题</small> : theme && <small>{stamp(t.createdAtMs)}</small>}
              </motion.span>
            </button>
          ))}
        </div>
        {folder && gallery?.id === folder && (
          gallery.photos.length ? (
            <Gallery photos={gallery.photos} preview={preview} origin={path?.origin} />
          ) : !children.length && (
            <div className="empty">
              还没有归档图片
              {parent && (
                <button className="primary" disabled={lib.busy} onClick={() => lib.run(async () => {
                  await lib.choose(parent)
                  inbox()
                })}>去「{parent.name}」分拣</button>
              )}
            </div>
          )
        )}
      </motion.section>
    </>
  )
}
