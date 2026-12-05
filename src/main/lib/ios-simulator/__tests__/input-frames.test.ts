import { describe, expect, it, vi } from "vitest"
import { IosError } from "../errors"
import { createFrameStreamer } from "../frames"
import { mapDevicePoint, SIMULATOR_TITLE_BAR } from "../input"

describe("mapDevicePoint", () => {
  it("maps the screen into the window below the title bar, centred, keeping the aspect", () => {
    // a 400x400 screen in a 800x(400+28) window: scale 1, centred horizontally
    const window = { x: 10, y: 20, width: 800, height: 400 + SIMULATOR_TITLE_BAR }
    expect(mapDevicePoint(window, { width: 400, height: 400 }, { x: 0, y: 0 })).toEqual({ x: 210, y: 20 + SIMULATOR_TITLE_BAR })
    expect(mapDevicePoint(window, { width: 400, height: 400 }, { x: 400, y: 400 })).toEqual({ x: 610, y: 20 + SIMULATOR_TITLE_BAR + 400 })
  })
  it("scales down a tall screen to the window height", () => {
    const window = { x: 0, y: 0, width: 500, height: 428 }
    const mapped = mapDevicePoint(window, { width: 400, height: 800 }, { x: 400, y: 800 })
    expect(mapped.y).toBe(428)
    expect(mapped.x).toBe(250 + 100)
  })
})

describe("frame streamer", () => {
  const harness = (frames: ((hash?: string) => unknown)[]) => {
    let t = 0
    const sleeps: number[] = []
    let index = 0
    const service = { frame: vi.fn(async (_udid: string, ifNot?: string) => { const next = frames[Math.min(index++, frames.length - 1)]!(ifNot); if (next instanceof Error) throw next; return next as never }) }
    const streamer = createFrameStreamer({ service, now: () => t, sleep: async (ms) => { sleeps.push(ms); t += ms; await Promise.resolve() } })
    return { streamer, service, sleeps }
  }
  const changed = (hash: string) => () => ({ changed: true, hash, png: Buffer.from(hash), width: 1, height: 2 })
  const same = (hash: string) => () => ({ changed: false, hash })
  const settle = async () => { for (let i = 0; i < 50; i++) await Promise.resolve() }

  it("sends only changed frames and asks for less often while the screen is still", async () => {
    const { streamer, sleeps, service } = harness([changed("a"), same("a"), same("a"), same("a"), same("a"), same("a"), same("a")])
    const got: string[] = []
    const id = streamer.start("U", { onFrame: (f) => got.push(f.hash), onEnd: () => {} }, { fps: 2 })
    await settle()
    streamer.stop(id)
    expect(got).toEqual(["a"])
    expect(service.frame).toHaveBeenCalledWith("U", "a")
    // starts at 500 ms (2 fps), then backs off once the picture has been still for a while
    expect(sleeps[0]).toBe(500)
    expect(Math.max(...sleeps)).toBeGreaterThan(500)
  })
  it("never goes faster than four frames a second", async () => {
    const { streamer, sleeps } = harness([changed("a"), changed("b"), changed("c")])
    const id = streamer.start("U", { onFrame: () => {}, onEnd: () => {} }, { fps: 60 })
    await settle()
    streamer.stop(id)
    expect(Math.min(...sleeps)).toBeGreaterThanOrEqual(250)
  })
  it("ends at once when the device is gone, and after three failures otherwise", async () => {
    const gone = harness([() => new IosError("NOT_BOOTED")])
    const ended: string[] = []
    gone.streamer.start("U", { onFrame: () => {}, onEnd: (code) => ended.push(code) })
    await settle()
    expect(ended).toEqual(["NOT_BOOTED"])
    const flaky = harness([() => new Error("x")])
    flaky.streamer.start("U", { onFrame: () => {}, onEnd: (code) => ended.push(code) })
    await settle()
    expect(ended).toEqual(["NOT_BOOTED", "IOS_FAILED"])
    expect(flaky.service.frame).toHaveBeenCalledTimes(3)
  })
  it("keeps one stream per device and stops all on request", async () => {
    const { streamer } = harness([changed("a")])
    const first = streamer.start("U", { onFrame: () => {}, onEnd: () => {} })
    const second = streamer.start("U", { onFrame: () => {}, onEnd: () => {} })
    expect(first).not.toBe(second)
    expect(streamer.active()).toBe(1)
    streamer.stopAll()
    expect(streamer.active()).toBe(0)
  })
})

describe("frame stream idle limit", () => {
  it("ends a stream whose picture never changes, so a vanished panel does not poll forever", async () => {
    let t = 0
    const service = { frame: vi.fn(async (_u: string, ifNot?: string) => ({ changed: false as const, hash: ifNot ?? "a" })) }
    const streamer = createFrameStreamer({ service, now: () => t, sleep: async (ms) => { t += ms + 60_000; await Promise.resolve() } })
    const ended: string[] = []
    streamer.start("U", { onFrame: () => {}, onEnd: (code) => ended.push(code) })
    for (let i = 0; i < 200; i++) await Promise.resolve()
    expect(ended).toEqual(["IOS_TIMEOUT"])
    expect(streamer.active()).toBe(0)
  })
})
