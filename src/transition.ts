// Keep Motion and Web Animations on the same curve as CSS. Pointer tracking is immediate.
export const ease = [0.25, 0.1, 0.25, 1] as const
export const easing = `cubic-bezier(${ease.join(',')})`
export function transition(reduced: boolean | null) {
  return { duration: reduced ? 0.1 : 0.5, ease }
}
