import { useCallback, useEffect, useRef } from "react"

/** One damped spring: `x` position, `v` velocity, `t` target, `k` stiffness, `c` damping. */
export interface Spring { x: number; v: number; t: number; k: number; c: number }

/** Advances every spring by `dt` seconds (4 sub-steps keep the stiff ones stable). Exported for tests. */
export function stepSprings(springs: readonly Spring[], dt: number): boolean {
  let moving = false
  for (let n = 0; n < 4; n++) {
    for (const s of springs) {
      const a = -s.k * (s.x - s.t) - s.c * s.v
      s.v += (a * dt) / 4
      s.x += (s.v * dt) / 4
    }
  }
  for (const s of springs) {
    if (Math.abs(s.x - s.t) < 0.01 && Math.abs(s.v) < 0.01) { s.x = s.t; s.v = 0 } else moving = true
  }
  return moving
}

const prefersStill = () => typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches

/**
 * The prototype's spring loop as a hook: springs are plain objects, one animation-frame loop runs only while something
 * moves and calls `onFrame` after each step (write styles straight to the DOM there, no React render per frame).
 * With «уменьшить движение» a new target is reached at once.
 */
export function useSprings(onFrame: () => void) {
  const frame = useRef(onFrame)
  frame.current = onFrame
  const state = useRef<{ list: Spring[]; raf: number; last: number }>({ list: [], raf: 0, last: 0 })

  const tick = useCallback((now: number) => {
    const s = state.current
    const dt = Math.min((now - s.last) / 1000, 1 / 30)
    s.last = now
    const moving = stepSprings(s.list, dt)
    frame.current()
    s.raf = moving ? requestAnimationFrame(tick) : 0
  }, [])

  const start = useCallback(() => {
    const s = state.current
    if (s.raf) return
    s.last = performance.now()
    s.raf = requestAnimationFrame(tick)
  }, [tick])

  const add = useCallback((x: number, k: number, c: number): Spring => {
    const spring = { x, v: 0, t: x, k, c }
    state.current.list.push(spring)
    return spring
  }, [])

  /** Sends a spring to a new target. */
  const to = useCallback((spring: Spring, target: number) => {
    spring.t = target
    if (prefersStill()) { spring.x = target; spring.v = 0; frame.current(); return }
    start()
  }, [start])

  /** Puts a spring on its target without travel. */
  const snap = useCallback((spring: Spring) => { spring.x = spring.t; spring.v = 0 }, [])

  useEffect(() => () => { cancelAnimationFrame(state.current.raf); state.current.raf = 0 }, [])
  return { add, to, snap }
}
