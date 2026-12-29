import { transition } from './transition'
import { Capacitor } from '@capacitor/core'
import { motion, useReducedMotion } from 'motion/react'
import { useLayoutEffect, useRef, useState, type ComponentProps, type PointerEvent } from 'react'
import { distribute } from './layout'
import type { PicGrabPhoto as Photo } from './native/picgrabPlugin'
import { distance, type Point } from './targets'

export function src(p: Photo) {
  return Capacitor.convertFileSrc(p.storedUri ?? p.uri)
}
export type Source = { photo: Photo; node: HTMLElement }
export type Press = Source & { start: Point; id: number; stack?: Source[]; batch?: Photo[] }
export const point = (e: { clientX: number; clientY: number }) => ({ x: e.clientX, y: e.clientY })
export function center(node: Element) {
  const r = node.getBoundingClientRect()
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
}
function Picture({ photo, fail }: { photo: Photo; fail: () => void }) {
  return <img draggable={false} src={src(photo)} loading="lazy" alt={photo.displayName} onError={fail} />
}

function Thumbnail({
  photo,
  ratio,
  children,
  onClick,
  ...button
}: ComponentProps<'button'> & { photo: Photo; ratio: number }) {
  const [failed, setFailed] = useState(false)
  const retryable = button['aria-pressed'] == null
  return (
    <button {...button} onClick={failed && retryable ? () => setFailed(false) : onClick}>
      <div className="frame" style={{ aspectRatio: 1 / ratio }}>
        {failed ? (
          <span>图片无法读取{retryable && '，点按重试'}</span>
        ) : (
          <Picture photo={photo} fail={() => setFailed(true)} />
        )}
      </div>
      {children}
    </button>
  )
}

type Props = {
  photos: Photo[]
  preview: (s: Source) => void
  press?: (p: Press) => void
  origin?: Point
  hiddenId?: number
  selected?: Map<number, Photo>
}
export function Gallery({ photos, preview, press, origin, hiddenId, selected }: Props) {
  const reduced = useReducedMotion()
  const [columns] = useState(() => new Map<number, number>())
  const [first] = useState(() => new Set(photos.slice(0, 4).map((p) => p.entryId)))

  const cancel = useRef(() => {})
  const tapping = useRef(false)
  const pinned = new Map<Photo, number>()
  for (const p of photos) if (columns.has(p.entryId)) pinned.set(p, columns.get(p.entryId)!)
  const items = distribute(photos, pinned)
  useLayoutEffect(() => {
    // Keep recent column assignments for undo, without retaining every past entry.
    if (columns.size > photos.length + 256) columns.clear()
    items.forEach((col, i) => col.forEach(({ photo }) => columns.set(photo.entryId, i)))
    first.clear()
  }, [photos])
  useLayoutEffect(() => () => cancel.current(), [selected, !!press])
  function begin(e: PointerEvent<HTMLButtonElement>, photo: Photo) {
    if (!e.isPrimary || e.button !== 0) return
    cancel.current()
    tapping.current = true
    const start = point(e),
      target = e.target as Element,
      node = e.currentTarget,
      id = e.pointerId
    function move(event: globalThis.PointerEvent) {
      if (event.pointerId === id && distance(point(event), start) >= 8) abort()
    }
    function finish() {
      window.clearTimeout(timer)
      window.removeEventListener('pointermove', move, true)
      window.removeEventListener('pointerup', finish, true)
      window.removeEventListener('pointercancel', abort, true)
      window.removeEventListener('pointerdown', abort, true)
      window.removeEventListener('scroll', abort, true)
      window.removeEventListener('blur', abort)
      window.removeEventListener('resize', abort)
    }
    function abort() {
      finish()
      tapping.current = false
    }
    const timer =
      press && (!selected || selected.has(photo.entryId))
        ? window.setTimeout(() => {
            abort()
            if (!node.isConnected || document.hidden || node.closest('[inert],[hidden]')) return
            // Transferring implicit touch capture from the frame would emit
            // lostpointercapture on the first drag and dismiss the sorter.
            if (!target.hasPointerCapture(id)) node.setPointerCapture(id)
            // Android can retarget the synthesized click to a newly mounted portal.
            const suppress = (event: MouseEvent) => {
              if (event.detail) {
                event.preventDefault()
                event.stopImmediatePropagation()
              }
              clear()
            }
            function clear() {
              window.removeEventListener('click', suppress, true)
              window.removeEventListener('pointerdown', clear, true)
            }
            window.addEventListener('click', suppress, true)
            window.addEventListener('pointerdown', clear, true)
            const gesture: Press = { photo, node, start, id }
            if (selected) {
              gesture.batch = Array.from(selected.values())
              if (selected.size > 1) {
                const visible: Source[] = [{ photo, node }],
                  distant: Source[] = []
                node
                  .closest('.gallery')!
                  .querySelectorAll<HTMLElement>('[aria-pressed=true]')
                  .forEach((el) => {
                    if (el === node) return
                    const item = selected.get(Number(el.dataset.entry))
                    if (!item) return
                    const r = el.getBoundingClientRect()
                    const group = r.bottom > 0 && r.top < innerHeight ? visible : distant
                    group.push({ node: el, photo: item })
                  })
                gesture.stack = visible.concat(distant.slice(0, Math.max(0, 6 - visible.length)))
              }
            }
            press(gesture)
          }, 250)
        : undefined
    cancel.current = abort
    window.addEventListener('pointermove', move, true)
    window.addEventListener('pointerup', finish, true)
    window.addEventListener('pointercancel', abort, true)
    window.addEventListener('pointerdown', abort, true)
    window.addEventListener('scroll', abort, true)
    window.addEventListener('blur', abort)
    window.addEventListener('resize', abort)
  }
  return (
    <section className="gallery">
      {items.map((col, index) => (
        <div key={index}>
          {col.map(({ photo, ratio, number }) => {
            // Reflow immediately. Animating positions leaves moving gaps under the next pointerdown.
            const intro = !reduced && first.has(photo.entryId)
            return (
              <motion.figure
                key={photo.entryId}
                initial={
                  intro
                    ? origin
                      ? { opacity: 0, y: origin.y - 160, scale: 0.85 }
                      : { opacity: 0, y: 10, scale: 0.98 }
                    : { opacity: 0 }
                }
                animate={{ opacity: 1, y: 0, rotate: 0, scale: 1 }}
                transition={{
                  ...transition(reduced),
                  delay: intro ? (number - 1) * 0.04 : 0,
                }}
                className={
                  hiddenId != null && (selected ? selected.has(photo.entryId) : hiddenId === photo.entryId)
                    ? 'placeholder'
                    : undefined
                }
              >
                <Thumbnail
                  key={src(photo)}
                  photo={photo}
                  ratio={ratio}
                  className="photo"
                  data-entry={photo.entryId}
                  aria-pressed={selected?.has(photo.entryId)}
                  onContextMenu={(e) => e.preventDefault()}
                  onPointerDown={(e) => begin(e, photo)}
                  onClick={(e) => {
                    if (!e.detail || tapping.current) preview({ photo, node: e.currentTarget })
                  }}
                >
                  {selected && (
                    <span className="check" aria-hidden>
                      {selected.has(photo.entryId) ? '✓' : ''}
                    </span>
                  )}
                </Thumbnail>
              </motion.figure>
            )
          })}
        </div>
      ))}
    </section>
  )
}

