import { easing as ease } from './transition'
import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal, flushSync } from 'react-dom'
import { useReducedMotion } from 'motion/react'
import { center, src, type Press } from './Gallery'
import { PhotoStack, animateCards } from './PhotoStack'
import { dock } from './dock'
import {
  dockWidth,
  arc,
  distance,
  dropTransform,
  rank,
  ring,
  topTracker,
  topZones,
  tracker,
  type Point,
  type Target,
  type TopAction,
  type TopZone,
} from './targets'
import type { Directory } from './native/picgrabPlugin'

export type SortChoice = { folder?: Directory; action?: TopAction }
type Props = {
  press: Press
  path: string
  bottom: string
  folders: Directory[]
  directories: Directory[]
  close: () => void
  create: () => void
  commit: (choice: SortChoice, done: (success: boolean) => void) => void
  covered: boolean
}
const shift = (a: Point, b: Point) => `translate(${b.x - a.x}px,${b.y - a.y}px)`
const asRow = (folder: Directory): Target => ({ folder, x: innerWidth - dockWidth / 2, y: 0, angle: 0 })
const pos = (p: Point) => ({ left: p.x, top: p.y })
export function FolderIcon() {
  return (
    <svg
      width="20"
      height="18"
      viewBox="0 0 24 22"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M2 6Q2 3 5 3H9L12 6H19Q22 6 22 9V16Q22 19 19 19H5Q2 19 2 16Z" />
      <path d="M2 9H22" />
    </svg>
  )
}
function CopyIcon() {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <rect x="9" y="9" width="11" height="11" rx="2.5" />
      <path d="M6 15H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v1" />
    </svg>
  )
}
function TrashIcon() {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M3 6h18" />
      <path d="M8 6V4a1.5 1.5 0 0 1 1.5-1.5h5A1.5 1.5 0 0 1 16 4v2" />
      <path d="M6 6l1 13.5A2 2 0 0 0 9 21.5h6a2 2 0 0 0 2-2L18 6" />
      <path d="M10 11v6M14 11v6" />
    </svg>
  )
}

// The portal may close immediately. These decorative layers own their lifetimes.
function light(
  kind: 'gather' | 'trail' | 'arrival',
  p: Point,
  frames: Keyframe[],
  duration: number,
  delay = 0,
) {
  const layer = document.createElement('div')
  layer.className = 'sort-light ' + kind
  layer.setAttribute('aria-hidden', 'true')
  layer.style.left = p.x + 'px'
  layer.style.top = p.y + 'px'
  document.body.append(layer)
  const animation = layer.animate(frames, { duration, delay, easing: ease, fill: 'both' })
  animation.onfinish = animation.oncancel = () => layer.remove()
}

function gather(glow: HTMLElement) {
  const { left, width, top } = glow.getBoundingClientRect()
  light(
    'gather',
    { x: left + width / 2, y: top + 55 },
    [
      { transform: 'scale(1, 1)', opacity: 0.6 },
      { transform: 'scale(.28, 2.5)', opacity: 1, offset: 0.68 },
      { transform: 'scale(.07, 3)', opacity: 0 },
    ],
    220,
  )
}

