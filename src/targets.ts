import type { Subfolder } from './native/picgrabPlugin'

export type Point = { x: number; y: number }
export type Target = Point & { angle: number; folder?: Subfolder; more?: boolean }
export const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y)
const angles = [
  [],
  [0],
  [-45, 45],
  [-90, 0, 90],
  [-90, -45, 45, 90],
  [-90, -45, 0, 45, 90],
  [-120, -72, -24, 24, 72, 120],
  [-135, -90, -45, 0, 45, 90, 135],
]
export function ring(
  p: Point,
  bounds: Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'>,
  folders: Subfolder[],
) {
  const x = Math.max(bounds.left + 154, Math.min(bounds.right - 154, p.x))
  const y = Math.max(bounds.top + 218, Math.min(bounds.bottom - 210, p.y))
  const targets: Target[] = [...angles[Math.min(folders.length, 7)], 180].map((angle, i) => {
    const radians = (angle * Math.PI) / 180
    return {
      angle,
      x: x + 104 * Math.sin(radians),
      y: y - 104 * Math.cos(radians),
      more: i === 6 && angle === 135,
      folder: angle === 180 || i === 6 ? undefined : folders[i],
    }
  })
  return { x, y, targets }
}

export function tracker(start: Point, targets: Target[]) {
  let blocked = targets.find((t) => distance(t, start) <= 38)
  let selected: Target | undefined
  let moved = false
  return (point: Point) => {
    if (blocked && distance(blocked, point) > 38) blocked = undefined
    moved ||= distance(start, point) >= 12
    if (moved && (!selected || distance(point, selected) > 38))
      selected = targets.find((t) => t !== blocked && distance(point, t) <= 32)
    return { moved, selected }
  }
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
