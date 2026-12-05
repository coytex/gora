// @vitest-environment jsdom
import { act, useRef } from "react"
import { createRoot, type Root } from "react-dom/client"
import { createStore, Provider } from "jotai"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { chatBackdropAtom, chatBackdropIntensityAtom } from "../../../lib/atoms"
import { ChatBackdrop, rippleChatBackdrop } from "./chat-backdrop"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
let reduced = false
const raf = vi.fn((_cb: FrameRequestCallback) => 1)

beforeEach(() => {
  localStorage.clear()
  reduced = false
  raf.mockClear()
  vi.stubGlobal("requestAnimationFrame", raf)
  vi.stubGlobal("cancelAnimationFrame", vi.fn())
  window.matchMedia = ((query: string) => ({
    matches: query.includes("reduced-motion") ? reduced : false,
    media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
})
afterEach(async () => {
  vi.useRealTimers()
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ""
  vi.unstubAllGlobals()
})

function Chat({ active, streaming }: { active?: boolean; streaming?: boolean }) {
  const target = useRef<HTMLDivElement>(null)
  return (
    <div data-testid="column" style={{ position: "relative" }}>
      <ChatBackdrop target={target} active={active} streaming={streaming} />
      <div ref={target} data-testid="messages" style={{ position: "relative" }}>сообщения</div>
    </div>
  )
}

async function mount(mode?: "binary" | "relief" | "dots" | "none", options: { intensity?: "quiet" | "normal" | "bright"; active?: boolean; streaming?: boolean } = {}) {
  const store = createStore()
  if (mode) store.set(chatBackdropAtom, mode)
  if (options.intensity) store.set(chatBackdropIntensityAtom, options.intensity)
  root = createRoot(document.body.appendChild(document.createElement("div")))
  const render = (props: { active?: boolean; streaming?: boolean }) =>
    act(async () => root!.render(<Provider store={store}><Chat {...props} /></Provider>))
  await render({ active: options.active, streaming: options.streaming })
  return Object.assign(store, { rerender: render })
}

/**
 * «Двоичный код» paces itself with a timer and then one animation frame: run the
 * clock for `ms`, answering every animation frame request 16 ms later, and
 * return how many frames were requested.
 */
function runFrames(ms: number): number {
  const before = raf.mock.calls.length
  let served = before
  act(() => {
    for (let elapsed = 0; elapsed < ms; elapsed += 16) {
      vi.advanceTimersByTime(16)
      for (; served < raf.mock.calls.length; served += 1) raf.mock.calls[served]![0](performance.now())
    }
  })
  return raf.mock.calls.length - before
}

const canvas = () => document.querySelector<HTMLCanvasElement>("canvas[data-chat-backdrop]")
const move = () => act(() => {
  document.querySelector("[data-testid=column]")!.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, clientX: 0, clientY: 0 }))
})