function depart(image: HTMLElement, goal: HTMLElement, archive: boolean, reduced: boolean) {
  const s = center(image),
    d = center(goal)
  function copy(node: HTMLElement, p: Point) {
    const clone = node.cloneNode(true) as HTMLElement
    clone.setAttribute('aria-hidden', 'true')
    clone.inert = true
    clone.classList.add('departing')
    Object.assign(clone.style, {
      position: 'fixed',
      left: p.x + 'px',
      top: p.y + 'px',
      margin: '-32px',
      width: '64px',
      height: '64px',
      pointerEvents: 'none',
      animation: 'none',
      transform: 'none',
      translate: 'none',
      zIndex: 50,
    })
    document.body.append(clone)
    return clone
  }
  const drop = copy(goal, d),
    pic = copy(image, s)
  const row = goal.classList.contains('dock-item')
  const zone = goal.classList.contains('top-zone')
  if (row) {
    const rect = goal.getBoundingClientRect()
    Object.assign(drop.style, {
      left: 'auto',
      right: '0',
      margin: '0',
      top: d.y - 22 + 'px',
      opacity: '1',
      width: dockWidth + 'px',
      height: '44px',
      scale: String(rect.width / dockWidth),
    })
  } else if (zone) {
    const rect = goal.getBoundingClientRect()
    Object.assign(drop.style, {
      left: rect.left + 'px',
      top: rect.top + 'px',
      margin: '0',
      width: rect.width + 'px',
      height: rect.height + 'px',
      opacity: '1',
    })
  }
  const duration = reduced ? 100 : 500
  if (!reduced) {
    const path = archive
      ? arc(s, d, { x: innerWidth / 2, y: innerHeight / 2 })
      : [{ transform: 'none' }, { transform: 'translateY(28px) scale(.72)' }]
    pic.animate(path, { duration, easing: ease, fill: 'forwards' })
    if (archive) {
      // Reuse the exact flight curve, with progressively dimmer delayed samples.
      for (let i = 0; i < 4; i++) {
        const frames = path.map((frame, index) => ({
          ...frame,
          opacity: Math.sin((Math.PI * index) / (path.length - 1)) * (1 - i * 0.2),
        }))
        light('trail', s, frames, duration, 24 + i * 28)
      }
      light(
        'arrival',
        d,
        [
          { transform: 'scale(.7)', opacity: 0 },
          { transform: 'scale(1)', opacity: 1, offset: 0.28 },
          { transform: 'scale(1.85)', opacity: 0 },
        ],
        260,
        440,
      )
      drop.animate(
        [
          { transform: 'scale(1.06)' },
          { transform: 'scale(1.06,.92)', offset: 60 / 210 },
          { transform: 'scale(.99,1.02)', offset: 0.7 },
          { transform: 'scale(1)' },
        ],
        { delay: 440, duration: 210 },
      )
    }
  }
  const delay = archive && !reduced ? 400 : 0
  pic.animate([{ opacity: 1 }, { opacity: 0 }], {
    delay,
    duration: duration - delay,
    fill: 'forwards',
  }).onfinish = () => pic.remove()
  drop.animate([{ opacity: 1 }, { opacity: 0 }], {
    delay: delay ? 600 : 0,
    duration: delay ? 50 : duration,
    fill: 'forwards',
  }).onfinish = () => drop.remove()
}

