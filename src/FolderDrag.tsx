import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Conflict, Directory, FolderMove } from './native/picgrabPlugin'

type Gesture = {
  pointer: number
  source: HTMLButtonElement
  x: number
  y: number
  timer: number
  frame: number
  moved?: boolean
  ghost?: HTMLElement
  hit?: HTMLElement
}

export function useFolderDrag(enabled: boolean, current: Directory | undefined, drop: (move: FolderMove) => void) {
  const strip = useRef<HTMLDivElement>(null)
  const active = useRef<Gesture | null>(null)
  const suppress = useRef(false)

  function cancel() {
    const g = active.current
    if (!g) return false
    active.current = null
    clearTimeout(g.timer)
    cancelAnimationFrame(g.frame)
    g.ghost?.remove()
    g.source.classList.remove('folder-origin')
    g.hit?.classList.remove('folder-hit')
    return true
  }

  useLayoutEffect(() => {
    if (!enabled) cancel()
    return () => { cancel() }
  }, [enabled, current?.id])

  useEffect(() => {
    // Let the browser scroll normally until the long press actually wins.
    function prevent(e: TouchEvent) {
      if (active.current?.ghost && e.cancelable) e.preventDefault()
    }
    function interrupt() { cancel() }
    function second(e: PointerEvent) {
      if (active.current && active.current.pointer !== e.pointerId) cancel()
    }
    window.addEventListener('touchmove', prevent, { passive: false })
    window.addEventListener('pointerdown', second, true)
    window.addEventListener('blur', interrupt)
    window.addEventListener('pagehide', interrupt)
    document.addEventListener('visibilitychange', interrupt)
    return () => {
      window.removeEventListener('touchmove', prevent)
      window.removeEventListener('pointerdown', second, true)
      window.removeEventListener('blur', interrupt)
      window.removeEventListener('pagehide', interrupt)
      document.removeEventListener('visibilitychange', interrupt)
    }
  }, [])

  function target(g: Gesture) {
    if (!g.moved) return
    const el = document.elementFromPoint(g.x, g.y)?.closest<HTMLElement>('[data-folder],[data-up]')
    return el && el !== g.source && !el.matches(':disabled') ? el : undefined
  }

  function draw(g: Gesture) {
    const bar = strip.current
    if (!bar || !g.ghost || !bar.contains(g.source)) return cancel()
    const { left, right, top, bottom } = bar.getBoundingClientRect()
    if (g.moved && g.y >= top && g.y <= bottom) {
      if (g.x < left + 36) bar.scrollLeft -= 7
      if (g.x > right - 36) bar.scrollLeft += 7
    }
    const next = target(g)
    if (next !== g.hit) {
      g.hit?.classList.remove('folder-hit')
      next?.classList.add('folder-hit')
      g.hit = next
    }
    g.ghost.style.left = Math.max(74, Math.min(innerWidth - 74, g.x)) + 'px'
    g.ghost.style.top = (g.y < 76 ? g.y + 50 : g.y - 50) + 'px'
    g.frame = requestAnimationFrame(() => draw(g))
  }

  return {
    cancel,
    handlers: {
      ref: strip,
      onContextMenu: (e: React.MouseEvent) => e.preventDefault(),
      onClickCapture(e: React.MouseEvent) {
        if (suppress.current && e.detail) e.stopPropagation()
      },
      onPointerDown(e: React.PointerEvent) {
        suppress.current = false
        const source = (e.target as Element).closest<HTMLButtonElement>('[data-folder]')
        if (!source || !enabled || !e.isPrimary || e.button !== 0) return
        source.setPointerCapture(e.pointerId)
        const g: Gesture = { source, pointer: e.pointerId, x: e.clientX, y: e.clientY, timer: 0, frame: 0 }
        active.current = g
        g.timer = window.setTimeout(() => {
          suppress.current = true
          g.ghost = document.createElement('div')
          g.ghost.className = 'folder-ghost'
          g.ghost.textContent = source.querySelector('span')?.textContent ?? ''
          document.body.append(g.ghost)
          source.classList.add('folder-origin')
          draw(g)
        }, 440)
      },
      onPointerMove(e: React.PointerEvent) {
        const g = active.current
        if (!g || e.pointerId !== g.pointer) return
        if (!g.ghost) {
          if (Math.hypot(e.clientX - g.x, e.clientY - g.y) > 9) {
            suppress.current = true
            cancel()
          }
          return
        }
        if (!g.moved && Math.hypot(e.clientX - g.x, e.clientY - g.y) < 5) return
        g.moved = true
        g.x = e.clientX
        g.y = e.clientY
      },
      onLostPointerCapture: cancel,
      onPointerCancel: cancel,
      onPointerUp(e: React.PointerEvent) {
        const g = active.current
        if (!g || e.pointerId !== g.pointer) return
        cancel()
        if (!g.ghost || !enabled) return
        g.x = e.clientX
        g.y = e.clientY
        const el = target(g)
        if (!el) return
        const parentId = el.hasAttribute('data-up') ? current?.parentId ?? null : Number(el.dataset.folder)
        drop({ sourceId: Number(g.source.dataset.folder), parentId })
      },
    },
  }
}

export function FolderConflict({ conflict: c, choose, close }: {
  conflict: Conflict
  choose: (action: 'merge' | 'replace') => void
  close: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [confirm, setConfirm] = useState(false)
  useLayoutEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  return (
    <dialog ref={dialog} className="folder-conflict" aria-labelledby="conflict-title"
      onCancel={close} onClick={e => { if (e.target === dialog.current) close() }}>
      <section>
        <h2 id="conflict-title">{confirm ? '确认替换整个文件夹？' : '目标已有同名文件夹'}</h2>
        <p>移入 · {c.source}<br/><small>{c.children} 个子目录 · {c.incoming} 张图片</small></p>
        <p>目标 · {c.target}<br/><small>{c.folders} 个子目录 · {c.photos} 张图片</small></p>
        {!confirm && <p>合并会逐层合并同名目录，保留双方图片。</p>}
        <p>替换后，目标原有的 {c.folders} 个子目录和 {c.photos} 张图片（含目标独有内容）全部移至同层「替换备份」，可在那里找回。</p>
        <footer>
          <button autoFocus onClick={close}>取消</button>
          <button className="replace" onClick={() => confirm ? choose('replace') : setConfirm(true)}>
            {confirm ? '确认替换' : '替换'}
          </button>
          {!confirm && <button className="primary" onClick={() => choose('merge')}>合并</button>}
        </footer>
      </section>
    </dialog>
  )
}
