// @vitest-environment jsdom
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, expect, it, vi } from "vitest"
import { PaneSplitter, type PaneSplitterProps } from "./pane-splitter"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ""
})

async function mount(props: Partial<PaneSplitterProps> = {}) {
  const handlers = {
    onDragStart: vi.fn(),
    onDrag: vi.fn(),
    onDragEnd: vi.fn(),
    onDoubleClick: vi.fn(),
  }
  root = createRoot(document.body.appendChild(document.createElement("div")))
  await act(async () => {
    root!.render(<PaneSplitter orientation="vertical" label="Ширина" {...handlers} {...props} />)
  })
  const hit = document.querySelector<HTMLElement>("[role=separator]")!
  return { hit, ...handlers }
}

const pointer = (type: string, x: number, y: number) =>
  new MouseEvent(type, { bubbles: true, button: 0, clientX: x, clientY: y })

it("a vertical splitter reports the horizontal offset of a drag, then its end", async () => {
  const { hit, onDragStart, onDrag, onDragEnd } = await mount()
  await act(async () => void hit.dispatchEvent(pointer("pointerdown", 100, 50)))
  await act(async () => void document.dispatchEvent(pointer("pointermove", 90, 80)))
  await act(async () => void document.dispatchEvent(pointer("pointermove", 70, 20)))
  await act(async () => void document.dispatchEvent(pointer("pointerup", 70, 20)))
  expect(onDragStart).toHaveBeenCalledTimes(1)
  expect(onDrag.mock.calls.map((c) => c[0])).toEqual([-10, -30])
  expect(onDragEnd).toHaveBeenCalledWith(-30)
})

it("a horizontal splitter reads the vertical axis", async () => {
  const { hit, onDrag, onDragEnd } = await mount({ orientation: "horizontal" })
  await act(async () => void hit.dispatchEvent(pointer("pointerdown", 100, 200)))
  await act(async () => void document.dispatchEvent(pointer("pointermove", 400, 230)))
  await act(async () => void document.dispatchEvent(pointer("pointerup", 400, 230)))
  expect(onDrag).toHaveBeenCalledWith(30)
  expect(onDragEnd).toHaveBeenCalledWith(30)
})

it("a press without movement does nothing, a click closes nothing", async () => {
  const { hit, onDragStart, onDrag, onDragEnd, onDoubleClick } = await mount()
  await act(async () => void hit.dispatchEvent(pointer("pointerdown", 100, 50)))
  await act(async () => void document.dispatchEvent(pointer("pointermove", 101, 50)))
  await act(async () => void document.dispatchEvent(pointer("pointerup", 101, 50)))
  await act(async () => void hit.dispatchEvent(new MouseEvent("click", { bubbles: true })))
  expect(onDragStart).not.toHaveBeenCalled()
  expect(onDrag).not.toHaveBeenCalled()
  expect(onDragEnd).not.toHaveBeenCalled()
  expect(onDoubleClick).not.toHaveBeenCalled()
})

it("a double click goes to the owner", async () => {
  const { hit, onDoubleClick } = await mount()
  await act(async () => void hit.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })))
  expect(onDoubleClick).toHaveBeenCalledTimes(1)
})

it("ignores the right mouse button", async () => {
  const { hit, onDragStart, onDrag } = await mount()
  await act(async () => void hit.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 2, clientX: 100 })))
  await act(async () => void document.dispatchEvent(pointer("pointermove", 50, 0)))
  expect(onDragStart).not.toHaveBeenCalled()
  expect(onDrag).not.toHaveBeenCalled()
})

it("arrow keys move it in steps of 16, 64 with shift, Enter acts as a double click", async () => {
  const { hit, onDrag, onDragEnd, onDoubleClick } = await mount()
  const key = (k: string, shiftKey = false) =>
    act(async () => void hit.dispatchEvent(new KeyboardEvent("keydown", { key: k, shiftKey, bubbles: true })))
  await key("ArrowLeft")
  await key("ArrowRight", true)
  await key("ArrowUp") // not an axis of a vertical splitter
  await key("Enter")
  expect(onDrag.mock.calls.map((c) => c[0])).toEqual([-16, 64])
  expect(onDragEnd.mock.calls.map((c) => c[0])).toEqual([-16, 64])
  expect(onDoubleClick).toHaveBeenCalledTimes(1)
})

it("is a labelled separator with the matching orientation", async () => {
  const { hit } = await mount({ orientation: "horizontal", label: "Высота" })
  expect(hit.getAttribute("aria-orientation")).toBe("horizontal")
  expect(hit.getAttribute("aria-label")).toBe("Высота")
})