export function Sorter({ press, path, bottom, folders, directories, close, create, commit, covered }: Props) {
  const label = (t: Target) =>
    t.action === 'copy'
      ? '复制到根目录'
      : t.action === 'delete'
        ? '从应用删除'
        : (t.folder?.name ?? (t.more ? '…' : bottom))
  const reduced = !!useReducedMotion()
  const { photo, node, start, id, stack, batch } = press
  const removal = batch ? `仅从应用移除 ${batch.length} 张，保留相册原图` : '只移除这一份，保留相册原图'
  const pile = useRef<HTMLDivElement>(null)
  const fromLongPress = id >= 0
  const [layout, setLayout] = useState<ReturnType<typeof ring>>()
  const [zones, setZones] = useState<TopZone[]>([])
  const [dockEngaged, setDockEngaged] = useState(false)
  const [mode, show] = useState<'drag' | 'tap' | 'list' | 'more'>(id < 0 ? 'list' : 'drag')
  const [hover, highlight] = useState<Target>()
  const [writing, write] = useState(false),
    [slow, wait] = useState(false)
  const viewport = useRef({ w: innerWidth, h: innerHeight })
  const locked = useRef(false),
    active = useRef(id >= 0)
  const root = useRef<HTMLDivElement>(null),
    pic = useRef<HTMLImageElement>(null)
  const list = mode === 'more' || mode === 'list'
  const [snapshot, freeze] = useState(folders)
  const [dockRows, setDockRows] = useState<Target[]>([])
  const rows: Target[] = list ? snapshot.map(asRow) : dockRows
  useLayoutEffect(() => {
    if (!active.current && !covered && !locked.current) freeze(folders)
  }, [folders, covered])
  useLayoutEffect(() => {
    const bounds = root.current!.getBoundingClientRect()
    const box = { left: 0, top: 0, right: bounds.width, bottom: bounds.height }
    setLayout(ring({ x: start.x - bounds.left, y: start.y - bounds.top }, box, snapshot))
    setZones(topZones(box))
  }, [snapshot])
  function cancel(immediate = false) {
    if (locked.current) return
    locked.current = true
    active.current = false
    const img = pile.current ?? pic.current
    if (!img || (immediate && (!stack || document.hidden))) {
      close()
      return
    }
    const r = node.getBoundingClientRect()
    const to =
      shift(layout ?? center(img), center(node)) +
      ' scale(' +
      Math.min(Math.max(r.width, r.height), innerHeight - 120) / 56 +
      ')'
    root.current!.animate([{ opacity: 1 }, { opacity: 0 }], {
      duration: reduced ? 100 : 150,
      easing: ease,
    }).onfinish = close
    if (!reduced) {
      if (stack) return animateCards(img, stack, true)
      img.animate([{ translate: getComputedStyle(img).translate }, { translate: 'none' }], {
        duration: 150,
        easing: ease,
      })
      img.animate([{ transform: getComputedStyle(img).transform }, { transform: to }], {
        duration: 150,
        easing: ease,
      })
    }
  }
  function choose(t: Target, goal: HTMLElement) {
    if (locked.current || covered) return
    if (t.more) {
      show('more')
      highlight(undefined)
      return
    }
    locked.current = true
    highlight(t)
    const glow = root.current?.querySelector<HTMLElement>('.selection-light .glow')
    if (goal.classList.contains('dock-item') && !reduced) {
      goal.animate([{ scale: '1' }, { scale: '1.055' }, { scale: '1' }], { duration: 175 })
    }
    write(true)
    const timer = window.setTimeout(() => wait(true), 200)
    commit({ folder: t.folder, action: t.action }, (success) => {
      clearTimeout(timer)
      if (success) {
        const image = pile.current ?? pic.current
        if (image && goal.isConnected && !document.hidden) {
          const fly = !!t.folder || t.action === 'copy'
          if (mode === 'drag' && fly && !reduced && glow) {
            gather(glow)
            const rect = glow.getBoundingClientRect()
            const from = { x: rect.x + rect.width / 2, y: rect.y + 55 }
            const path = arc(from, center(goal), center(image))
            light(
              'trail',
              from,
              path.map((step, i) => ({
                ...step,
                opacity: Math.sin((Math.PI * i) / (path.length - 1)),
              })),
              450,
              100,
            )
          }
          depart(image, goal, fly, reduced)
        }
        close()
      } else {
        locked.current = false
        cancel()
      }
    })
  }
  useLayoutEffect(() => {
    if (!layout || !pic.current || reduced || list || !active.current) return
    const rect = node.getBoundingClientRect()
    const visible = {
      x: rect.left + rect.width / 2,
      y: (Math.max(rect.top, 48) + Math.min(innerHeight - 64, rect.bottom)) / 2,
    }
    const from = shift(layout, visible)
    const size = Math.min(Math.max(rect.width, rect.height), innerHeight - 120) / 56
    pic.current.animate(
      [
        { transform: from + ' scale(' + size + ')' },
        { transform: from + ' translateY(-4px) scale(' + size * 1.03 + ')', offset: 0.2 },
        { transform: 'none' },
      ],
      { duration: 500, easing: ease },
    )
  }, [layout])
  useLayoutEffect(() => {
    if (covered) return
    if (!layout) return
    function resize() {
      // The keyboard can finish closing after the create dialog unmounts.
      if (innerWidth === viewport.current.w && innerHeight === viewport.current.h) return
      interrupt()
    }
    const bounds = root.current!.getBoundingClientRect()
    const origin = { x: start.x - bounds.left, y: start.y - bounds.top }
    const track = tracker(origin, layout.targets)
    const trackTop = fromLongPress && zones.length ? topTracker(origin, zones) : undefined
    // Freeze the tree with the gesture. Mount only the active list, before its first frame.
    const childrenByParent = new Map<number, Directory[]>()
    for (const d of directories) {
      if (d.parentId == null) continue
      const siblings = childrenByParent.get(d.parentId)
      if (siblings) siblings.push(d)
      else childrenByParent.set(d.parentId, [d])
    }
    let menu: ReturnType<typeof dock> | undefined
    function enter(t: Target) {
      const children = t.more ? snapshot : childrenByParent.get(t.folder!.id)
      if (!children) return
      menu?.stop()
      const items = rank(children).map(asRow)
      flushSync(() => setDockRows(items))
      menu = dock(root.current!, origin, layout!.targets, t, items, reduced, highlight, setDockEngaged)
    }
    const spokes = root.current!.querySelectorAll<HTMLElement>('.spoke')
    function move(e: PointerEvent) {
      if (!active.current || e.pointerId !== id) return
      const p = { x: e.clientX - bounds.left, y: e.clientY - bounds.top }
      const result = track(p)
      const { moved } = result
      const t = result.selected
      if (t && (t.more || t.folder) && distance(p, t) <= 36 && !menu?.engaged() && menu?.hub !== t) enter(t)
      const dockSelected = menu && moved ? menu.move(p, result.selected) : undefined
      const inDock = !!(menu && menu.engaged())
      const topSelected = !inDock && moved && trackTop ? trackTop(p) : undefined
      const selected = inDock ? dockSelected : (topSelected ?? result.selected)
      highlight(selected)
      if (moved && pile.current) {
        // Keep the pile beside the open list and clear of the destination caption.
        const x = Math.max(44, Math.min(p.x, bounds.width - 44 - (inDock ? dockWidth * 1.27 : 0)))
        const y = Math.max(114, Math.min(p.y, bounds.height - 102))
        pile.current.style.transform = shift(origin, { x, y })
      }
      if (moved && !reduced && pic.current) {
        if (!menu)
          spokes.forEach((spoke, i) => {
            spoke.style.transform = dropTransform(origin, p, layout!.targets[i])
          })
        pic.current.getAnimations().forEach((a) => a.cancel())
        const k = Math.min(1, 28 / (distance(p, layout!) || 1))
        pic.current.style.transform = `translate(${(p.x - layout!.x) * k}px,${(p.y - layout!.y) * k}px)`
      }
      return { moved, selected }
    }
    function up(e: PointerEvent) {
      const result = move(e)
      if (!result) return
      active.current = false
      menu?.stop()
      setDockEngaged(false)
      if (!result.moved) {
        if (batch) return cancel()
        show('tap')
        return
      }
      if (!result.selected) {
        cancel()
        return
      }
      if (result.selected.action) {
        const goal = root.current!.querySelector<HTMLElement>('.top-zone.' + result.selected.action)
        if (goal) choose(result.selected, goal)
        else cancel()
        return
      }
      const index = layout!.targets.indexOf(result.selected)
      choose(
        result.selected,
        index < 0 ? menu!.goal() : root.current!.querySelectorAll<HTMLElement>('.drop')[index],
      )
    }
    function lost(e: PointerEvent) {
      if (active.current && e.pointerId === id) cancel(true)
    }
    function interrupt() {
      cancel(true)
    }
    function multiple(e: PointerEvent) {
      if (active.current && e.pointerId !== id) interrupt()
    }
    function back(e: Event) {
      if (e instanceof KeyboardEvent && e.key !== 'Escape') return
      e.preventDefault()
      if (list && !locked.current) show('tap')
      else cancel()
    }

    window.addEventListener('pointerdown', multiple, true)
    window.addEventListener('pointermove', move, true)
    window.addEventListener('pointerup', up, true)
    window.addEventListener('pointercancel', lost, true)
    window.addEventListener('lostpointercapture', lost, true)
    window.addEventListener('resize', resize)
    window.addEventListener('blur', interrupt)
    document.addEventListener('visibilitychange', interrupt)
    window.addEventListener('picgrab-back', back)
    window.addEventListener('keydown', back)
    return () => {
      menu?.stop()
      window.removeEventListener('pointerdown', multiple, true)
      window.removeEventListener('pointermove', move, true)
      window.removeEventListener('pointerup', up, true)
      window.removeEventListener('pointercancel', lost, true)
      window.removeEventListener('lostpointercapture', lost, true)
      window.removeEventListener('resize', resize)
      window.removeEventListener('blur', interrupt)
      document.removeEventListener('visibilitychange', interrupt)
      window.removeEventListener('picgrab-back', back)
      window.removeEventListener('keydown', back)
    }
  }, [layout, zones, covered, list, reduced, fromLongPress])
  const selection = mode === 'drag' ? hover : undefined
  const parent =
    selection?.angle === 0 ? snapshot.find((d) => d.id === selection.folder?.parentId) : undefined
  const showDragTopZones = fromLongPress && mode === 'drag' && !writing
  const prompt = slow
    ? hover?.action === 'copy'
      ? '正在复制…'
      : hover?.action === 'delete'
        ? '正在删除…'
        : hover?.folder
          ? '正在归档…'
          : '正在处理…'
    : hover
      ? ''
      : mode === 'drag'
        ? '拖到去处，松手确认'
        : '点选去处，点空白取消'
  if (list && layout) rows.push(layout.targets.at(-1)!)
  return createPortal(
    <div className="veil sort" inert={covered} onContextMenu={(e) => e.preventDefault()}>
      <div
        className="safe"
        ref={root}
        onClick={(e) => {
          if (e.target === e.currentTarget && !active.current) cancel()
        }}
      >
        {layout && !list && (
          <>
            <div
              className="selection-light"
              data-active={!!selection}
              data-tone={selection?.action === 'delete' ? 'danger' : undefined}
              aria-live="polite"
              aria-atomic="true"
            >
              <div
                className="glow"
                style={{
                  transform:
                    selection && !reduced ? `translateX(${(selection.x - layout.x) * 0.8}px)` : undefined,
                }}
              />
              {selection && (
                <div className="destination">
                  <span>{selection.action === 'delete' ? '从应用删除' : (parent?.relativePath ?? path)}</span>
                  <strong>
                    {selection.action === 'copy'
                      ? '复制到根目录 · 原位保留'
                      : selection.action === 'delete'
                        ? removal
                        : (selection.folder?.name ??
                          (bottom === '不属于' ? '退回上一级' : bottom + ' · 原图保留'))}
                  </strong>
                </div>
              )}
            </div>
            {showDragTopZones ? (
              <header
                className={'top-zones-header' + (dockEngaged ? ' dock-hidden' : '')}
                aria-label="临时投放区"
              >
                {zones.map((z) => {
                  const on = hover?.action === z.action
                  return (
                    <div
                      key={z.action}
                      role="button"
                      aria-label={label(z)}
                      data-action={z.action}
                      className={'top-zone ' + z.action + (on ? ' hit' : '')}
                    >
                      <span className="top-zone-title">
                        {z.action === 'copy' ? <CopyIcon /> : <TrashIcon />}
                        <b>{label(z)}</b>
                      </span>
                      {on && <small>{z.action === 'copy' ? '原位保留，不改相册' : removal}</small>}
                    </div>
                  )
                })}
              </header>
            ) : (
              <header>
                <strong aria-live="polite">{prompt}</strong>
                {!writing && (
                  <button onClick={() => (folders.length ? show('list') : create())}>
                    {folders.length ? '列表' : '新建文件夹'}
                  </button>
                )}
              </header>
            )}
            {fromLongPress && mode === 'tap' && !writing && zones.length > 0 && (
              <div className="top-zones-tap" aria-label="临时投放区">
                {zones.map((z) => (
                  <button
                    key={z.action}
                    type="button"
                    data-action={z.action}
                    aria-label={label(z)}
                    className={'top-zone ' + z.action}
                    onClick={(e) => choose(z, e.currentTarget)}
                  >
                    <span className="top-zone-title">
                      {z.action === 'copy' ? <CopyIcon /> : <TrashIcon />}
                      <b>{label(z)}</b>
                    </span>
                  </button>
                ))}
              </div>
            )}
            {dockRows.length > 0 && mode === 'drag' && (
              <>
                <div className="dock-shade" />
                <svg className="dock-lines">
                  {rows.map((t) => (
                    <path key={t.folder!.id} />
                  ))}
                </svg>
                {rows.map((t) => (
                  <div
                    key={t.folder!.id}
                    style={{ width: dockWidth }}
                    className={'dock-item' + (hover?.angle === 0 && hover.folder === t.folder ? ' hit' : '')}
                  >
                    <FolderIcon />
                    <span>{t.folder!.name}</span>
                  </div>
                ))}
              </>
            )}
            {stack && batch ? (
              <PhotoStack
                ref={pile}
                stack={stack}
                count={batch.length}
                reduced={reduced}
                position={{
                  x: start.x - (root.current?.offsetLeft ?? 0),
                  y: start.y - (root.current?.offsetTop ?? 0),
                }}
              />
            ) : (
              <img ref={pic} className="mini" style={pos(layout)} src={src(photo)} alt="" />
            )}
            {layout.targets.map((t) => {
              const on = hover === t
              return (
                <div className="spoke" key={t.angle} style={{ ...pos(t), opacity: writing && !on ? 0 : 1 }}>
                  {!reduced && (
                    <svg
                      className="neck"
                      style={{ transform: 'rotate(' + t.angle + 'deg)' }}
                      width="16"
                      height="76"
                    >
                      <path d="M0 0Q14 36 0 76H16Q2 36 16 0Z" fill="var(--color-card-white)" />
                    </svg>
                  )}
                  <div className="bud" style={{ '--from': shift(t, layout) } as React.CSSProperties}>
                    <button
                      className={'drop ' + (t.angle === 180 ? 'hide ' : '') + (on ? 'hit' : '')}
                      aria-label={label(t)}
                      style={{ '--turn': t.angle + 'deg' } as React.CSSProperties}
                      onClick={(e) => {
                        if (!active.current) choose(t, e.currentTarget)
                      }}
                    >
                      <b>{on ? '✓' : t.more ? '•••' : t.folder ? <FolderIcon /> : '−'}</b>
                      <span>{t.more ? '更多' : label(t)}</span>
                    </button>
                  </div>
                </div>
              )
            })}
            {!writing && (
              <button className="cancel" hidden={!!selection} onClick={() => cancel()}>
                取消
              </button>
            )}
          </>
        )}
        {layout && list && (
          <div className="sheet">
            <header>
              {stack && batch ? (
                <PhotoStack ref={pile} stack={stack} count={batch.length} reduced={reduced} />
              ) : (
                <img className="mini" ref={pic} src={src(photo)} alt="" />
              )}
              <strong>{slow ? prompt : path}</strong>
              <button onClick={() => !writing && show('tap')}>返回</button>
            </header>
            <section>
              {!folders.length && <button onClick={create}>新建文件夹</button>}
              {rows.map((t) => (
                <button
                  className="row"
                  key={t.folder?.id ?? 'hide'}
                  disabled={writing}
                  onClick={(e) => choose(t, e.currentTarget.firstElementChild as HTMLElement)}
                >
                  <i>{t.folder ? <FolderIcon /> : '−'}</i>
                  {label(t)}
                </button>
              ))}
            </section>
          </div>
        )}
      </div>
    </div>,
    document.body,
  )
}
