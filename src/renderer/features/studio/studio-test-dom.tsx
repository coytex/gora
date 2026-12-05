import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { TooltipProvider } from "../../components/ui/tooltip"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
// Radix measures its controls; jsdom has no ResizeObserver.
if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver
}

/** A mounted tree for the Студия component tests (plain react-dom, as the neighbouring tests do). */
export function mountHost() {
  const host = document.createElement("div")
  document.body.appendChild(host)
  const root: Root = createRoot(host)
  return {
    host,
    render: (node: React.ReactNode) => act(async () => root.render(<TooltipProvider>{node}</TooltipProvider>)),
    unmount: () => { act(() => root.unmount()); host.remove() },
  }
}

export const click = (element: Element | null | undefined) => act(async () => { (element as HTMLElement).click() })

export const typeInto = (element: HTMLInputElement | HTMLTextAreaElement, value: string) => act(async () => {
  const proto = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(element, value)
  element.dispatchEvent(new Event("input", { bubbles: true }))
})

export const keyDown = (element: Element, key: string, init: KeyboardEventInit = {}) => act(async () => {
  element.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }))
})
