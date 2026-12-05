// @vitest-environment jsdom
import { Provider, createStore } from "jotai"
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { makeProjects, PROJECTS } from "./fixtures"

const state = vi.hoisted(() => ({ projects: [] as unknown[], openChat: vi.fn(), newChatIn: vi.fn() }))
vi.mock("../use-work-projects-data", () => ({
  useWorkProjectsData: () => ({ isLoading: false, error: false, refetch: () => {}, projects: state.projects, chatsByProject: new Map() }),
}))
vi.mock("../use-project-navigation", () => ({ useProjectNavigation: () => ({ openChat: state.openChat, openDraft: () => {}, newChatIn: state.newChatIn }) }))

import { chatSwitcherOpenAtom } from "../../layout/sidebar-atoms"
import { ProjectChatSwitcher } from "../project-chat-switcher"
import { projectQuickSettingsAtom } from "../project-quick-settings-state"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
;(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} }

let root: Root | null = null
let host: HTMLDivElement | null = null
let store = createStore()

function mount(title = "Цены оптом от 10 коробок", onRename?: (name: string) => Promise<void>, main = false) {
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
  act(() => root!.render(
    <Provider store={store}>
      <ProjectChatSwitcher chatId={main ? "wait1-main" : "c1"} project={{ id: "wait1", name: "Catalog" }} main={main} title={title} onRename={onRename} />
    </Provider>,
  ))
}
const trigger = () => document.querySelector<HTMLButtonElement>("button[aria-haspopup]")!
const options = () => Array.from(document.querySelectorAll<HTMLElement>('[role="option"]'))
const click = (el: Element | null | undefined) => act(() => { el!.dispatchEvent(new MouseEvent("click", { bubbles: true })) })
const key = (target: Element | Document, name: string) => act(() => { target.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true })) })
const search = () => document.querySelector<HTMLInputElement>('input[aria-label="Поиск по чатам проекта"]')!
function type(value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search(), value)
    search().dispatchEvent(new Event("input", { bubbles: true }))
  })
}

beforeEach(() => {
  store = createStore()
  state.projects = makeProjects(PROJECTS)
  state.openChat.mockClear()
  state.newChatIn.mockClear()
})
afterEach(() => {
  act(() => root?.unmount())
  host?.remove()
  document.body.innerHTML = ""
  root = null
  host = null
})

describe("ProjectChatSwitcher", () => {
  it("reads «Проект / Чат» as one button and is closed at first", () => {
    mount()
    expect(trigger().textContent).toBe("Catalog/Цены оптом от 10 коробок")
    expect(trigger().getAttribute("aria-expanded")).toBe("false")
    expect(options()).toHaveLength(0)
  })

  it("reads the main chat as the project's name alone, with no «Главный чат» row in the list", () => {
    mount("", undefined, true)
    expect(trigger().textContent).toBe("Catalog")
    click(trigger())
    expect(options().map((row) => row.dataset.chatId)).toEqual(["c1", "c3", "c2"])
    expect(options().some((row) => row.getAttribute("aria-selected") === "true")).toBe(false)
    expect(document.body.textContent).not.toContain("Главный чат")
  })

  it("opens from a click, lists waiting chats first with their state, and marks the current one", () => {
    mount()
    click(trigger())
    expect(store.get(chatSwitcherOpenAtom)).toBe(true)
    const rows = options()
    expect(rows.map((row) => row.dataset.chatId)).toEqual(["c1", "c3", "c2"])
    expect(rows[0]!.textContent).toContain("ждёт вас")
    expect(rows[0]!.querySelector(".text-warning")).not.toBeNull()
    expect(rows[0]!.getAttribute("aria-selected")).toBe("true")
    expect(rows[1]!.textContent).toContain("агент работает")
    expect(document.body.textContent).toContain("Новый чат")
  })

  it("opens when chatSwitcherOpenAtom becomes true and sets it back to false on Escape", async () => {
    mount()
    act(() => store.set(chatSwitcherOpenAtom, true))
    expect(options().length).toBeGreaterThan(0)
    key(document, "Escape")
    await act(async () => {})
    expect(store.get(chatSwitcherOpenAtom)).toBe(false)
    expect(options()).toHaveLength(0)
  })

  it("closes on a click outside", async () => {
    mount()
    click(trigger())
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)) })
    const outside = document.createElement("div")
    document.body.append(outside)
    // Radix listens to pointerdown on the document and dismisses on the click that follows it
    act(() => { outside.dispatchEvent(Object.assign(new Event("pointerdown", { bubbles: true }), { pointerType: "mouse", button: 0 })) })
    click(outside)
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)) })
    expect(store.get(chatSwitcherOpenAtom)).toBe(false)
  })

  it("searches the project's chats", () => {
    mount()
    click(trigger())
    type("форма")
    expect(options().map((row) => row.dataset.chatId)).toEqual(["c2"])
    type("нет такого")
    expect(options()).toHaveLength(0)
    expect(document.body.textContent).toContain("Ничего не найдено")
  })

  it("moves with the arrows and opens the chat on Enter", () => {
    mount()
    click(trigger())
    key(search(), "ArrowDown")
    key(search(), "Enter")
    expect(state.openChat).toHaveBeenCalledWith("c3")
    expect(store.get(chatSwitcherOpenAtom)).toBe(false)
  })

  it("picking the open chat only closes the list", () => {
    mount()
    click(trigger())
    click(options()[0])
    expect(state.openChat).not.toHaveBeenCalled()
    expect(store.get(chatSwitcherOpenAtom)).toBe(false)
  })

  it("starts a new chat in the project from the bottom row", () => {
    mount()
    click(trigger())
    const row = Array.from(document.querySelectorAll("button")).find((el) => el.textContent === "Новый чат")
    click(row)
    expect(state.newChatIn).toHaveBeenCalledWith(expect.objectContaining({ id: "wait1", name: "Catalog", path: "/w/wait1" }))
    expect(store.get(chatSwitcherOpenAtom)).toBe(false)
  })

  it("«Настройки проекта» closes the list and opens the quick settings of this project, from the main chat too", () => {
    for (const main of [false, true]) {
      mount("Цены оптом от 10 коробок", undefined, main)
      click(trigger())
      const item = document.querySelector<HTMLButtonElement>("[data-project-settings]")
      expect(item?.textContent).toBe("Настройки проекта")
      expect(store.get(projectQuickSettingsAtom)).toBeNull()
      click(item)
      expect(store.get(projectQuickSettingsAtom)).toBe("wait1")
      expect(store.get(chatSwitcherOpenAtom)).toBe(false)
      act(() => { root?.unmount(); store.set(projectQuickSettingsAtom, null) })
      host?.remove()
    }
  })

  it("reads an untitled chat as «Новый чат»", () => {
    mount("")
    expect(trigger().textContent).toBe("Catalog/Новый чат")
  })
})

describe("ProjectChatSwitcher: renaming the chat", () => {
  const renameButton = () => Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find((b) => b.textContent?.includes("Переименовать"))
  it("offers «Переименовать» only when the chat can be renamed", () => {
    mount()
    click(trigger())
    expect(renameButton()).toBeUndefined()
  })
  it("«Переименовать» closes the list and opens the rename dialog with the current name", () => {
    mount("Цены оптом от 10 коробок", vi.fn(async () => {}))
    click(trigger())
    click(renameButton())
    expect(store.get(chatSwitcherOpenAtom)).toBe(false)
    // the rename dialog (a portal) holds the current name, ready to edit
    expect(Array.from(document.querySelectorAll<HTMLInputElement>("input")).some((input) => input.value === "Цены оптом от 10 коробок")).toBe(true)
  })
})
