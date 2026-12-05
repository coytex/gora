// @vitest-environment jsdom
import { createStore, Provider } from "jotai"
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("../../contexts/WindowContext", () => ({ getWindowId: () => "main" }))

import { dockHintAtom } from "./dock-atoms"
import { DockHint, dockHintText } from "./dock-hint"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null

beforeEach(() => {
  localStorage.clear()
})

afterEach(() => {
  act(() => root?.unmount())
  root = null
  document.body.innerHTML = ""
})

async function mount(store = createStore()) {
  root = createRoot(document.body.appendChild(document.createElement("div")))
  await act(async () =>
    root!.render(
      <Provider store={store}>
        <DockHint />
      </Provider>,
    ),
  )
  return store
}

describe("DockHint", () => {
  it("says in one line that tabs have names, closed tabs are under «+» and the panel can be split", () => {
    const text = dockHintText()
    expect(text).toBe("Панель изменилась: у вкладок есть названия, закрытые вкладки лежат под «+», вкладку можно перетащить вниз и разделить панель.")
    expect(text).not.toContain("\n")
  })

  it("renders nothing unless the migration left it pending", async () => {
    await mount()
    expect(document.querySelector("[data-dock-hint]")).toBeNull()
  })

  it("shows once and stays dismissed", async () => {
    const store = createStore()
    store.set(dockHintAtom, "pending")
    await mount(store)
    const hint = document.querySelector("[data-dock-hint]")!
    expect(hint.textContent).toContain("закрытые вкладки лежат под «+»")
    const button = Array.from(hint.querySelectorAll("button")).find((b) => b.textContent === "Понятно")!
    await act(async () => button.click())
    expect(document.querySelector("[data-dock-hint]")).toBeNull()
    expect(JSON.parse(localStorage.getItem("local:gora:dock:hint:v3")!)).toBe("shown")
  })
})
