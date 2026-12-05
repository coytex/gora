/**
 * Frame pacing for the animated chat backdrop.
 *
 * One frame is one timer (the wait until the next frame is due) followed by one
 * `requestAnimationFrame` (so the draw lands on a display refresh). The old loop
 * asked for an animation frame at every refresh and skipped most of them, which
 * kept the compositor's frame pipeline awake at 60-120 Hz for a 6-30 fps
 * pattern. When `interval` answers null nothing is pending at all: no timer, no
 * animation frame, and the last drawn frame stays on the canvas.
 */

/** No input for this long (and nothing streaming): the backdrop stops. */
export const BACKDROP_IDLE_AFTER_MS = 20_000

/** Fire the timer this much early so the animation frame that follows is the one nearest to the due time. */
const REFRESH_SLACK_MS = 4

export interface FrameIntervalState {
  now: number
  /** Time of the last pointer move over the chat or sent message. */
  lastInput: number
  /** The agent is answering and this level reacts to it. */
  streaming: boolean
  /** A swirl from a sent message is still on screen. */
  swirling: boolean
  /** The level's frame interval in ms; null: a still texture that never animates. */
  frameMs: number | null
  /** False for a chat tab that is kept mounted but not shown. */
  active: boolean
  /** False while another app (or another Gora window) has the focus. */
  windowFocused: boolean
  /** True while the keyboard focus is inside a terminal. */
  terminalFocused: boolean
}

/**
 * Milliseconds between frames right now, or null when the backdrop must not
 * animate: a still level, a hidden tab, an unfocused window, a focused
 * terminal, or 20 s without input while nothing streams or swirls.
 */
export function backdropFrameInterval(state: FrameIntervalState): number | null {
  if (state.frameMs === null || state.frameMs <= 0) return null
  if (!state.active || !state.windowFocused || state.terminalFocused) return null
  if (state.streaming || state.swirling || state.now - state.lastInput < BACKDROP_IDLE_AFTER_MS) return state.frameMs
  return null
}

export interface FrameSchedulerEnv {
  now(): number
  setTimeout(callback: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
  requestAnimationFrame(callback: (now: number) => void): unknown
  cancelAnimationFrame(handle: unknown): void
}

// Looked up at call time: tests replace the globals after this module loads.
const browserEnv: FrameSchedulerEnv = {
  now: () => performance.now(),
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  requestAnimationFrame: (callback) => requestAnimationFrame(callback),
  cancelAnimationFrame: (handle) => cancelAnimationFrame(handle as number),
}

export interface FrameScheduler {
  /** Call when anything `interval` reads has changed: starts the loop if a frame is allowed now, drops what is pending if not. */
  sync(): void
  /** Drop whatever is pending. */
  stop(): void
  /** True while a timer or an animation frame is pending. */
  readonly pending: boolean
}

export function createFrameScheduler(options: {
  /** Milliseconds between frames at `now`, or null to stop. Asked before every frame. */
  interval(now: number): number | null
  /** Draw one frame; `dt` is the seconds since the previous frame (1/30 for the first after a stop, at most 0.1). */
  frame(now: number, dt: number): void
  env?: FrameSchedulerEnv
}): FrameScheduler {
  const env = options.env ?? browserEnv
  let timer: unknown = null
  let raf: unknown = null
  let waiting = false
  let last = Number.NEGATIVE_INFINITY
  let previous = 0

  const onFrame = (now: number) => {
    raf = null
    waiting = false
    const every = options.interval(now)
    if (every === null) { previous = 0; return }
    const dt = previous ? Math.min(0.1, (now - previous) / 1000) : 1 / 30
    previous = now
    last = now
    options.frame(now, dt)
    arm(every)
  }
  const arm = (every: number) => {
    waiting = true
    timer = env.setTimeout(() => {
      timer = null
      raf = env.requestAnimationFrame(onFrame)
    }, Math.max(0, every - (env.now() - last) - REFRESH_SLACK_MS))
  }

  const stop = () => {
    if (timer !== null) env.clearTimeout(timer)
    if (raf !== null) env.cancelAnimationFrame(raf)
    timer = null
    raf = null
    waiting = false
    previous = 0
  }

  return {
    sync() {
      const every = options.interval(env.now())
      if (every === null) stop()
      else if (!waiting) arm(every)
    },
    stop,
    get pending() { return waiting },
  }
}