export function Preview({
  source,
  close,
  sort,
}: {
  source: Source
  close: () => void
  sort?: (p: Press) => void
}) {
  const reduced = useReducedMotion()
  const [failed, setFailed] = useState(false)
  const [tools, toggle] = useState(true)
  const { photo, node } = source,
    r = node.getBoundingClientRect(),
    c = center(node)
  const scale = Math.min(innerWidth / (photo.width || 1), innerHeight / (photo.height || 1))
  const small =
    reduced || !node.isConnected
      ? { opacity: 0 }
      : {
          x: c.x - innerWidth / 2,
          y: c.y - innerHeight / 2,
          scale: r.width / ((photo.width || 1) * scale),
        }
  return (
    <motion.div
      className="viewer"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={transition(reduced)}
    >
      <motion.div
        className="full"
        initial={small}
        animate={{ opacity: 1, x: 0, y: 0, scale: 1 }}
        exit={{ ...small, transition: transition(reduced) }}
        transition={transition(reduced)}
        drag={reduced ? false : 'y'}
        dragConstraints={{ top: 0, bottom: 0 }}
        dragElastic={{ top: 0, bottom: 1 }}
        dragMomentum={false}
        onDragEnd={(_, info) => {
          if (info.offset.y > 90) close()
        }}
        onTap={() => toggle(!tools)}
      >
        {failed ? <span>图片无法读取</span> : <Picture photo={photo} fail={() => setFailed(true)} />}
      </motion.div>
      <header style={{ opacity: +tools }} inert={!tools}>
        <button autoFocus onClick={close}>
          关闭
        </button>
        {sort && <button onClick={() => sort({ ...source, start: center(node), id: -1 })}>分拣</button>}
      </header>
    </motion.div>
  )
}
