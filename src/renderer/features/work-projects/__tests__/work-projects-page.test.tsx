// @vitest-environment jsdom
import { TooltipProvider } from "../../../components/ui/tooltip"
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { makeProjects, PROJECTS } from "./fixtures"
import type { WpProject } from "../work-projects-model"

const state = vi.hoisted(() => ({
  projects: [] as unknown[],
  archived: new Set<string>(),
  pinnedProjects: [] as string[],
  archivedChats: [] as unknown[],
  openChat: vi.fn(),
  openDraft: vi.fn(),
  newChatIn: vi.fn(),
  openProject: vi.fn(),
  newProject: vi.fn(),
  menus: [] as string[],
}))

vi.mock("../use-work-projects-data", () => ({
  useWorkProjectsData: () => ({ isLoading: false, error: false, refetch: () => {}, projects: state.projects, chatsByProject: new Map() }),
}))
vi.mock("../use-project-actions", () => ({
  useProjectActions: () => ({
    projectActions: (wp: WpProject) => { state.menus.push(wp.project.id); return [{ id: "x", label: "x" }] },
    chatActions: () => [],
    opening: false,
    openProject: state.openProject,
    hiddenProjectIds: new Set<string>(),
    archivedProjectIds: state.archived,
    pinnedChatIds: new Set<string>(),
    pinnedProjectIds: state.pinnedProjects,
    missingProjectIds: new Set<string>(),
    missingLabel: "",
    restoreProjects: () => {},
    dialogs: null,
  }),
}))
vi.mock("../use-project-navigation", () => ({
  useProjectNavigation: () => ({ openChat: state.openChat, openDraft: state.openDraft, newChatIn: state.newChatIn }),
}))
vi.mock("../../../lib/trpc", () => ({ trpc: { chats: { listArchived: { useQuery: () => ({ data: state.archivedChats }) } } } }))
vi.mock("../../dashboard/entity-actions", () => ({
  EntityContextMenu: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  EntityActionsButton: () => null,
}))
vi.mock("../../agents/ui/archive-popover", () => ({ ArchivePopover: ({ trigger }: { trigger: React.ReactNode }) => <>{trigger}</> }))
vi.mock("../../agents/ui/chat-messages-skeleton", () => ({ ListRowsSkeleton: () => <div /> }))
vi.mock("../../agents/lib/drafts", () => ({ useNewChatDrafts: () => [], deleteNewChatDraft: () => {} }))
vi.mock("../../../components/new-project-dialog", () => ({ openNewProjectDialog: () => state.newProject() }))
vi.mock("../../../components/ui/project-icon", () => ({ ProjectIcon: () => <i data-glyph="" /> }))

import { WorkProjectsPage } from "../work-projects-page"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
let host: HTMLDivElement | null = null

function mount() {
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
  act(() => root!.render(<TooltipProvider><WorkProjectsPage /></TooltipProvider>))
}
const names = () => Array.from(host!.querySelectorAll("[data-wp-project]")).map((el) => el.querySelector("span")?.textContent)
const click = (el: Element | null | undefined) => act(() => { el!.dispatchEvent(new MouseEvent("click", { bubbles: true })) })
const byText = (selector: string, text: string) => Array.from(host!.querySelectorAll(selector)).find((el) => el.textContent?.includes(text))
function type(value: string) {
  const input = host!.querySelector("input")!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value)
    input.dispatchEvent(new Event("input", { bubbles: true }))
  })
}

beforeEach(() => {
  state.projects = makeProjects(PROJECTS)
  state.archived = new Set()
  state.pinnedProjects = []
  state.archivedChats = []
  state.menus = []
  for (const fn of [state.openChat, state.openDraft, state.newChatIn, state.openProject, state.newProject]) fn.mockClear()
})
afterEach(() => {
  act(() => root?.unmount())
  host?.remove()
  root = null
  host = null
})

