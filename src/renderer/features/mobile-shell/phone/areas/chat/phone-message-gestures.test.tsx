// @vitest-environment jsdom
import React, { act, createRef } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { initialSnapshot } from "../../phone-model"
import { resetPhoneNav, startPhoneHistory } from "../../phone-nav"
import { refreshViewportClass } from "../../../viewport"
import { findMessageTarget, LONG_PRESS_MS, PhoneMessageGestures } from "./phone-message-gestures"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
vi.mock("../../../../../lib/i18n", () => ({ useT: () => (key: string) => key }))
vi.mock("sonner", () => ({ toast: { success: vi.fn() } }))

const setWidth = (width: number) => { Object.defineProperty(window, "innerWidth", { value: width, configurable: true, writable: true }); refreshViewportClass() }
let host: HTMLDivElement
let root: Root
let stop = () => {}
const forks: string[] = []

function Feed({ container }: { container: React.RefObject<HTMLDivElement | null> }) {
  return (
    <>
      <div ref={container} data-chat-container>
        <div data-user-message-id="u1"><div data-part-type="text" id="user-text">Привет</div></div>
        <div data-assistant-message-id="a1">
          <div data-tool-row id="tool">Читает файл</div>
          <div data-part-type="text" id="answer">Готово</div>
          <div data-message-actions><button id="copy">copy</button></div>
        </div>
      </div>
      <PhoneMessageGestures containerRef={container} onFork={(id) => forks.push(id)} />
    </>
  )
}
const press = (el: Element, x = 10, y = 10) => el.dispatchEvent(new TouchEvent("touchstart", { bubbles: true, touches: [{ clientX: x, clientY: y } as Touch] }))
const sheet = () => document.querySelector<HTMLElement>("[data-phone-sheet]")

beforeEach(() => {
  vi.useFakeTimers()
  forks.length = 0
  window.history.replaceState(null, "", "/")
  resetPhoneNav(initialSnapshot("home"))
  stop = startPhoneHistory()
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove(); stop(); vi.useRealTimers(); setWidth(1280) })
const mount = async (width: number) => { setWidth(width); await act(async () => root.render(<Feed container={createRef<HTMLDivElement>()} />)) }
const hold = async (el: Element, ms = LONG_PRESS_MS + 10) => { await act(async () => { press(el); vi.advanceTimersByTime(ms) }) }

describe("findMessageTarget", () => {
  it("finds the owner's message and an answer with their text, and skips tool rows and controls", async () => {
    await mount(390)
    expect(findMessageTarget(host.querySelector("#user-text"))).toEqual({ kind: "user", id: "u1", text: "Привет" })
    expect(findMessageTarget(host.querySelector("#answer"))).toMatchObject({ kind: "assistant", id: "a1", text: "Готово" })
    expect(findMessageTarget(host.querySelector("#tool"))).toBeNull()
    expect(findMessageTarget(host.querySelector("#copy"))).toBeNull()
  })
})

describe("PhoneMessageGestures", () => {
  it("a long press on an answer opens the actions sheet with copy, select and branch", async () => {
    await mount(390)
    await hold(host.querySelector("#answer")!)
    expect(sheet()).not.toBeNull()
    const labels = Array.from(sheet()!.querySelectorAll(".gora-ps-row")).map((n) => n.textContent)
    expect(labels).toEqual(["phoneChat.msg.copy", "phoneChat.msg.select", "phoneChat.msg.fork"])
    await act(async () => { sheet()!.querySelectorAll<HTMLButtonElement>(".gora-ps-row")[2]!.click() })
    expect(forks).toEqual(["a1"])
  })

  it("the click that follows the finger lifting after a long press is swallowed once", async () => {
    await mount(390)
    const clicks: string[] = []
    host.addEventListener("click", () => clicks.push("click"))
    await hold(host.querySelector("#answer")!)
    await act(async () => { document.dispatchEvent(new TouchEvent("touchend", { bubbles: true })); host.querySelector<HTMLElement>("#answer")!.click() })
    expect(clicks).toEqual([])
    await act(async () => { host.querySelector<HTMLElement>("#answer")!.click() })
    expect(clicks).toEqual(["click"])
  })

  it("an owner message has no branch row", async () => {
    await mount(390)
    await hold(host.querySelector("#user-text")!)
    expect(Array.from(sheet()!.querySelectorAll(".gora-ps-row")).map((n) => n.textContent)).toEqual(["phoneChat.msg.copy", "phoneChat.msg.select"])
  })

  it("a short tap or a moved finger opens nothing, and a tool row never does", async () => {
    await mount(390)
    await hold(host.querySelector("#answer")!, LONG_PRESS_MS - 100)
    expect(sheet()).toBeNull()
    await act(async () => {
      const el = host.querySelector("#answer")!
      press(el)
      el.dispatchEvent(new TouchEvent("touchmove", { bubbles: true, touches: [{ clientX: 10, clientY: 60 } as Touch] }))
      vi.advanceTimersByTime(LONG_PRESS_MS + 10)
    })
    expect(sheet()).toBeNull()
    await hold(host.querySelector("#tool")!)
    expect(sheet()).toBeNull()
  })

  it("does nothing outside the phone gate (tablet and desktop)", async () => {
    await mount(1280)
    await hold(host.querySelector("#answer")!)
    expect(sheet()).toBeNull()
    await mount(900)
    await hold(host.querySelector("#answer")!)
    expect(sheet()).toBeNull()
  })
})
