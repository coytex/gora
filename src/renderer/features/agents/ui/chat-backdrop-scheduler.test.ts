import { describe, expect, it } from "vitest"
import { BINARY_PRESETS } from "./chat-backdrop-binary"
import { BACKDROP_IDLE_AFTER_MS, backdropFrameInterval, createFrameScheduler, type FrameIntervalState, type FrameSchedulerEnv } from "./chat-backdrop-scheduler"

/** A display refreshing at 60 Hz with a simulated clock: timers fire on time, animation frames on the next refresh. */
function createDisplay(refreshMs = 1000 / 60) {
  let now = 0
  let nextId = 1
  const timers = new Map<number, { at: number; callback: () => void }>()
  const frames = new Map<number, (now: number) => void>()
  const counts = { timers: 0, animationFrames: 0 }
  const env: FrameSchedulerEnv = {
    now: () => now,
    setTimeout: (callback, ms) => { counts.timers += 1; const id = nextId++; timers.set(id, { at: now + Math.max(0, ms), callback }); return id },
    clearTimeout: (handle) => { timers.delete(handle as number) },
    requestAnimationFrame: (callback) => { counts.animationFrames += 1; const id = nextId++; frames.set(id, callback); return id },
    cancelAnimationFrame: (handle) => { frames.delete(handle as number) },
  }
  const nextRefresh = () => (Math.floor(now / refreshMs + 1e-9) + 1) * refreshMs
  /** Run everything that is due up to `until` (ms on the simulated clock). */
  const runUntil = (until: number) => {
    for (;;) {
      const timer = [...timers.entries()].sort((a, b) => a[1].at - b[1].at)[0]
      const refresh = frames.size > 0 ? nextRefresh() : Number.POSITIVE_INFINITY
      const timerAt = timer ? timer[1].at : Number.POSITIVE_INFINITY
      const at = Math.min(timerAt, refresh)
      if (at > until) break
      now = Math.max(now, at)
      if (timerAt <= refresh && timer) { timers.delete(timer[0]); timer[1].callback(); continue }
      const due = [...frames.entries()]
      frames.clear()
      for (const [, callback] of due) callback(now)
    }
    now = until
  }
  return { env, counts, runUntil, get now() { return now }, get pending() { return timers.size + frames.size } }
}

/** The view's wiring in miniature: the state the scheduler reads, and a frame counter. */
function createBackdrop(level: keyof typeof BINARY_PRESETS, overrides: Partial<FrameIntervalState> = {}) {
  const display = createDisplay()
  const state: FrameIntervalState = {
    now: 0, lastInput: 0, streaming: false, swirling: false, frameMs: BINARY_PRESETS[level].frameMs,
    active: true, windowFocused: true, terminalFocused: false, ...overrides,
  }
  let frames = 0
  const deltas: number[] = []
  const scheduler = createFrameScheduler({
    interval: (now) => backdropFrameInterval({ ...state, now }),
    frame: (_now, dt) => { frames += 1; deltas.push(dt) },
    env: display.env,
  })
  /** Frames drawn while the simulated clock runs for `ms`. */
  const run = (ms: number) => {
    const before = frames
    display.runUntil(display.now + ms)
    return frames - before
  }
  return { display, state, scheduler, run, deltas, get frames() { return frames } }
}