describe("WorkProjectsPage", () => {
  it("lists projects waiting first, then working, then by last activity, with a quiet state", () => {
    mount()
    expect(names()).toEqual(["Catalog", "Helpdesk", "orders", "Contour"])
    const catalog = host!.querySelector('[data-wp-project="wait1"]')!
    expect(catalog.textContent).toContain("ждёт вас")
    expect(catalog.querySelector(".text-warning")).not.toBeNull()
    expect(host!.querySelector('[data-wp-project="work1"]')!.textContent).toContain("агент работает")
    expect(host!.querySelector('[data-wp-project="idle2"]')!.textContent).not.toMatch(/ждёт|работает/)
  })

  it("puts the pinned projects first, in pin order, each with a small pin", () => {
    state.pinnedProjects = ["idle2", "idle1"]
    mount()
    expect(names()).toEqual(["orders", "Contour", "Catalog", "Helpdesk"])
    expect(Array.from(host!.querySelectorAll("[data-wp-project]")).filter((el) => el.querySelector("[data-wp-pinned]")).map((el) => el.getAttribute("data-wp-project"))).toEqual(["idle2", "idle1"])
  })

  it("marks the picked row with one bar and picks another on click", () => {
    mount()
    expect(host!.querySelectorAll('[aria-current="true"]')).toHaveLength(1)
    expect(host!.querySelector('[data-wp-project="wait1"]')!.getAttribute("aria-current")).toBe("true")
    click(host!.querySelector('[data-wp-project="idle2"]'))
    expect(host!.querySelector('[data-wp-project="idle2"]')!.getAttribute("aria-current")).toBe("true")
    expect(host!.querySelector("h2")!.textContent).toBe("orders")
  })

  it("counts the filter chips and narrows the list by them", () => {
    mount()
    const chips = Array.from(host!.querySelectorAll('[aria-pressed]')).map((el) => el.textContent?.replace(/\s+/g, " ").trim())
    expect(chips).toEqual(["Все 4", "Ждут вас 1", "В работе 1"])
    click(byText("button", "Ждут вас"))
    expect(names()).toEqual(["Catalog"])
    click(byText("button", "В работе"))
    expect(names()).toEqual(["Helpdesk"])
    click(byText("button", "Все"))
    expect(names()).toHaveLength(4)
  })

  it("searches by project name and by any chat name", () => {
    mount()
    type("cont")
    expect(names()).toEqual(["Contour"])
    type("ночной")
    expect(names()).toEqual(["orders"])
    type("ничего-такого")
    expect(names()).toEqual([])
    expect(host!.textContent).toContain("Ничего не найдено")
  })

  it("shows the picked project's chats in groups and opens one on click", () => {
    mount()
    const heads = Array.from(host!.querySelectorAll("h3")).map((el) => el.textContent)
    expect(heads).toEqual(["Ждут вас", "В работе", "Остальные"])
    click(host!.querySelector('[data-wp-chat="c2"]'))
    expect(state.openChat).toHaveBeenCalledWith("c2")
    expect(host!.querySelector('[data-wp-chat="c1"]')!.textContent).toContain("Цены оптом")
    // The main chat is not a row: it opens with «Открыть проект»
    expect(host!.querySelector('[data-wp-chat="wait1-main"]')).toBeNull()
    expect(host!.textContent).not.toContain("Главный чат")
  })

  it("opens the project and starts a chat from the header pills", () => {
    mount()
    click(byText("button", "Открыть проект"))
    expect(state.openProject).toHaveBeenCalledWith("wait1")
    click(byText("button", "Новый чат"))
    expect(state.newChatIn).toHaveBeenCalledWith(expect.objectContaining({ id: "wait1", name: "Catalog" }))
  })

  it("keeps archived projects under their own fold", () => {
    state.archived = new Set(["idle2"])
    mount()
    expect(names()).toEqual(["Catalog", "Helpdesk", "Contour"])
    click(byText("button", "Архив проектов"))
    expect(names()).toEqual(["Catalog", "Helpdesk", "Contour", "orders"])
  })

  it("adds an «Архив N» chip only when something is archived; it shows only the archived projects, and another chip leaves it", () => {
    mount()
    expect(host!.querySelector('[data-wp-filter="archive"]')).toBeNull()
    act(() => root!.unmount())
    host!.remove()
    state.archived = new Set(["idle2", "idle1"])
    mount()
    const chip = host!.querySelector('[data-wp-filter="archive"]')!
    expect(chip.textContent).toBe("Архив 2")
    expect(chip.textContent).toContain("2")
    click(chip)
    expect(chip.getAttribute("aria-pressed")).toBe("true")
    expect(names()).toEqual(["orders", "Contour"])
    expect(byText("button", "Архив проектов")).toBeUndefined()
    click(byText("button", "Все"))
    expect(chip.getAttribute("aria-pressed")).toBe("false")
    expect(names()).toEqual(["Catalog", "Helpdesk"])
  })

  it("drops the chip's pressed state when the last archived project is restored, so a later archive starts unpressed", () => {
    state.archived = new Set(["idle2"])
    mount()
    click(host!.querySelector('[data-wp-filter="archive"]'))
    expect(names()).toEqual(["orders"])
    state.archived = new Set()
    act(() => root!.render(<TooltipProvider><WorkProjectsPage /></TooltipProvider>))
    expect(host!.querySelector('[data-wp-filter="archive"]')).toBeNull()
    expect(names()).toEqual(["Catalog", "Helpdesk", "orders", "Contour"])
    state.archived = new Set(["idle1"])
    act(() => root!.render(<TooltipProvider><WorkProjectsPage /></TooltipProvider>))
    const chip = host!.querySelector('[data-wp-filter="archive"]')!
    expect(chip.getAttribute("aria-pressed")).toBe("false")
    expect(names()).toEqual(["Catalog", "Helpdesk", "orders"])
  })

  it("offers the archive of chats only when there is one, and always «Новый проект»", () => {
    mount()
    expect(byText("button", "Архив")).toBeUndefined()
    act(() => root!.unmount())
    host!.remove()
    state.archivedChats = [{ id: "a" }]
    mount()
    expect(byText("button", "Архив")).toBeDefined()
    click(byText("button", "Новый проект"))
    expect(state.newProject).toHaveBeenCalled()
  })

  it("shows an empty state with «Новый проект» when there are no projects", () => {
    state.projects = []
    mount()
    expect(host!.textContent).toContain("Проектов пока нет")
    const buttons = Array.from(host!.querySelectorAll("button")).filter((el) => el.textContent === "Новый проект")
    expect(buttons.length).toBeGreaterThan(0)
    click(buttons.at(-1))
    expect(state.newProject).toHaveBeenCalled()
  })
})

describe("WorkProjectsPage top row", () => {
  it("starts with «Развернуть меню», out of the tab order while the sidebar is open", () => {
    mount()
    const header = host!.querySelector("h1")!.parentElement!
    const button = header.firstElementChild as HTMLButtonElement
    expect(button.hasAttribute("data-unfold-sidebar")).toBe(true)
    expect(button.tabIndex).toBe(-1)
  })
})
