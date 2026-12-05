// @vitest-environment jsdom
import React, { act, useState } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { AlertDialog, AlertDialogContent, AlertDialogTitle } from "../../../components/ui/alert-dialog"
import { Dialog, DialogContent, DialogTitle } from "../../../components/ui/dialog"
import { Popover, PopoverContent, PopoverTrigger } from "../../../components/ui/popover"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../../components/ui/select"
import { appStore } from "../../../lib/jotai-store"
import { refreshViewportClass } from "../viewport"
import { initialSnapshot } from "./phone-model"
import { phoneNavAtom, resetPhoneNav, startPhoneHistory } from "./phone-nav"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
vi.mock("../../../lib/i18n", () => ({ useT: () => (key: string) => key }))
class RO { observe() {} unobserve() {} disconnect() {} }
;(globalThis as { ResizeObserver?: unknown }).ResizeObserver = RO
;(Element.prototype as { scrollIntoView?: unknown }).scrollIntoView = () => {}
;(Element.prototype as { hasPointerCapture?: unknown }).hasPointerCapture = () => false

const settle = () => act(async () => { await new Promise<void>((resolve) => setTimeout(resolve, 30)) })
const setWidth = (width: number) => { Object.defineProperty(window, "innerWidth", { value: width, configurable: true, writable: true }); refreshViewportClass() }
let host: HTMLDivElement
let root: Root
let stop = () => {}
let closed = 0

beforeEach(() => {
  closed = 0
  window.history.replaceState(null, "", "/")
  resetPhoneNav(initialSnapshot("home"))
  stop = startPhoneHistory()
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove(); stop(); setWidth(1024) })

const forms: Array<[string, () => React.ReactElement, string]> = [
  ["Dialog", () => <Dialog open onOpenChange={(v) => { if (!v) closed += 1 }}><DialogContent><DialogTitle>t</DialogTitle>body</DialogContent></Dialog>, '[role="dialog"]'],
  ["AlertDialog", () => <AlertDialog open onOpenChange={(v) => { if (!v) closed += 1 }}><AlertDialogContent><AlertDialogTitle>t</AlertDialogTitle>body</AlertDialogContent></AlertDialog>, '[role="alertdialog"]'],
  ["Popover", () => <Popover open onOpenChange={(v) => { if (!v) closed += 1 }}><PopoverTrigger asChild><button>p</button></PopoverTrigger><PopoverContent>body</PopoverContent></Popover>, '[data-popover="true"]'],
  ["Select", () => <Select open onOpenChange={(v) => { if (!v) closed += 1 }}><SelectTrigger><SelectValue placeholder="x" /></SelectTrigger><SelectContent><SelectItem value="a">A</SelectItem></SelectContent></Select>, '[role="listbox"]'],
]

describe.each(forms)("%s as a phone sheet", (_name, make, selector) => {
  it("on a phone it is marked, has a grabber, owns one history entry, and Back closes it", async () => {
    setWidth(390)
    await act(async () => root.render(make())); await settle()
    const el = document.querySelector<HTMLElement>(selector)
    expect(el?.hasAttribute("data-phone-menu")).toBe(true)
    expect(el?.querySelector(".gora-ps-grab")).not.toBeNull()
    expect(appStore.get(phoneNavAtom).sheets).toBe(1)
    await act(async () => { window.history.back() }); await settle()
    expect(closed).toBe(1)
    expect(appStore.get(phoneNavAtom).sheets).toBe(0)
  })

  it("on tablet and desktop nothing is added", async () => {
    setWidth(1280)
    await act(async () => root.render(make())); await settle()
    const el = document.querySelector<HTMLElement>(selector)
    expect(el).not.toBeNull()
    expect(el?.hasAttribute("data-phone-menu")).toBe(false)
    expect(el?.querySelector(".gora-ps-grab")).toBeNull()
    expect(appStore.get(phoneNavAtom).sheets).toBe(0)
  })
})

describe("dialogs and popovers", () => {
  it("a dialog on a phone is flagged so the CSS pins it to the bottom edge", async () => {
    setWidth(390)
    await act(async () => root.render(forms[0]![1]())); await settle()
    expect(document.querySelector('[role="dialog"]')?.hasAttribute("data-phone-dialog")).toBe(true)
  })

  it("a popover can opt out and stays anchored", async () => {
    setWidth(390)
    function Anchored() {
      const [open] = useState(true)
      return <Popover open={open}><PopoverTrigger asChild><button>p</button></PopoverTrigger><PopoverContent phoneSheet={false}>body</PopoverContent></Popover>
    }
    await act(async () => root.render(<Anchored />)); await settle()
    const el = document.querySelector<HTMLElement>('[data-popover="true"]')
    expect(el).not.toBeNull()
    expect(el?.hasAttribute("data-phone-menu")).toBe(false)
    expect(appStore.get(phoneNavAtom).sheets).toBe(0)
  })
})