describe("backdropFrameInterval: when the backdrop may draw", () => {
  const base: FrameIntervalState = { now: 100_000, lastInput: 99_000, streaming: false, swirling: false, frameMs: 33, active: true, windowFocused: true, terminalFocused: false }

  it("runs at the level's rate shortly after input, while the agent answers and while a swirl is on screen", () => {
    expect(backdropFrameInterval(base)).toBe(33)
    expect(backdropFrameInterval({ ...base, lastInput: 0, streaming: true })).toBe(33)
    expect(backdropFrameInterval({ ...base, lastInput: 0, swirling: true })).toBe(33)
    expect(backdropFrameInterval({ ...base, frameMs: 40 })).toBe(40)
  })

  it("stops after 20 s without input when nothing streams", () => {
    expect(backdropFrameInterval({ ...base, lastInput: base.now - BACKDROP_IDLE_AFTER_MS + 1 })).toBe(33)
    expect(backdropFrameInterval({ ...base, lastInput: base.now - BACKDROP_IDLE_AFTER_MS })).toBeNull()
    expect(backdropFrameInterval({ ...base, lastInput: 0 })).toBeNull()
  })

  it("never runs in a hidden tab, an unfocused window, with the terminal focused, or on a still level", () => {
    expect(backdropFrameInterval({ ...base, active: false, streaming: true })).toBeNull()
    expect(backdropFrameInterval({ ...base, windowFocused: false, streaming: true })).toBeNull()
    expect(backdropFrameInterval({ ...base, terminalFocused: true, streaming: true })).toBeNull()
    expect(backdropFrameInterval({ ...base, frameMs: null, streaming: true, swirling: true })).toBeNull()
  })

  it("«Тихо», the lowest level, is slow (6-10 fps); «Обычно» and «Ярко» have a frame rate of at most 30 fps", () => {
    expect(BINARY_PRESETS.quiet.frameMs).toBeGreaterThanOrEqual(100)
    expect(BINARY_PRESETS.quiet.frameMs).toBeLessThanOrEqual(167)
    expect(BINARY_PRESETS.normal.frameMs).toBeGreaterThanOrEqual(BINARY_PRESETS.bright.frameMs!)
    expect(BINARY_PRESETS.bright.frameMs).toBeGreaterThanOrEqual(33)
  })
})

