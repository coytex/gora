/**
 * A stand-in for `motion/react` in jsdom tests: every `motion.<tag>` is the plain tag (animation props dropped),
 * AnimatePresence renders its children at once (no exit wait), and `useReducedMotion` reads `motionDouble.reduced`.
 * Use it as `vi.mock("motion/react", () => import("../../lib/__tests__/motion-test-double").then((m) => m.motionModule))`.
 */
import { Fragment, createElement, forwardRef, type ReactNode } from "react"

export const motionDouble = { reduced: false }

const DROPPED = new Set(["initial", "animate", "exit", "transition", "variants", "custom", "layout", "layoutId", "whileHover", "whileTap", "whileFocus", "whileInView", "onAnimationComplete"])

const cache = new Map<string, unknown>()
const motion = new Proxy({}, {
  get(_target, tag: string) {
    if (!cache.has(tag)) {
      cache.set(tag, forwardRef<unknown, Record<string, unknown>>((props, ref) => {
        const rest: Record<string, unknown> = {}
        for (const [key, value] of Object.entries(props)) if (!DROPPED.has(key)) rest[key] = value
        return createElement(tag, { ...rest, ref })
      }))
    }
    return cache.get(tag)
  },
})

export const motionModule = {
  motion,
  AnimatePresence: ({ children }: { children?: ReactNode }) => createElement(Fragment, null, children),
  useReducedMotion: () => motionDouble.reduced,
  useIsPresent: () => true,
}