describe("ChatBackdrop", () => {
  it("draws «Рельеф» under the messages, without pointer events or layout", async () => {
    await mount("relief")
    const el = canvas()!
    expect(el).not.toBeNull()
    expect(el.dataset.chatBackdrop).toBe("relief")
    expect(el.getAttribute("aria-hidden")).toBe("true")
    expect(el.className).toContain("pointer-events-none")
    expect(el.className).toContain("absolute")
    // An earlier sibling: the positioned messages paint over it
    expect(el.nextElementSibling?.getAttribute("data-testid")).toBe("messages")
    expect(el.dataset.motion).toBe("live")
  })

  it("«Точки» and «Без фона» follow the setting", async () => {
    const store = await mount("dots")
    expect(canvas()?.dataset.chatBackdrop).toBe("dots")
    await act(async () => store.set(chatBackdropAtom, "none"))
    expect(canvas()).toBeNull()
    await act(async () => store.set(chatBackdropAtom, "relief"))
    expect(canvas()?.dataset.chatBackdrop).toBe("relief")
  })

  it("is idle until something happens: the cursor and a sent message wake it", async () => {
    await mount("relief")
    expect(raf).not.toHaveBeenCalled()
    move()
    expect(raf).toHaveBeenCalledTimes(1)
    raf.mockClear()
    // Pending frame: a ripple joins it instead of asking for another
    act(() => rippleChatBackdrop())
    expect(raf).not.toHaveBeenCalled()
  })

  it("with reduced motion it stays a static pattern: no frames for the cursor or a ripple", async () => {
    reduced = true
    await mount("relief")
    expect(canvas()!.dataset.motion).toBe("static")
    move()
    act(() => rippleChatBackdrop())
    expect(raf).not.toHaveBeenCalled()
  })

  it("does not animate while the window is hidden", async () => {
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true)
    await mount("relief")
    expect(canvas()!.dataset.motion).toBe("static")
    move()
    expect(raf).not.toHaveBeenCalled()
    hidden.mockRestore()
  })

  it("«Двоичный код» is the default at «Тихо»: one canvas under the messages that moves slowly, then stops", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] })
    await mount()
    const el = canvas()!
    expect(el.dataset.chatBackdrop).toBe("binary")
    expect(el.className).toContain("pointer-events-none")
    expect(el.nextElementSibling?.getAttribute("data-testid")).toBe("messages")
    expect(el.dataset.intensity).toBe("quiet")
    expect(el.dataset.motion).toBe("live")
    move()
    act(() => rippleChatBackdrop())
    const firstSecond = runFrames(1_000)
    expect(firstSecond).toBeGreaterThanOrEqual(5)
    expect(firstSecond).toBeLessThanOrEqual(10)
    runFrames(20_000)
    expect(runFrames(60_000)).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it("«Ярко» flows after input at about 30 fps, then stops completely after 20 s without input", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] })
    await mount("binary", { intensity: "bright" })
    expect(canvas()!.dataset.motion).toBe("live")
    // The old loop asked for an animation frame at every display refresh (60 a second)
    const firstSecond = runFrames(1_000)
    expect(firstSecond).toBeGreaterThan(20)
    expect(firstSecond).toBeLessThanOrEqual(32)
    runFrames(20_000)
    expect(runFrames(60_000)).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
    // The cursor wakes it again
    move()
    expect(runFrames(1_000)).toBeGreaterThan(20)
  })

  it("«Ярко» keeps flowing while the agent answers and stops once it is done", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] })
    const store = await mount("binary", { intensity: "bright", streaming: true })
    runFrames(30_000)
    expect(runFrames(1_000)).toBeGreaterThan(20)
    await store.rerender({ streaming: false })
    runFrames(1_000)
    expect(runFrames(10_000)).toBe(0)
  })

  it("does not run in a chat tab that is mounted but not shown", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] })
    const store = await mount("binary", { intensity: "bright", active: false, streaming: true })
    move()
    expect(runFrames(5_000)).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
    await store.rerender({ active: true, streaming: true })
    expect(runFrames(1_000)).toBeGreaterThan(20)
    await store.rerender({ active: false, streaming: true })
    expect(runFrames(5_000)).toBe(0)
  })

  it("pauses while the window is not focused (main reports blur and focus)", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] })
    let report: (focused: boolean) => void = () => {}
    const off = vi.fn()
    vi.stubGlobal("desktopApi", { onFocusChange: (callback: (focused: boolean) => void) => { report = callback; return off } })
    await mount("binary", { intensity: "bright", streaming: true })
    expect(runFrames(1_000)).toBeGreaterThan(20)
    act(() => report(false))
    expect(runFrames(5_000)).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
    act(() => report(true))
    expect(runFrames(1_000)).toBeGreaterThan(20)
    await act(async () => root?.unmount())
    root = null
    expect(off).toHaveBeenCalledTimes(1)
  })

  it("pauses while the keyboard focus is in the terminal", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] })
    await mount("binary", { intensity: "bright", streaming: true })
    const terminal = document.body.appendChild(document.createElement("div"))
    terminal.className = "terminal xterm"
    const input = terminal.appendChild(document.createElement("textarea"))
    const composer = document.body.appendChild(document.createElement("textarea"))
    expect(runFrames(1_000)).toBeGreaterThan(20)
    act(() => input.focus())
    expect(runFrames(5_000)).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
    act(() => composer.focus())
    expect(runFrames(1_000)).toBeGreaterThan(20)
    act(() => input.focus())
    act(() => input.blur())
    expect(runFrames(1_000)).toBeGreaterThan(20)
  })

  it("follows «Заметность»", async () => {
    const store = await mount("binary")
    expect(canvas()!.dataset.intensity).toBe("quiet")
    await act(async () => store.set(chatBackdropIntensityAtom, "bright"))
    expect(canvas()!.dataset.intensity).toBe("bright")
  })

  it("switches between «Двоичный код» and the other modes", async () => {
    const store = await mount("binary")
    expect(canvas()?.dataset.chatBackdrop).toBe("binary")
    await act(async () => store.set(chatBackdropAtom, "relief"))
    expect(canvas()?.dataset.chatBackdrop).toBe("relief")
    await act(async () => store.set(chatBackdropAtom, "none"))
    expect(canvas()).toBeNull()
    await act(async () => store.set(chatBackdropAtom, "binary"))
    expect(canvas()?.dataset.chatBackdrop).toBe("binary")
  })

  it("«Двоичный код» with reduced motion is a still snapshot: no frames at all", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] })
    reduced = true
    await mount("binary", { intensity: "bright" })
    expect(canvas()!.dataset.motion).toBe("static")
    move()
    act(() => rippleChatBackdrop())
    expect(runFrames(5_000)).toBe(0)
  })

  it("«Двоичный код» pauses while the window is hidden and on battery", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] })
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true)
    await mount("binary", { intensity: "bright" })
    expect(canvas()!.dataset.motion).toBe("static")
    expect(runFrames(5_000)).toBe(0)
    hidden.mockRestore()
    await act(async () => root?.unmount())
    root = null
    document.body.innerHTML = ""

    const battery = Object.assign(new EventTarget(), { charging: false })
    ;(navigator as Navigator & { getBattery?: unknown }).getBattery = () => Promise.resolve(battery)
    try {
      await mount("binary", { intensity: "bright" })
      await act(async () => { await Promise.resolve() })
      expect(canvas()!.dataset.motion).toBe("static")
      raf.mockClear()
      move()
      expect(runFrames(5_000)).toBe(0)
      // Plugged in again: it flows again
      battery.charging = true
      act(() => { battery.dispatchEvent(new Event("chargingchange")) })
      expect(canvas()!.dataset.motion).toBe("live")
      move()
      expect(runFrames(1_000)).toBeGreaterThan(20)
    } finally {
      delete (navigator as Navigator & { getBattery?: unknown }).getBattery
    }
  })
})