describe("frames over simulated time", () => {
  it("right after input «Ярко» draws 30 fps with one animation frame request per drawn frame", () => {
    const b = createBackdrop("bright")
    b.scheduler.sync()
    const drawn = b.run(10_000)
    // 33 ms on a 60 Hz display is every second refresh
    expect(drawn).toBeGreaterThanOrEqual(295)
    expect(drawn).toBeLessThanOrEqual(301)
    // The old loop asked for an animation frame at every refresh: 600 in 10 s
    expect(b.display.counts.animationFrames - drawn).toBeGreaterThanOrEqual(0)
    expect(b.display.counts.animationFrames - drawn).toBeLessThanOrEqual(1)
    expect(b.display.counts.timers).toBe(drawn + 1)
    // Steady steps: the first after a stop is 1/30 s, the rest follow the clock
    expect(b.deltas[0]).toBeCloseTo(1 / 30, 5)
    expect(Math.max(...b.deltas.slice(1))).toBeLessThan(0.04)
  })

  it("«Обычно» draws no more than 25 fps", () => {
    const b = createBackdrop("normal")
    b.scheduler.sync()
    const drawn = b.run(10_000)
    expect(drawn).toBeGreaterThan(190)
    expect(drawn).toBeLessThanOrEqual(251)
  })

  it("stops completely 20 s after the last input: no frames, no timers, no animation frames", () => {
    const b = createBackdrop("bright")
    b.scheduler.sync()
    expect(b.run(BACKDROP_IDLE_AFTER_MS + 500)).toBeGreaterThan(550)
    const requested = { ...b.display.counts }
    expect(b.display.pending).toBe(0)
    expect(b.scheduler.pending).toBe(false)
    expect(b.run(10 * 60_000)).toBe(0)
    expect(b.display.counts).toEqual(requested)
  })

  it("new input wakes it for another 20 s", () => {
    const b = createBackdrop("bright")
    b.scheduler.sync()
    b.run(60_000)
    expect(b.run(1_000)).toBe(0)
    b.state.lastInput = b.display.now
    b.scheduler.sync()
    expect(b.run(1_000)).toBeGreaterThan(25)
    expect(b.run(BACKDROP_IDLE_AFTER_MS)).toBeGreaterThan(500)
    expect(b.run(60_000)).toBe(0)
    // The first frame after the pause does not jump: it advances 1/30 s, not a minute
    expect(Math.max(...b.deltas)).toBeLessThanOrEqual(0.1)
  })

  it("keeps running while the agent answers, then stops", () => {
    const b = createBackdrop("bright", { streaming: true })
    b.scheduler.sync()
    expect(b.run(60_000)).toBeGreaterThan(1_750)
    b.state.streaming = false
    b.scheduler.sync()
    expect(b.run(60_000)).toBe(0)
    expect(b.display.pending).toBe(0)
  })

  it("a hidden tab draws nothing, even while its agent answers", () => {
    const b = createBackdrop("bright", { active: false, streaming: true })
    b.scheduler.sync()
    expect(b.run(60_000)).toBe(0)
    expect(b.display.counts).toEqual({ timers: 0, animationFrames: 0 })
    // Shown again: it runs
    b.state.active = true
    b.scheduler.sync()
    expect(b.run(1_000)).toBeGreaterThan(25)
  })

  it("pauses at once when the window loses focus and resumes when it is back", () => {
    const b = createBackdrop("bright", { streaming: true })
    b.scheduler.sync()
    expect(b.run(1_000)).toBeGreaterThan(25)
    b.state.windowFocused = false
    b.scheduler.sync()
    expect(b.display.pending).toBe(0)
    expect(b.run(60_000)).toBe(0)
    b.state.windowFocused = true
    b.scheduler.sync()
    expect(b.run(1_000)).toBeGreaterThan(25)
  })

  it("pauses while the terminal has the focus", () => {
    const b = createBackdrop("bright", { streaming: true })
    b.scheduler.sync()
    b.run(1_000)
    b.state.terminalFocused = true
    b.scheduler.sync()
    expect(b.display.pending).toBe(0)
    expect(b.run(60_000)).toBe(0)
    b.state.terminalFocused = false
    b.scheduler.sync()
    expect(b.run(1_000)).toBeGreaterThan(25)
  })

  it("«Тихо» draws slowly (6-10 fps) after input, then stops by the same rules as the other levels", () => {
    const b = createBackdrop("quiet")
    b.scheduler.sync()
    const drawn = b.run(10_000)
    expect(drawn).toBeGreaterThanOrEqual(60)
    expect(drawn).toBeLessThanOrEqual(101)
    expect(b.run(BACKDROP_IDLE_AFTER_MS)).toBeGreaterThan(60)
    expect(b.run(60_000)).toBe(0)
    expect(b.display.pending).toBe(0)
    expect(b.scheduler.pending).toBe(false)
    // New input wakes it again
    b.state.lastInput = b.display.now
    b.scheduler.sync()
    expect(b.run(1_000)).toBeGreaterThanOrEqual(6)
  })

  it("«Тихо» obeys the blur, hidden-tab and terminal-focus stops", () => {
    for (const stop of [{ windowFocused: false }, { active: false }, { terminalFocused: true }] as const) {
      const b = createBackdrop("quiet", { ...stop, streaming: true, swirling: true })
      b.scheduler.sync()
      expect(b.run(60_000)).toBe(0)
      expect(b.display.counts).toEqual({ timers: 0, animationFrames: 0 })
    }
  })

  it("a level without a frame rate (frameMs null) never asks for a frame", () => {
    const b = createBackdrop("quiet", { frameMs: null, streaming: true, swirling: true })
    b.scheduler.sync()
    expect(b.run(60_000)).toBe(0)
    expect(b.display.counts).toEqual({ timers: 0, animationFrames: 0 })
  })

  it("a state change without sync still stops at the next frame, and stop() drops what is pending", () => {
    const b = createBackdrop("bright", { streaming: true })
    b.scheduler.sync()
    b.run(1_000)
    b.state.active = false
    expect(b.run(1_000)).toBe(0)
    expect(b.display.pending).toBe(0)
    b.state.active = true
    b.scheduler.sync()
    expect(b.scheduler.pending).toBe(true)
    b.scheduler.stop()
    expect(b.display.pending).toBe(0)
    expect(b.run(1_000)).toBe(0)
  })
})
