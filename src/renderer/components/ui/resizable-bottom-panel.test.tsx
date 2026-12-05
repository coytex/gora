// @vitest-environment jsdom
import { atom, createStore, Provider } from "jotai"
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, expect, it, vi } from "vitest"
import { ResizableBottomPanel } from "./resizable-bottom-panel"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ""
})

async function setup(props: { renderHeight?: number; onResetHeight?: () => void; disableClickToClose?: boolean }) {
  const store = createStore()
  const stored = atom(400)
  const spy = vi.fn()
  const heightAtom = atom(
    (get) => get(stored),
    (_get, set, value: number) => {
      spy(value)
      set(stored, value)
    },
  )
  const onClose = vi.fn()
  root = createRoot(document.body.appendChild(document.createElement("div")))
  await act(async () => {
    root!.render(
      <Provider store={store}>
        <ResizableBottomPanel isOpen onClose={onClose} heightAtom={heightAtom} minHeight={140} maxHeight={800} {...props}>
          <div>body</div>
        </ResizableBottomPanel>
      </Provider>,
    )
  })
  const handle = document.querySelector<HTMLElement>("div.cursor-row-resize.z-10:not([data-extended-hover-area])")!
  const panel = document.querySelector<HTMLElement>("div.relative.flex-shrink-0")!
  expect(handle).toBeTruthy()
  return { handle, panel, spy, onClose, store, stored }
}

const pointer = (type: string, y: number) => new MouseEvent(type, { bubbles: true, button: 0, clientY: y })

it("draws renderHeight instead of the stored height and never writes it by itself", async () => {
  const { panel, spy, store, stored } = await setup({ renderHeight: 200 })
  expect(panel.style.height).toBe("200px")
  expect(spy).not.toHaveBeenCalled()
  expect(store.get(stored)).toBe(400)
})

it("a drag starts from the drawn height and writes the stored one", async () => {
  const { handle, spy } = await setup({ renderHeight: 200 })
  await act(async () => void handle.dispatchEvent(pointer("pointerdown", 500)))
  // the panel grows when the pointer moves up
  await act(async () => void document.dispatchEvent(pointer("pointermove", 450)))
  await act(async () => void document.dispatchEvent(pointer("pointerup", 450)))
  expect(spy).toHaveBeenCalledWith(250)
})

it("a click on the edge without a drag closes nothing by default", async () => {
  const { handle, onClose } = await setup({})
  await act(async () => void handle.dispatchEvent(pointer("pointerdown", 500)))
  await act(async () => void document.dispatchEvent(pointer("pointerup", 500)))
  expect(onClose).not.toHaveBeenCalled()
})

it("closes on such a click only when disableClickToClose is turned off", async () => {
  const { handle, onClose } = await setup({ disableClickToClose: false })
  await act(async () => void handle.dispatchEvent(pointer("pointerdown", 500)))
  await act(async () => void document.dispatchEvent(pointer("pointerup", 500)))
  expect(onClose).toHaveBeenCalledTimes(1)
})

it("a double click on the edge calls onResetHeight", async () => {
  const onResetHeight = vi.fn()
  const { handle, onClose } = await setup({ onResetHeight })
  await act(async () => void handle.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })))
  expect(onResetHeight).toHaveBeenCalledTimes(1)
  expect(onClose).not.toHaveBeenCalled()
})
