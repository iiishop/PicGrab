import type { Directory } from './native/picgrabPlugin'

export type Point = { x: number; y: number }
export type TopAction = 'copy' | 'delete'
export type Target = Point & { angle: number; folder?: Directory; more?: boolean; action?: TopAction }
export type TopZone = Target & { action: TopAction; left: number; top: number; right: number; bottom: number }
export const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y)
export function rank(items: Directory[]) {
  return [...items].sort((a, b) => b.sortCount - a.sortCount || a.createdAtMs - b.createdAtMs || a.id - b.id)
}
const angles = [-38, 38, -86, 86, -132, 132]
export function ring(
  p: Point,
  bounds: Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'>,
  folders: Directory[],
) {
  const x = Math.max(bounds.left + 154, Math.min(bounds.right - 154, p.x))
  const y = Math.max(bounds.top + 218, Math.min(bounds.bottom - 210, p.y))
  const targets: Target[] = [...angles.slice(0, folders.length), 180].map((angle, i) => {
    const radians = (angle * Math.PI) / 180
    return {
      angle,
      x: x + 104 * Math.sin(radians),
      y: y - 104 * Math.cos(radians),
      more: i === 5 && folders.length > 6,
      folder: angle === 180 || (i === 5 && folders.length > 6) ? undefined : folders[i],
    }
  })
  return { x, y, targets }
}

export function tracker(start: Point, targets: Target[]) {
  const initial = targets.find((t) => distance(t, start) <= 38)
  let blocked = initial
  let selected: Target | undefined
  let moved = false
  return (point: Point) => {
    if (blocked && distance(blocked, point) > 38) blocked = undefined
    const travel = distance(start, point)
    moved ||= travel >= 12
    // Score the original positions so moving the artwork cannot change the hit.
    let next: Target | undefined
    let best = Infinity
    if (moved) {
      for (const t of targets) {
        if (t === blocked) continue
        const d = distance(point, t)
        const radius = t === initial || travel < 32 ? 32 : 56
        if (d > radius + (t === selected ? 6 : 0)) continue
        const score = d - (t === selected ? 8 : 0)
        if (score < best) {
          best = score
          next = t
        }
      }
    }
    selected = next
    return { moved, selected }
  }
}

export function dropTransform(start: Point, point: Point, target: Target) {
  const dx = point.x - start.x,
    dy = point.y - start.y
  const travel = Math.hypot(dx, dy)
  const dot = dx * (target.x - start.x) + dy * (target.y - start.y)
  const alignment = Math.max(0, dot / (travel * distance(start, target) || 1))
  const strength = Math.min(1, travel / 104)
  const pull = strength * alignment ** 2
  const speed = (2 * strength + 9 * pull) / (travel || 1)
  return `translate(${dx * speed}px,${dy * speed}px) scale(${1 + 0.09 * pull})`
}

export function arc(s: Point, d: Point, screen: Point) {
  const dx = d.x - s.x,
    dy = d.y - s.y
  const sign = (screen.x - s.x) * -dy + (screen.y - s.y) * dx < 0 ? -1 : 1
  const bend = (18 * sign) / (distance(s, d) || 1)
  return Array.from({ length: 21 }, (_, i) => {
    const t = i / 20,
      k = 2 * t * (1 - t) * bend
    return { transform: `translate(${dx * t - dy * k}px,${dy * t + dx * k}px) scale(${1 - 0.84 * t * t})` }
  })
}

export const pitch = 60
export const dockWidth = 138
export const clamp = (v: number, max = 1) => Math.max(0, Math.min(v, max))

export function dockGeometry(hub: Point, width: number, height: number, count: number) {
  const left = width - dockWidth
  const slots = Math.min(count, Math.max(1, Math.floor((height - 220) / pitch)))
  const top = Math.max(84, Math.min(height - 136 - slots * pitch, hub.y - (slots * pitch) / 2))
  const bottom = top + slots * pitch
  return { left, top, bottom, slots, pivot: Math.min(hub.x, left - 86), max: (count - slots) * pitch }
}

export function dockHit(g: ReturnType<typeof dockGeometry>, p: Point, offset: number, previous: number) {
  // The entire corridor, including the triangle between pivot and both ends, is neutral.
  if (p.x < g.left || p.x >= g.left + dockWidth || p.y < g.top || p.y >= g.bottom) return -1
  const y = p.y - g.top + offset
  if (previous >= 0 && Math.abs(y - (previous + 0.5) * pitch) < pitch / 2 + 3) return previous
  return Math.floor(y / pitch)
}

export function topZones(bounds: Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'>): TopZone[] {
  const pad = 12
  const halfGap = 8
  const mid = (bounds.left + bounds.right) / 2
  const top = bounds.top + 6
  const bottom = bounds.top + 66
  return [
    {
      action: 'copy',
      angle: -1,
      left: bounds.left + pad,
      top,
      right: mid - halfGap,
      bottom,
      x: (bounds.left + pad + mid - halfGap) / 2,
      y: (top + bottom) / 2,
    },
    {
      action: 'delete',
      angle: 1,
      left: mid + halfGap,
      top,
      right: bounds.right - pad,
      bottom,
      x: (mid + halfGap + bounds.right - pad) / 2,
      y: (top + bottom) / 2,
    },
  ]
}

// Strict interior entry with hysteresis, neutral middle gap, and start-inside guard so pressing near
// the top edge or brushing past while aiming at upper drops cannot trigger copy or delete.
export function topTracker(start: Point, zones: TopZone[]) {
  const near = (z: TopZone, p: Point, margin: number) =>
    p.y <= z.bottom + margin &&
    (z.action === 'copy' ? p.x <= z.right + margin : p.x >= z.left - margin)
  let blocked: TopZone | undefined = zones.find((z) => near(z, start, 12))
  let selected: TopZone | undefined
  let moved = false
  return (point: Point): TopZone | undefined => {
    const travel = distance(start, point)
    moved ||= travel >= 20
    if (blocked && !near(blocked, point, 12)) blocked = undefined
    if (!moved) {
      selected = undefined
      return undefined
    }
    let next: TopZone | undefined
    for (const z of zones) {
      if (z === blocked) continue
      const inside =
        z === selected
          ? point.y <= z.bottom + 4 && (z.action === 'copy' ? point.x <= z.right + 2 : point.x >= z.left - 2)
          : point.y <= z.bottom - 4 && (z.action === 'copy' ? point.x <= z.right - 2 : point.x >= z.left + 2)
      if (inside) {
        next = z
        break
      }
    }
    selected = next
    return selected
  }
}

export function spring(position: number, speed: number, open: boolean, dt: number) {
  // Exact critically damped step. Reversals retain both position and velocity.
  const goal = Number(open),
    rate = open ? 24 : 29
  const displacement = position - goal,
    v = speed + displacement * rate
  const decay = Math.exp(-rate * dt)
  const next = clamp(goal + (displacement + v * dt) * decay)
  if (Math.abs(next - goal) < 0.003 && Math.abs(speed) < 0.2) return [goal, 0]
  return [next, (speed - rate * v * dt) * decay]
}
