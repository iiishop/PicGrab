import {
  clamp,
  distance,
  type dockGeometry,
  dockHit,
  dockWidth,
  dropTransform,
  pitch,
  spring,
  type Point,
  type Target,
} from './targets'

// Geometry and directory order stay frozen for each trigger during the gesture.
export function dock(
  root: HTMLElement,
  start: Point,
  layout: Point & { targets: Target[] },
  hub: Target,
  rows: Target[],
  g: ReturnType<typeof dockGeometry>,
  reduced: boolean,
  highlight: (t?: Target) => void,
  onEngaged?: (engaged: boolean) => void,
) {
  const { targets } = layout
  const width = g.left + dockWidth
  const shade = root.querySelector<HTMLElement>('.dock-shade')!
  const spokes = root.querySelectorAll<HTMLElement>('.spoke')
  const items = root.querySelectorAll<HTMLElement>('.dock-item')
  const lines = root.querySelectorAll<SVGPathElement>('.dock-lines path')
  const labels = Array.from(items, item => item.querySelector('span')!)
  const bound: number[] = []
  const slot = (row: number) => row % items.length
  let open = false,
    progress = 0,
    speed = 0,
    offset = 0,
    index = -1
  let finger = start,
    frame = 0,
    last = 0
  let armed = false
  let readyAt: Point | undefined
  let approaching = false
  let lastMove = 0
  const pic = root.querySelector<HTMLElement>('.mini')!
  // For left-side bubbles the preview fits between the bubble and the list.
  const previewX = g.pivot < 130 ? Math.min(g.left - 70, g.pivot + 90) : g.pivot - 90
  const shift = pic.classList.contains('stack') ? 0 : previewX - layout.x
  let ordinary: Target | undefined
  let lastEngaged = false

  function syncEngaged() {
    const nowEngaged = open || progress >= 0.18
    if (nowEngaged !== lastEngaged) {
      lastEngaged = nowEngaged
      onEngaged?.(nowEngaged)
    }
    return nowEngaged
  }

  function updateHit() {
    // A stationary finger over the original trigger must never inherit a passing row.
    if (open && progress > 0.78) readyAt ??= finger
    const next = open && progress > 0.78 && armed ? dockHit(g, finger, offset, index) : -1
    if (next !== index) {
      if (index >= 0) items[slot(index)].classList.remove('hit')
      index = next
      if (index >= 0) items[slot(index)].classList.add('hit')
      highlight(rows[index])
    }
  }
  function drawRing(pivot: number) {
    const merge = clamp(progress / 0.48)
    shade.style.opacity = String(progress)
    // Reduced motion snaps progress to 0 or 1, keeping the preview clear of the rows.
    pic.style.translate = shift * progress + 'px'
    spokes.forEach((node, i) => {
      const t = targets[i]
      if (!progress) {
        node.style.opacity = ''
        node.style.filter = ''
        node.style.transform = reduced ? '' : dropTransform(start, finger, t)
        return
      }
      if (t === hub) {
        node.style.opacity = ''
        node.style.filter = ''
        node.style.transform = 'translateX(' + (pivot - hub.x) + 'px)'
        return
      }
      const dx = pivot - t.x,
        dy = hub.y - t.y,
        angle = Math.atan2(dy, dx)
      const pull = merge ** 2
      const stretch = reduced ? 0 : Math.sin(merge * Math.PI)
      node.style.opacity = String(1 - pull)
      node.style.transform = reduced
        ? ''
        : `translate(${dx * pull}px,${dy * pull}px) rotate(${angle}rad) scale(${1 + stretch * 0.65 - 0.75 * pull},${1 - 0.8 * pull}) rotate(${-angle}rad)`
      node.style.filter =
        stretch > 0.01
          ? `blur(${stretch * 2}px) drop-shadow(${-dx * stretch * 0.08}px ${-dy * stretch * 0.08}px 4px #fff9)`
          : ''
    })
  }
  function draw(previous: number) {
    const spread = clamp((progress - 0.44) / 0.56)
    const pivot = hub.x + (g.pivot - hub.x) * progress
    // Once open, only the list follows the finger.
    if (previous !== 1 || progress !== 1) drawRing(pivot)
    // Only the visible window and the rows leaving it need style updates.
    const first = Math.max(0, Math.floor(offset / pitch) - 1)
    const end = Math.min(rows.length, Math.ceil((offset + g.bottom - g.top) / pitch) + 1)
    for (let i = first; i < end; i++) {
      const k = slot(i)
      const item = items[k]
      if (bound[k] !== i) {
        labels[k].textContent = rows[i].folder!.name
        bound[k] = i
      }
      const rest = g.top + pitch * (i + 0.5) - offset
      const visible = clamp((Math.min(rest - g.top, g.bottom - rest) + 30) / 44)
      const line = lines[k]
      if (!visible || !spread) {
        item.style.opacity = line.style.opacity = '0'
        continue
      }
      const dy = rest - finger.y
      const near = Math.exp(-((dy ** 2 + Math.max(0, g.left - finger.x) ** 2) / 9500))
      const scale = (0.16 + 0.84 * spread) * (1 + near * (reduced ? 0.09 : 0.27))
      const y = hub.y + (rest - hub.y + (reduced ? 0 : dy * near * 0.16)) * spread
      const x = (pivot - width) * (1 - spread)
      const tip = width + x - dockWidth * scale
      item.style.transform = `translate(${x}px,${y - 22}px) scale(${scale})`
      item.style.opacity = String(visible * spread)
      line.setAttribute('d', `M${pivot} ${hub.y} C${pivot + 40} ${hub.y} ${tip - 44} ${y} ${tip + 1} ${y}`)
      line.style.opacity = String(0.58 * visible * spread)
    }
  }
  function tick(now: number) {
    frame = 0
    const previous = progress
    const dt = clamp((now - last) / 1000, 0.05)
    last = now
    ;[progress, speed] = reduced ? [Number(open), 0] : spring(progress, speed, open, dt)
    let scrolling = false
    if (open && progress > 0.85 && finger.x >= g.left && armed) {
      const edge = clamp((finger.y - g.bottom + 42) / 42) - clamp((g.top + 42 - finger.y) / 42)
      offset = clamp(offset + edge * dt * 330, g.max)
      // The first rAF timestamp may precede the pointer event (dt = 0).
      scrolling = edge > 0 ? offset < g.max : edge < 0 && offset > 0
    }
    updateHit()
    syncEngaged()
    if (!open && previous >= 0.18 && progress < 0.18) highlight(ordinary)
    draw(previous)
    if (progress !== Number(open) || scrolling) frame = requestAnimationFrame(tick)
  }
  function schedule() {
    if (!frame) {
      last = performance.now()
      frame = requestAnimationFrame(tick)
    }
  }
  return {
    hub,
    move(p: Point, selected?: Target) {
      finger = p
      const pivot = hub.x + (g.pivot - hub.x) * progress
      const nearPivot = distance(p, { x: pivot, y: hub.y }) <= 30
      const inTrigger = distance(p, hub) <= 38
      // A left-hand trigger can sit against the edge. A vertical retreat
      // also collapses it without crossing the diagonal corridor to the list.
      const across = clamp((p.x - pivot) / (g.left - pivot))
      const edge = p.y < hub.y ? g.top : g.bottom
      const retreat = hub.folder && p.x < g.left &&
        Math.abs(p.y - hub.y) > 54 + across * Math.abs(edge - hub.y)
      if (open && (p.x < pivot - 36 || retreat)) open = false
      else if (!open && ((selected === hub && distance(p, hub) <= 36) || (progress > 0.2 && nearPivot))) {
        open = true
        if (progress < 0.18) offset = 0
        armed = false
        readyAt = undefined
        approaching = true
        lastMove = performance.now()
      }
      if (open && !armed && !nearPivot) {
        // Instant expansion can finish while the finger is still entering the trigger.
        // A pause or reversal ends that approach, even inside the old trigger.
        const radius = distance(hub, p)
        const now = performance.now()
        if (now - lastMove > 100 || (readyAt && radius > distance(hub, readyAt))) approaching = false
        lastMove = now
        if (approaching && readyAt) readyAt = p
        armed = radius > 38 || (!!readyAt && distance(readyAt, p) >= 8)
      }
      ordinary = open || selected === hub ? undefined : selected
      updateHit()
      syncEngaged()
      schedule()
      if (!open) return progress < 0.18 ? ordinary : undefined
      if (index >= 0) return rows[index]
      if (hub.folder && (nearPivot || (!armed && inTrigger))) return hub
      return undefined
    },
    engaged: () => open || progress >= 0.18,
    goal: () => items[slot(index)],
    stop: () => cancelAnimationFrame(frame),
  }
}
