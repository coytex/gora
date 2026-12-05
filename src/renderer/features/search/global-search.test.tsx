// @vitest-environment jsdom
import { Provider } from "jotai"
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { appStore } from "../../lib/jotai-store"
import { dashboardSectionAtom, desktopViewAtom, rootViewAtom, selectedAgentChatIdAtom, selectedPersonIdAtom } from "../agents/atoms"
import { documentNavigationRequestAtom } from "../diary/navigation-state"
import { modulesConfigAtom } from "../modules/modules-state"
import { SETTINGS_SECTIONS, type SettingsGroupId } from "../settings/settings-model"
import { settingsRouteAtom } from "../settings/settings-state"
import { makeProjects, PROJECTS } from "../work-projects/__tests__/fixtures"
import { ARCHIVED_PROJECTS_KEY, toggleId } from "../project-orchestrator/project-prefs"
import { GlobalSearch } from "./global-search"
import { globalSearchOpenAtom } from "./global-search-state"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const data = vi.hoisted(() => ({
  people: [] as unknown[],
  spaces: [] as unknown[],
  entries: [] as unknown[],
  openChat: vi.fn(),
  openProject: vi.fn(),
}))
vi.mock("../../lib/i18n", async (importOriginal) => ({ ...(await importOriginal<typeof import("../../lib/i18n")>()), useT: () => (key: string, vars?: Record<string, unknown>) => (vars ? `${key}:${JSON.stringify(vars)}` : key) }))
vi.mock("../../lib/trpc", () => ({
  trpc: {
    people: { list: { useQuery: () => ({ data: data.people }) } },
    diary: { spacesList: { useQuery: () => ({ data: data.spaces }) }, entriesList: { useQuery: () => ({ data: data.entries }) } },
  },
}))
vi.mock("../../components/ui/project-icon", () => ({ ProjectIcon: () => <i data-project-icon="" /> }))
vi.mock("../work-projects/use-work-projects-data", () => ({
  useWorkProjectsData: () => ({ isLoading: false, error: false, refetch: () => {}, projects: makeProjects(PROJECTS), chatsByProject: new Map() }),
}))
vi.mock("../sidebar/use-open-chat", () => ({ useOpenChat: () => data.openChat }))
vi.mock("../sidebar/use-open-project-chat", () => ({ useOpenProjectChat: () => data.openProject }))
const requestSettingsExit = vi.hoisted(() => vi.fn(() => true))
vi.mock("../settings/settings-editing", async (importOriginal) => ({ ...(await importOriginal<typeof import("../settings/settings-editing")>()), requestSettingsExit }))

let root: Root
let host: HTMLDivElement
beforeEach(() => {
  host = document.createElement("div")
  document.body.appendChild(host)
  root = createRoot(host)
  data.people = [{ id: "pe1", name: "Алёна Петрова", relationship: "friend" }]
  data.spaces = [{ id: "s1", name: "Работа" }]
  data.entries = [{ id: "e1", spaceId: "s1", title: "План на неделю", updatedAt: null, createdAt: null }]
  data.openChat.mockReset()
  data.openProject.mockReset()
  appStore.set(globalSearchOpenAtom, false)
  appStore.set(modulesConfigAtom, null)
  appStore.set(rootViewAtom, "workspace")
  appStore.set(desktopViewAtom, null)
  appStore.set(dashboardSectionAtom, "chat")
  appStore.set(selectedAgentChatIdAtom, null)
  appStore.set(selectedPersonIdAtom, null)
  appStore.set(documentNavigationRequestAtom, null)
  // after the atoms: leaving Settings through the atom asks the guard too
  requestSettingsExit.mockReset().mockReturnValue(true)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  document.body.innerHTML = ""
})

const mount = () => act(async () => root.render(<Provider store={appStore}><GlobalSearch /></Provider>))
const openIt = async () => { await mount(); await act(async () => appStore.set(globalSearchOpenAtom, true)) }
const field = () => document.querySelector<HTMLInputElement>('input[role="combobox"]')!
const dialog = () => document.querySelector('[role="dialog"]')
const options = () => Array.from(document.querySelectorAll<HTMLElement>('[role="option"]'))
const selected = () => options().find((el) => el.getAttribute("aria-selected") === "true")
const result = (key: string) => document.querySelector<HTMLElement>(`[data-result="${key}"]`)!
const type = (value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field(), value)
  field().dispatchEvent(new Event("input", { bubbles: true }))
})
const key = (name: string, target: Element = field()) => act(async () => void target.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true })))
const click = (el: Element) => act(async () => (el as HTMLElement).click())
const headers = () => Array.from(document.querySelectorAll("h3")).map((el) => el.textContent)

