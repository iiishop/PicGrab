import { easing as ease } from './transition'
import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useReducedMotion } from 'motion/react'
import { center, point, src, type Press } from './Gallery'
import { arc, distance, dropTransform, ring, tracker, type Point, type Target } from './targets'
import type { Subfolder, Theme } from './native/picgrabPlugin'

type Props = {
  press: Press
  theme: Theme
  folders: Subfolder[]
  close: () => void
  create: () => void
  commit: (folder: Subfolder | undefined, done: (success: boolean) => void) => void
  covered: boolean
}
const shift = (a: Point, b: Point) => `translate(${b.x - a.x}px,${b.y - a.y}px)`
const pos = (p: Point) => ({ left: p.x, top: p.y })
const label = (t: Target) => t.folder?.name ?? (t.more ? '更多' : '不属于此主题')
function short(name: string) {
  return name.length > 10 ? name.slice(0, 5) + '…' + name.slice(-4) : name
}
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

// The portal may close immediately. These decorative layers own their lifetimes.
function light(kind: 'gather' | 'trail' | 'arrival', p: Point, frames: Keyframe[], duration: number, delay = 0) {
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
  light('gather', { x: left + width / 2, y: top + 55 }, [
    { transform: 'scale(1, 1)', opacity: 0.6 },
    { transform: 'scale(.28, 2.5)', opacity: 1, offset: 0.68 },
    { transform: 'scale(.07, 3)', opacity: 0 },
  ], 220)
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
      zIndex: 50,
    })
    document.body.append(clone)
    return clone
  }
  const drop = copy(goal, d),
    pic = copy(image, s)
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
          opacity: Math.sin(Math.PI * index / (path.length - 1)) * (1 - i * 0.2),
        }))
        light('trail', s, frames, duration, 24 + i * 28)
      }
      light('arrival', d, [
        { transform: 'scale(.7)', opacity: 0 },
        { transform: 'scale(1)', opacity: 1, offset: 0.28 },
        { transform: 'scale(1.85)', opacity: 0 },
      ], 260, 440)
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

export function Sorter({ press, theme, folders, close, create, commit, covered }: Props) {
  const reduced = !!useReducedMotion()
  const { photo, node, start, id } = press
  const [layout, setLayout] = useState<ReturnType<typeof ring>>()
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
  useLayoutEffect(() => {
    setLayout(ring(start, root.current!.getBoundingClientRect(), folders))
  }, [folders])
  function cancel(immediate = false) {
    if (locked.current) return
    locked.current = true
    active.current = false
    const img = pic.current
    if (!img || immediate) {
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
    if (!reduced)
      img.animate([{ transform: getComputedStyle(img).transform }, { transform: to }], {
        duration: 150,
        easing: ease,
      })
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
    if (mode === 'drag' && t.folder && !reduced && glow) gather(glow)
    write(true)
    const timer = window.setTimeout(() => wait(true), 200)
    commit(t.folder, (success) => {
      clearTimeout(timer)
      if (success) {
        if (pic.current && goal.isConnected && !document.hidden)
          depart(pic.current, goal, !!t.folder, reduced)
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
      if (innerWidth === viewport.current.w && innerHeight === viewport.current.h) {
        setLayout(ring(start, root.current!.getBoundingClientRect(), folders))
        return
      }
      interrupt()
    }
    const track = tracker(start, layout.targets)
    const spokes = root.current!.querySelectorAll<HTMLElement>('.spoke')
    function move(e: PointerEvent) {
      if (!active.current || e.pointerId !== id) return
      const p = point(e),
        { moved, selected } = track(p)
      highlight(selected)
      if (moved && !reduced && pic.current) {
        spokes.forEach((spoke, i) => {
          spoke.style.transform = dropTransform(start, p, layout!.targets[i])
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
      if (!result.moved) {
        show('tap')
        return
      }
      if (!result.selected) {
        cancel()
        return
      }
      const index = layout!.targets.indexOf(result.selected)
      choose(result.selected, root.current!.querySelectorAll<HTMLElement>('.drop')[index])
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
  }, [layout, covered, list, reduced])
  const selection = mode === 'drag' && !writing ? hover : undefined
  const prompt = slow
    ? hover?.folder
      ? '正在归档…'
      : '正在隐藏…'
    : hover
      ? hover.more
        ? '松手查看更多'
        : hover.folder
          ? ''
          : '仅从' + short(theme.relativePath) + '隐藏，原图保留'
      : mode === 'drag'
        ? '拖到去处，松手确认'
        : '点选去处，点空白取消'
  const rows: Target[] = folders
    .slice(mode === 'more' ? 6 : 0)
    .map((folder) => ({ folder, x: 0, y: 0, angle: 0 }))
  if (mode === 'list' && layout) rows.push(layout.targets.at(-1)!)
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
            <div className="selection-light" data-active={!!selection} aria-live="polite" aria-atomic="true">
              <div
                className="glow"
                style={{ transform: selection && !reduced ? `translateX(${(selection.x - layout.x) * 0.8}px)` : undefined }}
              />
              {selection && (
                <div className="destination">
                  <span>{theme.relativePath}</span>
                  <strong>
                    {selection.folder?.name ?? (selection.more ? '查看更多文件夹' : '从此主题隐藏 · 原图保留')}
                  </strong>
                </div>
              )}
            </div>
            <header>
              <strong aria-live="polite">{prompt}</strong>
              {!writing && (
                <button onClick={() => (folders.length ? show('list') : create())}>
                  {folders.length ? '列表' : '新建文件夹'}
                </button>
              )}
            </header>
            <img ref={pic} className="mini" style={pos(layout)} src={src(photo)} alt="" />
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
                      <span>
                        {t.folder ? (
                          label(t)
                        ) : t.more ? (
                          '更多'
                        ) : (
                          <>
                            不属于
                            <br />
                            此主题
                          </>
                        )}
                      </span>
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
              <img className="mini" ref={pic} src={src(photo)} alt="" />
              <strong>{slow ? prompt : theme.relativePath}</strong>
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
