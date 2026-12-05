// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { EntityActionsButton, EntityContextMenu, type EntityAction } from "../entity-actions"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
;(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} }

let root: Root
let host: HTMLDivElement
beforeEach(() => { host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host) })
afterEach(() => { act(() => root.unmount()); host.remove() })

const items = () => Array.from(document.querySelectorAll('[role="menuitem"]')).map((el) => el.textContent)

describe("lazy entity menus", () => {
  it("mounts no menu tree for a row until the first right click, then opens it and keeps the row element", async () => {
    const onSelect = vi.fn()
    const actions: EntityAction[] = [{ id: "a", label: "Первое", onSelect }, { id: "b", label: "Второе" }]
    await act(async () => { root.render(<EntityContextMenu actions={actions}><div className="row" data-x="1">row</div></EntityContextMenu>) })
    const row = host.querySelector(".row")!
    expect(row.getAttribute("data-state")).toBe("closed")
    expect(items()).toEqual([])
    await act(async () => { row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 5, clientY: 5 })) })
    expect(items()).toEqual(["Первое", "Второе"])
    expect(host.querySelector(".row")).toBe(row)
    expect(row.getAttribute("data-state")).toBe("open")
    await act(async () => { (document.querySelector('[role="menuitem"]') as HTMLElement).click() })
    expect(onSelect).toHaveBeenCalledTimes(1)
    expect(items()).toEqual([])
    // a second right click reuses the mounted menu
    await act(async () => { row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 9, clientY: 9 })) })
    expect(items()).toEqual(["Первое", "Второе"])
  })

  it("lets the row's own handler stop the menu (defaultPrevented) like Radix", async () => {
    await act(async () => { root.render(<EntityContextMenu actions={[{ id: "a", label: "A" }]}><div className="row" onContextMenu={(e) => e.preventDefault()}>row</div></EntityContextMenu>) })
    await act(async () => { host.querySelector(".row")!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })) })
    expect(items()).toEqual([])
  })

  it("keeps the ⋯ button light until pointer or key, and opens on a key press", async () => {
    const actions: EntityAction[] = [{ id: "a", label: "Первое" }]
    await act(async () => { root.render(<EntityActionsButton actions={actions} label="Действия" />) })
    const button = host.querySelector("button")!
    expect(button.getAttribute("aria-haspopup")).toBe("menu")
    expect(button.getAttribute("aria-expanded")).toBe("false")
    expect(items()).toEqual([])
    await act(async () => { button.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })) })
    expect(items()).toEqual(["Первое"])
    expect(host.querySelector("button")!.getAttribute("aria-label")).toBe("Действия")
  })

  it("mounts closed on hover so the press itself opens the real dropdown", async () => {
    await act(async () => { root.render(<EntityActionsButton actions={[{ id: "a", label: "Первое" }]} label="Действия" />) })
    await act(async () => { host.querySelector("button")!.dispatchEvent(new PointerEvent("pointerover", { bubbles: true })); host.querySelector("button")!.dispatchEvent(new PointerEvent("pointerenter")) })
    expect(items()).toEqual([])
    expect(host.querySelector("button")!.getAttribute("aria-haspopup")).toBe("menu")
  })

  it("keeps keyboard focus on the ⋯ button when the pointer enters it", async () => {
    await act(async () => { root.render(<EntityActionsButton actions={[{ id: "a", label: "Первое" }]} label="Действия" />) })
    const button = host.querySelector("button")!
    button.focus()
    expect(document.activeElement).toBe(button)
    await act(async () => { button.dispatchEvent(new PointerEvent("pointerover", { bubbles: true })); button.dispatchEvent(new PointerEvent("pointerenter")) })
    expect(host.querySelector("button")).toBe(button)
    expect(document.activeElement).toBe(button)
  })
})