describe("GlobalSearch archived projects", () => {
  afterEach(() => toggleId(ARCHIVED_PROJECTS_KEY, "idle2", false))

  it("finds an archived project by name, marked «в архиве», and keeps it out of the recent ones", async () => {
    toggleId(ARCHIVED_PROJECTS_KEY, "idle2", true)
    await openIt()
    expect(result("project:idle2")).toBeNull()
    await type("orders")
    const found = result("project:idle2")
    expect(found).not.toBeNull()
    expect(found.textContent).toContain("shell.globalSearch.inArchive")
    await click(found)
    expect(data.openProject).toHaveBeenCalledWith("idle2")
  })

  it("lists live projects before archived ones, whatever the match", async () => {
    toggleId(ARCHIVED_PROJECTS_KEY, "idle1", true)
    // «Contour» (archived) and «Catalog» both contain «a»; the live one leads even though the archived name starts with... a later tier
    await openIt()
    await type("o")
    const projects = options().map((el) => el.dataset.result).filter((k) => k?.startsWith("project:"))
    expect(projects[projects.length - 1]).toBe("project:idle1")
    toggleId(ARCHIVED_PROJECTS_KEY, "idle1", false)
  })
})

describe("GlobalSearch", () => {
  it("draws nothing while closed, and opens from the atom with the field focused", async () => {
    await mount()
    expect(dialog()).toBeNull()
    await act(async () => appStore.set(globalSearchOpenAtom, true))
    expect(dialog()).not.toBeNull()
    expect(field().placeholder).toBe("shell.globalSearch.placeholder")
    expect(document.activeElement).toBe(field())
  })

  it("an empty query shows the recent chats, the recent projects and the sections, six at most with «Показать все N»", async () => {
    await openIt()
    expect(headers()).toEqual(["shell.globalSearch.groups.recentChats", "shell.globalSearch.groups.recentProjects", "shell.globalSearch.groups.sections"])
    const keys = options().map((el) => el.dataset.result ?? "more")
    expect(keys.filter((k) => k.startsWith("chat:"))).toHaveLength(5)
    expect(keys.filter((k) => k.startsWith("project:"))).toHaveLength(4)
    expect(keys.filter((k) => k.startsWith("section:"))).toHaveLength(6)
    expect(options()[options().length - 1]!.textContent).toMatch(/^shell\.globalSearch\.showAll:/)
    // the most recently active chat first
    expect(options()[0]!.dataset.result).toBe("chat:l1")
  })

  it("walks across the groups with the arrows (wrapping), and expands a group from its last row", async () => {
    await openIt()
    expect(selected()).toBe(options()[0])
    for (let i = 0; i < 5; i++) await key("ArrowDown")
    expect(selected()!.dataset.result).toMatch(/^project:/)
    await key("ArrowUp")
    expect(selected()!.dataset.result).toMatch(/^chat:/)
    for (let i = 0; i < 5; i++) await key("ArrowUp")
    // up from the first row wraps to the last one: «Показать все N» of the sections
    expect(selected()!.textContent).toMatch(/^shell\.globalSearch\.showAll:/)
    const before = options().length
    await key("Enter")
    expect(dialog()).not.toBeNull()
    expect(options().length).toBeGreaterThan(before - 1)
    expect(options().some((el) => el.textContent?.startsWith("shell.globalSearch.showAll"))).toBe(false)
  })

  it("highlights with the mouse as well, and opens a project's main chat on Enter or a click", async () => {
    await openIt()
    await type("cat")
    // «cat» is also a word in some settings' keywords: those come after the projects
    expect(headers()[0]).toBe("shell.globalSearch.groups.projects")
    expect(selected()!.dataset.result).toBe("project:wait1")
    await key("Enter")
    expect(data.openProject).toHaveBeenCalledWith("wait1")
    expect(appStore.get(globalSearchOpenAtom)).toBe(false)
    expect(dialog()).toBeNull()
    await act(async () => appStore.set(globalSearchOpenAtom, true))
    await type("cont")
    await act(async () => void result("project:idle1").dispatchEvent(new MouseEvent("mousemove", { bubbles: true })))
    expect(selected()).toBe(result("project:idle1"))
    await click(result("project:idle1"))
    expect(data.openProject).toHaveBeenLastCalledWith("idle1")
  })

  it("finds a chat by its name, with the project as context, and opens it", async () => {
    await openIt()
    await type("форма")
    expect(headers()).toEqual(["shell.globalSearch.groups.chats"])
    expect(result("chat:c2").textContent).toContain("Catalog")
    await key("Enter")
    expect(data.openChat).toHaveBeenCalledWith("c2")
    expect(dialog()).toBeNull()
  })

  it("never lists the main chat", async () => {
    await openIt()
    await type("главный")
    expect(result("chat:wait1-main")).toBeNull()
  })

  it("finds a person with ё = е, with the relation as context, and opens «Люди» with them selected", async () => {
    appStore.set(rootViewAtom, "workspace")
    await openIt()
    await type("алена")
    expect(result("person:pe1").textContent).toContain("Алёна Петрова")
    expect(result("person:pe1").textContent).toContain("shared.relationship.friend")
    await key("Enter")
    expect(appStore.get(rootViewAtom)).toBe("dashboard")
    expect(appStore.get(dashboardSectionAtom)).toBe("people")
    expect(appStore.get(selectedPersonIdAtom)).toBe("pe1")
  })

  it("finds a page by its title, with its space, and opens it in Spaces", async () => {
    await openIt()
    await type("план на")
    expect(result("page:e1").textContent).toContain('shell.globalSearch.pageContext:{"name":"Работа"}')
    await click(result("page:e1"))
    expect(appStore.get(documentNavigationRequestAtom)).toEqual({ spaceId: "s1", folderId: null, entryId: "e1", view: "editor" })
    expect(appStore.get(dashboardSectionAtom)).toBe("diary")
    expect(appStore.get(rootViewAtom)).toBe("dashboard")
  })

  it("leaves out people and pages when their modules are off", async () => {
    appStore.set(modulesConfigAtom, { modules: { people: "off", spaces: "off" }, rail: null, revision: 1, updatedAt: 0 })
    await openIt()
    await type("алена")
    expect(result("person:pe1")).toBeNull()
    await type("план на")
    expect(result("page:e1")).toBeNull()
  })

  it("opens a section, the board, «Все проекты» and Settings", async () => {
    await openIt()
    await type("calendar")
    await click(result("section:calendar"))
    expect(appStore.get(dashboardSectionAtom)).toBe("calendar")
    expect(appStore.get(rootViewAtom)).toBe("dashboard")
    await act(async () => { appStore.set(globalSearchOpenAtom, true) })
    await type("board")
    await click(result("section:board"))
    expect(appStore.get(desktopViewAtom)).toBe("board")
    await act(async () => { appStore.set(globalSearchOpenAtom, true); appStore.set(selectedAgentChatIdAtom, "c1") })
    await type("allprojects")
    await click(result("section:projects"))
    expect(appStore.get(desktopViewAtom)).toBeNull()
    expect(appStore.get(rootViewAtom)).toBe("workspace")
    expect(appStore.get(selectedAgentChatIdAtom)).toBeNull()
  })

  it("opens a setting on its own settings route", async () => {
    const page = SETTINGS_SECTIONS.find((item) => item.group === "general" && item.section === "appearance")!
    await openIt()
    await type(page.label)
    await click(result(`setting:general:appearance:`))
    expect(appStore.get(desktopViewAtom)).toBe("settings")
    expect(appStore.get(settingsRouteAtom)).toMatchObject({ group: "general" as SettingsGroupId, section: "appearance" })
    expect(dialog()).toBeNull()
  })

  it("every move out of Settings passes the guard; a refusal keeps the search open and leaves Settings as it is", async () => {
    appStore.set(desktopViewAtom, "settings")
    requestSettingsExit.mockReturnValue(false)
    await openIt()
    await type("calendar")
    await click(result("section:calendar"))
    expect(requestSettingsExit).toHaveBeenCalledTimes(1)
    expect(appStore.get(desktopViewAtom)).toBe("settings")
    expect(dialog()).not.toBeNull()
    requestSettingsExit.mockReturnValue(true)
    await click(result("section:calendar"))
    expect(appStore.get(desktopViewAtom)).toBeNull()
    expect(appStore.get(dashboardSectionAtom)).toBe("calendar")
    expect(dialog()).toBeNull()
  })

  it("says «Ничего не найдено» when nothing matches", async () => {
    await openIt()
    await type("ъъъъъ")
    expect(options()).toHaveLength(0)
    expect(dialog()!.textContent).toContain("shell.globalSearch.empty")
  })

  it("closes on Escape and on a click on the backdrop", async () => {
    await openIt()
    await key("Escape")
    expect(appStore.get(globalSearchOpenAtom)).toBe(false)
    expect(dialog()).toBeNull()
    await act(async () => appStore.set(globalSearchOpenAtom, true))
    await act(async () => void document.querySelector("[data-global-search]")!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })))
    expect(appStore.get(globalSearchOpenAtom)).toBe(false)
  })
})
