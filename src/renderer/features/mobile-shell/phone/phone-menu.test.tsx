// @vitest-environment jsdom
import React, { act, useState } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../../../components/ui/dropdown-menu"
import { appStore } from "../../../lib/jotai-store"
import { refreshViewportClass } from "../viewport"
import { initialSnapshot } from "./phone-model"
import { phoneNavAtom, resetPhoneNav, startPhoneHistory } from "./phone-nav"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
vi.mock("../../../lib/i18n", () => ({ useT: () => (key: string) => key }))
class RO { observe() {} unobserve() {} disconnect() {} }
;(globalThis as { ResizeObserver?: unknown }).ResizeObserver = RO

const settle = () => act(async () => { await new Promise<void>((resolve) => setTimeout(resolve, 30)) })
const setWidth = (width: number) => { Object.defineProperty(window, "innerWidth", { value: width, configurable: true, writable: true }); refreshViewportClass() }
let host: HTMLDivElement
let root: Root
let stop = () => {}
let closed = 0

function Menu() {
  const [open, setOpen] = useState(true)
  return (
    <DropdownMenu open={open} onOpenChange={(v) => { setOpen(v); if (!v) closed += 1 }}>
      <DropdownMenuTrigger asChild><button id="trigger">menu</button></DropdownMenuTrigger>
      <DropdownMenuContent><DropdownMenuItem>one</DropdownMenuItem></DropdownMenuContent>
    </DropdownMenu>
  )
}
const content = () => document.querySelector<HTMLElement>('[data-dropdown="true"]')

beforeEach(() => {
  closed = 0
  window.history.replaceState(null, "", "/")
  resetPhoneNav(initialSnapshot("home"))
  stop = startPhoneHistory()
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove(); stop(); setWidth(1024) })

describe("Radix menus as phone sheets (usePhoneMenuProps + PhoneMenuChrome)", () => {
  it("on a phone the menu is a sheet: marked, with a grabber, one history entry, and Back closes it", async () => {
    setWidth(390)
    await act(async () => root.render(<Menu />)); await settle()
    expect(content()?.hasAttribute("data-phone-menu")).toBe(true)
    expect(content()?.querySelector(".gora-ps-grab")).not.toBeNull()
    expect(appStore.get(phoneNavAtom).sheets).toBe(1)
    await act(async () => { window.history.back() }); await settle()
    expect(content()).toBeNull()
    expect(closed).toBe(1)
    expect(appStore.get(phoneNavAtom).sheets).toBe(0)
  })

  it("off the phone the menu is untouched: no mark, no grabber, no history entry", async () => {
    setWidth(1280)
    await act(async () => root.render(<Menu />)); await settle()
    expect(content()).not.toBeNull()
    expect(content()?.hasAttribute("data-phone-menu")).toBe(false)
    expect(content()?.querySelector(".gora-ps-grab")).toBeNull()
    expect(appStore.get(phoneNavAtom).sheets).toBe(0)
  })

  it("a closed menu claims nothing (the content wrapper runs even while closed)", async () => {
    setWidth(390)
    function Closed() {
      return <DropdownMenu open={false}><DropdownMenuTrigger asChild><button>m</button></DropdownMenuTrigger><DropdownMenuContent><DropdownMenuItem>x</DropdownMenuItem></DropdownMenuContent></DropdownMenu>
    }
    await act(async () => root.render(<Closed />)); await settle()
    expect(appStore.get(phoneNavAtom).sheets).toBe(0)
  })
})
