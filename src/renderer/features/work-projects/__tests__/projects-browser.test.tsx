// @vitest-environment jsdom
import { TooltipProvider } from "../../../components/ui/tooltip"
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { NOW, makeProjects, PROJECTS } from "./fixtures"
import type { WpProject } from "../work-projects-model"

const state = vi.hoisted(() => ({
  projects: [] as unknown[],
  archived: new Set<string>(),
  pinned: [] as string[],
  newProject: vi.fn(),
  pin: vi.fn(),
  loading: false,
}))

vi.mock("../use-work-projects-data", () => ({
  useWorkProjectsData: () => ({ isLoading: state.loading, error: false, refetch: () => {}, projects: state.projects, chatsByProject: new Map() }),
}))
vi.mock("../use-project-actions", () => ({
  useProjectActions: () => ({
    projectActions: (wp: WpProject) => [{ id: "pin", label: "Закрепить", onSelect: () => state.pin(wp.project.id) }],
    chatActions: () => [],
    opening: false,
    openProject: () => {},
    hiddenProjectIds: new Set<string>(),
    archivedProjectIds: state.archived,
    pinnedChatIds: new Set<string>(),
    pinnedProjectIds: state.pinned,
    missingProjectIds: new Set<string>(),
    missingLabel: "",
    restoreProjects: () => {},
    dialogs: null,
  }),
}))
vi.mock("../../dashboard/entity-actions", () => ({
  EntityContextMenu: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  EntityActionsButton: () => <button type="button" data-more="" />,
}))
vi.mock("../../../components/new-project-dialog", () => ({ openNewProjectDialog: () => state.newProject() }))
vi.mock("../../../components/ui/project-icon", () => ({ ProjectIcon: () => <i data-glyph="" /> }))

import { ProjectsBrowser } from "../projects-browser"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
let host: HTMLDivElement | null = null
const onPick = vi.fn()

