import { useLayoutEffect } from 'react'
import { center, src, type Source } from './Gallery'
import { easing } from './transition'
import type { Point } from './targets'

const angles = [0, -12, 9, -5, 15, -16]
const offsets = [
  [0, 0],
  [-6, 3],
  [6, -3],
  [1, 6],
  [4, 4],
  [-5, -4],
]

// The outer node tracks the pointer. Each card can finish gathering independently.
export function PhotoStack({
  stack,
  count,
  position,
  reduced,
  ref,
}: {
  stack: Source[]
  count: number
  position?: Point
  reduced: boolean
  ref: React.RefObject<HTMLDivElement | null>
}) {
  useLayoutEffect(() => {
    if (!reduced && position && ref.current) animateCards(ref.current, stack, false)
  }, [stack, reduced, !!position])
  return (
    <div
      className="mini stack"
      aria-hidden
      ref={ref}
      style={position && { left: position.x, top: position.y }}
    >
      {stack.map(({ photo }, i) => {
        const [x, y] = offsets[i % offsets.length]
        return (
          <img
            key={photo.entryId}
            alt=""
            src={src(photo)}
            style={{
              zIndex: stack.length - i,
              transform: `translate(${x}px,${y}px) rotate(${angles[i % angles.length]}deg)`,
            }}
          />
        )
      })}
      <b style={{ zIndex: stack.length + 1 }}>{count}</b>
    </div>
  )
}

export function animateCards(root: HTMLElement, stack: Source[], returning: boolean) {
  const origin = center(root)
  const frames = stack.map(({ node }) => {
    const r = node.getBoundingClientRect()
    const x = r.left + r.width / 2 - origin.x
    const y = r.top + r.height / 2 - origin.y
    return { transform: `translate(${x}px,${y}px) scale(${r.width / 52},${r.height / 52})` }
  })
  root.querySelectorAll('img').forEach((img, i) => {
    const pose = { transform: returning ? getComputedStyle(img).transform : img.style.transform }
    img.animate(returning ? [pose, frames[i]] : [frames[i], pose], {
      duration: returning ? 150 : 240,
      easing,
      fill: returning ? 'forwards' : 'none',
    })
  })
}
