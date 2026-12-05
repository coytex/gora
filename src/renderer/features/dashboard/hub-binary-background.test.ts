import { afterEach, describe, expect, it, vi } from "vitest"
import { mountHubBinaryBackground } from "./hub-binary-background"

function environment(reducedMotion = false) {
  const page = Object.assign(new EventTarget(), { visibilityState: "visible" })
  const motion = Object.assign(new EventTarget(), { matches: reducedMotion })
  const frames = new Map<number, FrameRequestCallback>()
  let nextFrame = 0
  const parent = Object.assign(new EventTarget(), {
    clientWidth: 1200, clientHeight: 720,
    getBoundingClientRect: () => ({ left: 0, top: 0 }),
  })
  const context = {
    setTransform: vi.fn(), clearRect: vi.fn(), fillText: vi.fn(),
    fillStyle: "", globalAlpha: 1, font: "", textBaseline: "",
  }
  const canvas = {
    parentElement: parent, width: 0, height: 0,
    getContext: () => context,
  } as unknown as HTMLCanvasElement
  let intersection: IntersectionObserverCallback = () => {}
  const observers: { disconnect: ReturnType<typeof vi.fn> }[] = []
  vi.stubGlobal("document", page)
  vi.stubGlobal("window", { devicePixelRatio: 3, matchMedia: () => motion })
  vi.stubGlobal("getComputedStyle", () => ({ color: "rgb(20, 20, 20)" }))
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { frames.set(++nextFrame, callback); return nextFrame })
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id))
  vi.stubGlobal("ResizeObserver", class { disconnect = vi.fn(); constructor() { observers.push(this) } observe() {} })
  vi.stubGlobal("IntersectionObserver", class { disconnect = vi.fn(); constructor(callback: IntersectionObserverCallback) { intersection = callback; observers.push(this) } observe() {} })
  vi.stubGlobal("MutationObserver", class { disconnect = vi.fn(); constructor() { observers.push(this) } observe() {} })
  const tick = (now: number) => { const pending = [...frames.values()]; frames.clear(); pending.forEach(callback => callback(now)) }
  return { page, motion, parent, canvas, context, frames, observers, tick, intersect: (visible: boolean) => intersection([{ isIntersecting: visible } as IntersectionObserverEntry], {} as IntersectionObserver) }
}

afterEach(() => vi.unstubAllGlobals())

describe("Hub binary background lifecycle", () => {
  it("caps canvas density, pauses offscreen/hidden and releases all animation resources", () => {
    const env = environment()
    const dispose = mountHubBinaryBackground(env.canvas)
    expect(env.canvas.width).toBe(1800)
    expect(env.canvas.height).toBe(1080)
    env.tick(100)
    expect(env.context.fillText.mock.calls.length).toBeGreaterThan(0)
    expect(env.context.fillText.mock.calls.length).toBeLessThanOrEqual(2000)
    env.intersect(false)
    expect(env.frames.size).toBe(0)
    env.intersect(true)
    expect(env.frames.size).toBe(1)
    env.page.visibilityState = "hidden"
    env.page.dispatchEvent(new Event("visibilitychange"))
    expect(env.frames.size).toBe(0)
    env.page.visibilityState = "visible"
    env.page.dispatchEvent(new Event("visibilitychange"))
    expect(env.frames.size).toBe(1)
    dispose()
    expect(env.frames.size).toBe(0)
    env.observers.forEach(observer => expect(observer.disconnect).toHaveBeenCalledOnce())
    env.parent.dispatchEvent(new Event("pointermove"))
    env.page.dispatchEvent(new Event("visibilitychange"))
    expect(env.frames.size).toBe(0)
  })

  it("draws one static frame for reduced motion and throttles animated drawing to 20fps", () => {
    const env = environment(true)
    const dispose = mountHubBinaryBackground(env.canvas)
    expect(env.context.clearRect).toHaveBeenCalledOnce()
    expect(env.frames.size).toBe(0)
    env.motion.matches = false
    env.motion.dispatchEvent(new Event("change"))
    env.context.clearRect.mockClear()
    env.tick(100)
    env.tick(110)
    env.tick(120)
    env.tick(149)
    env.tick(150)
    expect(env.context.clearRect).toHaveBeenCalledTimes(2)
    env.motion.matches = true
    env.motion.dispatchEvent(new Event("change"))
    expect(env.frames.size).toBe(0)
    dispose()
  })
})