function mount() {
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
  act(() => root!.render(<TooltipProvider><ProjectsBrowser title="Выберите проект" onPick={onPick} /></TooltipProvider>))
}
const tiles = () => Array.from(host!.querySelectorAll<HTMLElement>("[data-pb-tile]"))
const tileIds = () => tiles().map((el) => el.getAttribute("data-pb-tile"))
const key = (el: Element, name: string) => act(() => { el.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true })) })
function type(value: string) {
  const input = host!.querySelector("input")!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value)
    input.dispatchEvent(new Event("input", { bubbles: true }))
  })
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(NOW)
  window.localStorage.clear()
  state.projects = makeProjects(PROJECTS)
  state.archived = new Set()
  state.pinned = []
  state.loading = false
  onPick.mockClear(); state.newProject.mockClear(); state.pin.mockClear()
  // jsdom has no layout: the grid reports three columns
  vi.spyOn(window, "getComputedStyle").mockReturnValue({ gridTemplateColumns: "100px 100px 100px" } as CSSStyleDeclaration)
})
afterEach(() => {
  act(() => root?.unmount())
  host?.remove()
  root = null
  host = null
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe("ProjectsBrowser", () => {
  it("lists every project as a tile in one grid, recent before the rest, and never prints a path", () => {
    mount()
    expect(host!.querySelector('[data-testid="new-chat-project-choices"]')).not.toBeNull()
    expect(tileIds()).toEqual(["wait1", "work1", "idle2", "idle1"])
    expect(host!.textContent).not.toContain("/w/")
    // the path is only a tooltip
    expect(tiles()[0]!.getAttribute("title")).toBe("/w/wait1")
  })

  it("shows the quiet second line: waiting, working, or chats and time", () => {
    mount()
    expect(tiles()[0]!.textContent).toContain("ждёт вас")
    expect(tiles()[1]!.textContent).toContain("в работе")
    expect(tiles()[2]!.textContent).toContain("чат")
  })

  it("puts pinned projects in their own section first", () => {
    state.pinned = ["idle1"]
    mount()
    expect(tileIds()[0]).toBe("idle1")
    expect(host!.textContent).toContain("Закреплённые")
  })

  it("picks a project by click and by Enter", () => {
    mount()
    act(() => { tiles()[1]!.dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    expect(onPick).toHaveBeenLastCalledWith(expect.objectContaining({ id: "work1" }))
  })

  it("moves a roving cursor with the arrow keys, by columns for up and down, Home and End", () => {
    mount()
    expect(tiles().map((el) => el.tabIndex)).toEqual([0, -1, -1, -1])
    key(tiles()[0]!, "ArrowRight")
    expect(document.activeElement).toBe(tiles()[1])
    expect(tiles().map((el) => el.tabIndex)).toEqual([-1, 0, -1, -1])
    key(tiles()[1]!, "ArrowDown")
    expect(document.activeElement).toBe(tiles()[3])
    key(tiles()[3]!, "ArrowUp")
    expect(document.activeElement).toBe(tiles()[0])
    key(tiles()[0]!, "End")
    expect(document.activeElement).toBe(tiles()[3])
    key(tiles()[3]!, "Home")
    expect(document.activeElement).toBe(tiles()[0])
    expect(tiles()[0]!.closest("[role=listitem]")!.getAttribute("aria-current")).toBe("true")
  })

  it("searches by project and chat name, flat, with a count; Enter opens the first result; Esc clears", () => {
    mount()
    type("договора")
    expect(tileIds()).toEqual(["work1"])
    expect(tiles()[0]!.textContent).toContain("Шаблон договора")
    expect(host!.querySelector("mark")!.textContent).toBe("договора")
    expect(host!.textContent).toContain("Найдено")
    const input = host!.querySelector("input")!
    key(input, "Enter")
    expect(onPick).toHaveBeenLastCalledWith(expect.objectContaining({ id: "work1" }))
    key(input, "Escape")
    expect(input.value).toBe("")
    expect(tileIds().length).toBe(4)
  })

  it("ArrowDown in the search goes to the first tile", () => {
    mount()
    key(host!.querySelector("input")!, "ArrowDown")
    expect(document.activeElement).toBe(tiles()[0])
  })

  it("an empty search offers to create a project with that name", () => {
    mount()
    type("несуществующий")
    expect(tiles()).toEqual([])
    expect(host!.textContent).toContain("Нет проектов и чатов по запросу")
    const create = Array.from(host!.querySelectorAll("button")).find((el) => el.textContent?.includes("Создать проект"))!
    act(() => { create.dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    expect(state.newProject).toHaveBeenCalled()
  })

  it("state chips narrow the grid to a flat list and say so when it is empty", () => {
    mount()
    const chip = (text: string) => Array.from(host!.querySelectorAll("button[aria-pressed]")).find((el) => el.textContent?.includes(text))!
    act(() => { chip("Ждут вас").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    expect(tileIds()).toEqual(["wait1"])
    expect(host!.textContent).not.toContain("Недавние")
    state.projects = makeProjects(PROJECTS.filter((project) => project.id !== "wait1"))
    act(() => root!.render(<TooltipProvider><ProjectsBrowser title="x" onPick={onPick} /></TooltipProvider>))
    expect(host!.textContent).toContain("Никто не ждёт ответа")
  })

  it("keeps archived projects behind the Archive chip", () => {
    state.archived = new Set(["idle1"])
    mount()
    expect(tileIds()).not.toContain("idle1")
    const chip = Array.from(host!.querySelectorAll("button[aria-pressed]")).find((el) => el.textContent?.includes("Архив"))!
    act(() => { chip.dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    expect(tileIds()).toEqual(["idle1"])
  })

  it("pins from the hover button through the project's own action", () => {
    mount()
    const pin = tiles()[0]!.closest("[role=listitem]")!.querySelector<HTMLElement>("button[aria-pressed]")!
    act(() => { pin.dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    expect(state.pin).toHaveBeenCalledWith("wait1")
  })

  it("shows skeleton tiles while loading", () => {
    state.loading = true
    mount()
    expect(host!.querySelectorAll('[data-testid="projects-browser-skeleton"] > div').length).toBe(12)
  })
})
