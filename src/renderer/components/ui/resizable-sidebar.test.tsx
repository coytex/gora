// @vitest-environment jsdom
import { atom, createStore, Provider } from "jotai"
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, expect, it, vi } from "vitest"
import { ResizableSidebar } from "./resizable-sidebar"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ""
})

const widthAtom = atom(
  400,
  () => {},
)

async function clickHandle(props: { disableClickToClose?: boolean }) {
  const onClose = vi.fn()
  root = createRoot(document.body.appendChild(document.createElement("div")))
  await act(async () => {
    root!.render(
      <ResizableSidebar isOpen onClose={onClose} widthAtom={widthAtom as never} side="right" {...props}>
        <div>body</div>
      </ResizableSidebar>,
    )
  })
  // Resize handle: the absolutely positioned col-resize div that carries pointer handlers.
  const handle = document.querySelector<HTMLElement>("div.cursor-col-resize.z-10:not([data-extended-hover-area])")!
  expect(handle).toBeTruthy()
  await act(async () => {
    handle.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0, clientX: 100 }))
  })
  await act(async () => {
    document.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, button: 0, clientX: 100 }))
  })
  return onClose
}

it("a click on the edge without a drag does not close the panel by default", async () => {
  const onClose = await clickHandle({})
  expect(onClose).not.toHaveBeenCalled()
})

it("closes on such a click only when disableClickToClose is turned off", async () => {
  const onClose = await clickHandle({ disableClickToClose: false })
  expect(onClose).toHaveBeenCalledTimes(1)
})

// ---- renderWidth and the double click on the edge ------------------------------------

function setupSized(props: { renderWidth?: number; onResetWidth?: () => void; showResizeTooltip?: boolean }) {
  const store = createStore()
  const stored = atom(600)
  const spy = vi.fn()
  const sizeAtom = atom(
    (get) => get(stored),
    (_get, set, value: number) => {
      spy(value)
      set(stored, value)
    },
  )
  const onClose = vi.fn()
  root = createRoot(document.body.appendChild(document.createElement("div")))
  const render = async () =>
    act(async () => {
      root!.render(
        <Provider store={store}>
          <ResizableSidebar isOpen onClose={onClose} widthAtom={sizeAtom} side="right" minWidth={320} maxWidth={900} {...props}>
            <div>body</div>
          </ResizableSidebar>
        </Provider>,
      )
    })
  return { render, spy, onClose, store, stored }
}

const handleOf = () =>
  document.querySelector<HTMLElement>("div.cursor-col-resize.z-10:not([data-extended-hover-area])")!
const panelOf = () => document.querySelector<HTMLElement>("div.relative.flex-col")!

it("draws renderWidth instead of the stored width", async () => {
  const { render } = setupSized({ renderWidth: 340 })
  await render()
  expect(panelOf().style.width).toBe("340px")
})

it("a clamp by renderWidth never writes the stored width", async () => {
  const { render, spy, stored, store } = setupSized({ renderWidth: 340 })
  await render()
  await render()
  expect(spy).not.toHaveBeenCalled()
  expect(store.get(stored)).toBe(600)
})

it("a drag starts from the drawn width and then writes the stored one", async () => {
  const { render, spy } = setupSized({ renderWidth: 340 })
  await render()
  const handle = handleOf()
  await act(async () => void handle.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0, clientX: 500 })))
  // a right sidebar grows when the pointer moves left
  await act(async () => void document.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, clientX: 470 })))
  await act(async () => void document.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, clientX: 470 })))
  expect(spy).toHaveBeenCalledTimes(1)
  expect(spy).toHaveBeenCalledWith(370)
})

it("a double click on the edge calls onResetWidth and closes nothing", async () => {
  const onResetWidth = vi.fn()
  const { render, onClose } = setupSized({ onResetWidth })
  await render()
  await act(async () => void handleOf().dispatchEvent(new MouseEvent("dblclick", { bubbles: true })))
  expect(onResetWidth).toHaveBeenCalledTimes(1)
  expect(onClose).not.toHaveBeenCalled()
})

it("the tooltip says how to resize and reset, offers no close, and clicking it closes nothing", async () => {
  vi.useFakeTimers()
  try {
    const onResetWidth = vi.fn()
    const { render, onClose } = setupSized({ onResetWidth, showResizeTooltip: true })
    await render()
    await act(async () => {
      handleOf().dispatchEvent(new MouseEvent("mouseover", { bubbles: true, clientX: 500, clientY: 200 }))
      handleOf().dispatchEvent(new MouseEvent("mouseenter", { bubbles: false, clientX: 500, clientY: 200 }))
    })
    await act(async () => void vi.advanceTimersByTime(400))
    const tip = document.querySelector<HTMLElement>('[data-tooltip="true"]')
    expect(tip?.textContent).toContain("Изменить ширину")
    expect(tip?.textContent).toContain("Сбросить ширину")
    expect(tip?.textContent).not.toContain("Закрыть")
    await act(async () => void tip!.dispatchEvent(new MouseEvent("click", { bubbles: true })))
    expect(onClose).not.toHaveBeenCalled()
  } finally {
    vi.useRealTimers()
  }
})
