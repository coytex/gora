// @vitest-environment jsdom
import React, { act, useState } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { appStore } from "../../../lib/jotai-store"
import { initialSnapshot } from "./phone-model"
import { phoneNavAtom, resetPhoneNav, startPhoneHistory } from "./phone-nav"
import { PhoneSheet } from "./phone-sheet"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
vi.mock("../../../lib/i18n", () => ({ useT: () => (key: string) => key }))

const settle = () => act(async () => { await new Promise<void>((resolve) => setTimeout(resolve, 20)) })
let host: HTMLDivElement
let root: Root
let stop = () => {}
let setOpenFromOutside: (open: boolean) => void = () => {}

function Harness({ onChange }: { onChange?: (open: boolean) => void }) {
  const [open, setOpen] = useState(false)
  setOpenFromOutside = setOpen
  return (
    <div>
      <button id="opener" onClick={() => setOpen(true)}>open</button>
      <PhoneSheet open={open} onOpenChange={(value) => { setOpen(value); onChange?.(value) }} title="Menu">
        <button id="first">one</button>
        <button id="last">two</button>
      </PhoneSheet>
    </div>
  )
}
const sheet = () => document.querySelector<HTMLElement>("[data-phone-sheet]")
const sheets = () => appStore.get(phoneNavAtom).sheets

beforeEach(() => {
  window.history.replaceState(null, "", "/")
  resetPhoneNav(initialSnapshot("home"))
  stop = startPhoneHistory()
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove(); stop() })
const mount = (node: React.ReactNode) => act(async () => root.render(node))
const open = async () => { await act(async () => host.querySelector<HTMLButtonElement>("#opener")!.click()); await settle() }

describe("PhoneSheet", () => {
  it("opens as a dialog with a drag handle and one history entry", async () => {
    await mount(<Harness />)
    expect(sheet()).toBeNull()
    await open()
    expect(sheet()?.getAttribute("role")).toBe("dialog")
    expect(sheet()?.getAttribute("aria-modal")).toBe("true")
    expect(sheet()?.querySelector(".gora-ps-grab")).not.toBeNull()
    expect(sheets()).toBe(1)
  })

  it("system Back closes it", async () => {
    const changes: boolean[] = []
    await mount(<Harness onChange={(v) => changes.push(v)} />)
    await open()
    await act(async () => { window.history.back() }); await settle()
    expect(sheet()).toBeNull()
    expect(sheets()).toBe(0)
    expect(changes).toEqual([false])
  })

  it("✕, the scrim and Escape close it through history", async () => {
    await mount(<Harness />)
    await open()
    await act(async () => document.querySelector<HTMLButtonElement>(".gora-ps-close")!.click()); await settle()
    expect(sheet()).toBeNull()
    expect(sheets()).toBe(0)
    await open()
    await act(async () => document.querySelector<HTMLElement>(".gora-ps-scrim")!.click()); await settle()
    expect(sheet()).toBeNull()
    await open()
    await act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })) }); await settle()
    expect(sheet()).toBeNull()
    expect(sheets()).toBe(0)
  })

  it("closing from the parent removes the history entry as well", async () => {
    await mount(<Harness />)
    await open()
    await act(async () => setOpenFromOutside(false)); await settle()
    expect(sheet()).toBeNull()
    expect(sheets()).toBe(0)
  })

  it("moves focus in, keeps Tab inside and gives focus back", async () => {
    await mount(<Harness />)
    const opener = host.querySelector<HTMLButtonElement>("#opener")!
    opener.focus()
    await open()
    expect(document.activeElement?.className).toContain("gora-ps-close")
    const last = document.querySelector<HTMLElement>("#last")!
    last.focus()
    const tab = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true })
    document.dispatchEvent(tab)
    expect(tab.defaultPrevented).toBe(true)
    expect(document.activeElement?.className).toContain("gora-ps-close")
    await act(async () => document.querySelector<HTMLButtonElement>(".gora-ps-close")!.click()); await settle()
    expect(document.activeElement).toBe(opener)
  })

  it("a swipe down on the handle closes it; a short drag springs back", async () => {
    await mount(<Harness />)
    await open()
    const grab = document.querySelector<HTMLElement>(".gora-ps-top")!
    const fire = (type: string, y: number) => act(async () => { grab.dispatchEvent(new MouseEvent(type, { bubbles: true, clientY: y })) })
    await fire("pointerdown", 100); await fire("pointermove", 120); await fire("pointerup", 120)
    expect(sheet()).not.toBeNull()
    expect(sheet()!.style.transform).toBe("")
    await fire("pointerdown", 100); await fire("pointermove", 260); await fire("pointerup", 260); await settle()
    expect(sheet()).toBeNull()
    expect(sheets()).toBe(0)
  })

  it("two sheets stack and Back closes the top one first", async () => {
    function Two() {
      const [a, setA] = useState(true)
      const [b, setB] = useState(true)
      return <><PhoneSheet open={a} onOpenChange={setA} label="a"><i id="a" /></PhoneSheet><PhoneSheet open={b} onOpenChange={setB} label="b"><i id="b" /></PhoneSheet></>
    }
    await mount(<Two />)
    await settle()
    expect(sheets()).toBe(2)
    await act(async () => { window.history.back() }); await settle()
    expect(document.querySelector("#b")).toBeNull()
    expect(document.querySelector("#a")).not.toBeNull()
    expect(sheets()).toBe(1)
  })
})
