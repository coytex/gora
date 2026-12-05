// @vitest-environment jsdom
import { Provider, createStore } from "jotai"
import { act, useRef } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { dockDispatchAtom } from "../dock-atoms"
import { isRequestForChat, useFocusOnRequest } from "./use-focus-on-request"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
beforeEach(() => localStorage.clear())
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ""
})

function Body({
  withMarked = false,
  selector,
  chatId,
  id = "root",
}: {
  withMarked?: boolean
  selector?: string
  chatId?: string
  id?: string
}) {
  const ref = useRef<HTMLDivElement>(null)
  useFocusOnRequest("files", ref, chatId === undefined ? selector : { selector, chatId })
  return (
    <div ref={ref} id={id} tabIndex={-1}>
      <button id={id === "root" ? "plain" : `${id}-plain`} type="button" />
      {withMarked && <button id="marked" data-dock-focus type="button" />}
      <input id={id === "root" ? "custom" : `${id}-custom`} className="custom-target" />
    </div>
  )
}

async function mount(store: ReturnType<typeof createStore>, props: Parameters<typeof Body>[0] = {}) {
  root = createRoot(document.body.appendChild(document.createElement("div")))
  await act(async () =>
    root!.render(
      <Provider store={store}>
        <Body {...props} />
      </Provider>,
    ),
  )
}
const openFiles = (store: ReturnType<typeof createStore>, extra: object = {}) =>
  act(async () => void store.set(dockDispatchAtom, { type: "open", tab: "files", ctx: { hasWorktree: true }, ...extra } as never))
const active = () => document.activeElement?.id

describe("useFocusOnRequest", () => {
  it("«Открыть Файлы» puts focus on the tab", async () => {
    const store = createStore()
    await mount(store)
    expect(active()).not.toBe("root")
    await openFiles(store)
    expect(active()).toBe("root")
  })

  it("prefers the element marked data-dock-focus", async () => {
    const store = createStore()
    await mount(store, { withMarked: true })
    await openFiles(store)
    expect(active()).toBe("marked")
  })

  it("takes a custom selector, and falls back to the tab when it matches nothing", async () => {
    const store = createStore()
    await mount(store, { selector: ".custom-target" })
    await openFiles(store)
    expect(active()).toBe("custom")
    await act(async () => root?.unmount())
    root = null
    document.body.innerHTML = ""
    const second = createStore()
    await mount(second, { selector: ".nothing-here" })
    await openFiles(second)
    expect(active()).toBe("root")
  })

  it("focuses again on the next request, once per request", async () => {
    const store = createStore()
    await mount(store)
    await openFiles(store)
    document.getElementById("plain")!.focus()
    await act(async () => void 0)
    expect(active()).toBe("plain")
    await openFiles(store)
    expect(active()).toBe("root")
  })

  it("does nothing when the open was asked without focus", async () => {
    const store = createStore()
    await mount(store)
    await openFiles(store, { focus: false })
    expect(active()).not.toBe("root")
  })

  it("only the instance of the requested chat that can take focus consumes the request", async () => {
    const store = createStore()
    root = createRoot(document.body.appendChild(document.createElement("div")))
    await act(async () =>
      root!.render(
        <Provider store={store}>
          {/* A kept-alive chat view behind the workspace: inert, another chat */}
          <div inert>
            <Body id="hidden-same" chatId="c1" />
          </div>
          <Body id="other-chat" chatId="c2" />
          <Body id="visible" chatId="c1" />
        </Provider>,
      ),
    )
    await openFiles(store, { chatId: "c1" })
    expect(active()).toBe("visible")
  })

  it("a tab that mounts because of the request takes it, and a later remount does not", async () => {
    const store = createStore()
    await openFiles(store)
    await mount(store)
    expect(active()).toBe("root")
    document.getElementById("plain")!.focus()
    await act(async () => root?.unmount())
    root = null
    document.body.innerHTML = ""
    await mount(store)
    expect(active()).not.toBe("root")
  })
})

describe("isRequestForChat", () => {
  it("a request without a chat fits any instance, one with a chat only that chat", () => {
    expect(isRequestForChat({ chatId: null }, "c1")).toBe(true)
    expect(isRequestForChat({ chatId: "c1" }, "c1")).toBe(true)
    expect(isRequestForChat({ chatId: "c1" }, "c2")).toBe(false)
    expect(isRequestForChat({ chatId: "c1" }, undefined)).toBe(true)
  })
})
