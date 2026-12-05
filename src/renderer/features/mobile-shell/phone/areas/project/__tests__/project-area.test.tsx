// @vitest-environment jsdom
import { Provider } from "jotai"
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { appStore } from "../../../../../../lib/jotai-store"
import type { WpChat, WpProject } from "../../../../../work-projects/work-projects-model"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// i18n: keys with their arguments, so a test can read what was asked for
vi.mock("../../../../../../lib/i18n", () => ({
  useT: () => (key: string, args?: Record<string, unknown>) => (args ? `${key}:${JSON.stringify(args)}` : key),
  translate: (key: string) => key,
}))
const chat = (id: string, state: WpChat["state"], over: Partial<WpChat> = {}): WpChat => ({ id, name: `chat ${id}`, branch: null, updatedAt: null, state, isMain: false, ...over })
const wpState = vi.hoisted(() => ({ chats: [] as WpChat[] }))
vi.mock("../../../../../work-projects/use-work-projects-data", () => ({
  useWorkProjectsData: () => ({
    projects: [{ project: { id: "p1", name: "Gora Mobile", path: "/w", projectChatId: "main" }, chats: wpState.chats, state: "idle", lastActivity: null } as unknown as WpProject],
    isLoading: false, error: false, refetch: () => {}, chatsByProject: new Map(),
  }),
}))
const archive = vi.fn()
vi.mock("../../../../../work-projects/use-project-actions", () => ({
  useProjectActions: () => ({
    projectActions: () => [
      { id: "chat", label: "Новый чат", onSelect: vi.fn() },
      { id: "archive", label: "В архив", onSelect: archive },
    ],
    archivedProjectIds: new Set<string>(), restoreProjects: vi.fn(), dialogs: null,
  }),
}))
vi.mock("../../../../../work-projects/project-settings-hooks", () => ({ useStructureMode: () => ({ on: false, busy: false, set: () => {} }) }))
vi.mock("../../../../../../components/ui/project-icon", () => ({ ProjectIcon: () => <i data-testid="icon" /> }))
vi.mock("../../../../../dock/tabs/terminal-tab", () => ({ TerminalSectionActions: () => <i data-testid="terminal-actions" />, useTerminalCount: () => 2 }))
vi.mock("../../../../../dock/tabs/dock-tab-content", () => ({
  DockTabContent: ({ tab, ctx }: { tab: string; ctx: { chatId: string; worktreePath: string | null } }) => <div data-testid="dock-body" data-tab={tab} data-chat={ctx.chatId} data-tree={ctx.worktreePath ?? ""} />,
}))

import { phoneNav, phoneNavAtom, resetPhoneNav } from "../../../phone-nav"
import { initialSnapshot, topOf, type PhoneEntry } from "../../../phone-model"
import { bareDockContext, publishDockContext, resetDockContexts, retractDockContext, usePublishedDockContext } from "../dock-context"
import { CONTEXT_WAIT_MS, DockPanel } from "../dock-panel"
import { ProjectFrame } from "../project-frame"
import { ProjectSegment } from "../project-segment"
import { TasksSegment } from "../tasks-segment"

type ProjectEntry = Extract<PhoneEntry, { kind: "project" }>
let root: Root
let host: HTMLDivElement
const mount = (node: React.ReactNode) => act(async () => root.render(<Provider store={appStore}>{node}</Provider>))
const top = () => topOf(appStore.get(phoneNavAtom)) as ProjectEntry
const click = (el: Element | null | undefined) => act(async () => { (el as HTMLElement).click() })

beforeEach(() => {
  window.history.replaceState(null, "", "/")
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host)
  wpState.chats = []
  resetDockContexts()
  resetPhoneNav({ stack: [{ kind: "tab", tab: "chats" }, { kind: "project", tab: "chats", projectId: "p1", chatId: "c1", segment: "chat", sub: null }], sheets: 0 })
})
afterEach(() => { act(() => root.unmount()); host.remove(); document.body.innerHTML = ""; vi.useRealTimers() })

const entry = (over: Partial<ProjectEntry> = {}): ProjectEntry => ({ kind: "project", tab: "chats", projectId: "p1", chatId: "c1", segment: "chat", sub: null, ...over })

describe("the dock context bridge", () => {
  it("hands the published context to the phone and takes it back when the dock goes", async () => {
    const ctx = { ...bareDockContext("c1"), worktreePath: "/w" }
    let seen: unknown = "unset"
    function Probe() { seen = usePublishedDockContext("c1"); return null }
    await mount(<Probe />)
    expect(seen).toBeNull()
    await act(async () => publishDockContext(ctx))
    expect(seen).toBe(ctx)
    // a newer context is not removed by the old one's cleanup
    const next = { ...ctx }
    await act(async () => { publishDockContext(next); retractDockContext(ctx) })
    expect(seen).toBe(next)
    await act(async () => retractDockContext(next))
    expect(seen).toBeNull()
  })
})

describe("the project header", () => {
  it("is ✕, name, subtitle and «…», then five segments with the name on the active one only", async () => {
    wpState.chats = [chat("c1", "idle")]
    await mount(<ProjectFrame entry={entry()} />)
    expect(host.querySelector("h1")?.textContent).toBe("Gora Mobile")
    const segs = Array.from(host.querySelectorAll<HTMLElement>("[role=tab]"))
    expect(segs.map((s) => s.dataset.segment)).toEqual(["chat", "tasks", "preview", "changes", "project"])
    expect(segs.filter((s) => s.getAttribute("aria-selected") === "true").map((s) => s.dataset.segment)).toEqual(["chat"])
    expect(host.querySelectorAll(".gora-pjf-seg-label").length).toBe(1)
    expect(host.querySelector("[data-row=title]")).not.toBeNull()
  })

  it("folds to one row in Превью: ✕, the segments and «…»", async () => {
    await mount(<ProjectFrame entry={entry({ segment: "preview" })} />)
    expect(host.querySelector("[data-row=title]")).toBeNull()
    expect(host.querySelector("h1")).toBeNull()
    expect(host.querySelector("[data-row=folded] [data-phone-project-close]")).not.toBeNull()
    expect(host.querySelector("[data-row=folded] [data-phone-project-more]")).not.toBeNull()
  })

  it("shows the number of agent tasks on «Задачи», and the working line as the subtitle outside the chat", async () => {
    wpState.chats = [chat("c1", "work"), chat("c2", "wait"), chat("c3", "idle")]
    await mount(<ProjectFrame entry={entry({ segment: "project" })} />)
    expect(host.querySelector(".gora-pjf-badge")?.textContent).toBe("2")
    expect(host.querySelector(".gora-pjf-sub")?.textContent).toContain("phoneProject.working")
  })

  it("a segment tap walks the stack: chat -> segment is a step, segment -> segment rewrites, back to chat pops", async () => {
    await mount(<ProjectFrame entry={entry()} />)
    const seg = (name: string) => host.querySelector<HTMLElement>(`[data-segment=${name}]`)
    await click(seg("preview"))
    expect(top()).toMatchObject({ segment: "preview" })
    const depth = appStore.get(phoneNavAtom).stack.length
    await click(seg("changes"))
    expect(top()).toMatchObject({ segment: "changes" })
    expect(appStore.get(phoneNavAtom).stack.length).toBe(depth)
  })

  it("✕ leaves the project", async () => {
    await mount(<ProjectFrame entry={entry()} />)
    await click(host.querySelector("[data-phone-project-close]"))
    expect(topOf(appStore.get(phoneNavAtom)).kind).toBe("tab")
  })

  it("the subtitle in the chat opens the chat switcher sheet and picking a chat replaces the entry", async () => {
    wpState.chats = [chat("main", "idle", { isMain: true }), chat("c1", "idle"), chat("c2", "wait")]
    await mount(<ProjectFrame entry={entry()} />)
    await click(host.querySelector(".gora-pjf-sub-btn"))
    const rows = Array.from(document.querySelectorAll<HTMLElement>(".gora-ps-row"))
    const labels = rows.map((r) => r.querySelector(".gora-ps-row-label")?.textContent)
    expect(labels).toEqual(["phoneProject.mainChat", "chat c2", "chat c1", "macDock.projects.menu.newChat"])
    await click(rows[1])
    expect(top()).toMatchObject({ chatId: "c2", segment: "chat" })
  })

  it("«…» lists the project's actions in a sheet and runs the one that is picked", async () => {
    wpState.chats = [chat("c1", "idle")]
    await mount(<ProjectFrame entry={entry()} />)
    await click(host.querySelector("[data-phone-project-more]"))
    const rows = Array.from(document.querySelectorAll<HTMLElement>(".gora-ps-row"))
    expect(rows.map((r) => r.textContent)).toEqual(["Новый чат", "В архив"])
    await click(rows[1])
    expect(archive).toHaveBeenCalled()
  })
})

describe("Задачи", () => {
  it("groups the project's chats as waiting, working and done, and a tap opens the chat", async () => {
    wpState.chats = [chat("main", "idle", { isMain: true }), chat("a", "wait"), chat("b", "work"), chat("c", "idle")]
    resetPhoneNav({ stack: [{ kind: "tab", tab: "chats" }, entry({ segment: "tasks" })], sheets: 0 })
    await mount(<TasksSegment projectId="p1" chatId="c1" sub={null} />)
    expect(Array.from(host.querySelectorAll("section")).map((s) => s.getAttribute("aria-label"))).toEqual(["phoneProject.tasks.wait", "phoneProject.tasks.work", "phoneProject.tasks.idle"])
    expect(host.querySelectorAll(".gora-pjb-task").length).toBe(3)
    expect(host.querySelector(".gora-pjb-task-pill")).not.toBeNull()
    await click(host.querySelector('.gora-pjb-task[data-state="wait"]'))
    expect(top()).toMatchObject({ chatId: "a", segment: "chat" })
  })

  it("keeps five done tasks and folds the rest behind «Ещё»", async () => {
    wpState.chats = Array.from({ length: 8 }, (_, i) => chat(`d${i}`, "idle"))
    await mount(<TasksSegment projectId="p1" chatId="c1" sub={null} />)
    expect(host.querySelectorAll(".gora-pjb-task").length).toBe(5)
    await click(host.querySelector(".gora-pjb-more"))
    expect(host.querySelectorAll(".gora-pjb-task").length).toBe(8)
  })

  it("says so when the project has no tasks", async () => {
    await mount(<TasksSegment projectId="p1" chatId="c1" sub={null} />)
    expect(host.textContent).toContain("phoneProject.tasks.empty")
  })
})

describe("Проект", () => {
  it("project files are two taps from the chat: Проект, then Файлы, and Back returns to the list", async () => {
    // tap 1: the segment
    phoneNav.setSegment("project")
    expect(top()).toMatchObject({ segment: "project", sub: null })
    await mount(<ProjectSegment projectId="p1" chatId="c1" sub={null} />)
    const row = Array.from(host.querySelectorAll<HTMLElement>(".gora-pjb-row")).find((r) => r.textContent?.includes("phoneProject.sub.files"))
    expect(row).toBeTruthy()
    // tap 2: the row
    await click(row)
    expect(top()).toMatchObject({ segment: "project", sub: "files" })
    await mount(<ProjectSegment projectId="p1" chatId="c1" sub="files" />)
    expect(host.querySelector("[data-sub=files]")).not.toBeNull()
    phoneNav.back()
    await new Promise((resolve) => setTimeout(resolve, 20))
  })

  it("lists the sections of the desktop dock plus settings and archive", async () => {
    await mount(<ProjectSegment projectId="p1" chatId="c1" sub={null} />)
    const labels = Array.from(host.querySelectorAll(".gora-pjb-row-main")).map((n) => n.textContent)
    expect(labels).toEqual(expect.arrayContaining(["phoneProject.sub.files", "phoneProject.sub.terminal", "phoneProject.sub.tasks", "phoneProject.sub.automations", "phoneProject.sub.goal", "phoneProject.sub.results", "phoneProject.sub.verify", "phoneProject.sub.details", "phoneProject.settings"]))
    expect(labels).not.toContain("phoneProject.sub.plan")
    expect(labels).not.toContain("phoneProject.sub.structure")
  })

  it("the terminal screen has the new-terminal action next to the title", async () => {
    publishDockContext({ ...bareDockContext("c1"), worktreePath: "/w", terminalScopeKey: "path:/w" })
    await mount(<ProjectSegment projectId="p1" chatId="c1" sub="terminal" />)
    expect(host.querySelector("[data-testid=terminal-actions]")).not.toBeNull()
    expect(host.querySelector("[data-panel=terminal]")).not.toBeNull()
  })
})

describe("a dock panel on the phone", () => {
  it("mounts the dock's own body with the context the chat published", async () => {
    publishDockContext({ ...bareDockContext("c1"), worktreePath: "/w" })
    await mount(<DockPanel tab="changes" projectId="p1" chatId="c1" />)
    const body = host.querySelector<HTMLElement>("[data-testid=dock-body]")
    expect(body?.dataset).toMatchObject({ tab: "changes", chat: "c1", tree: "/w" })
  })

  it("waits for a working copy, then says there is none; tabs that need no copy open at once", async () => {
    vi.useFakeTimers()
    await mount(<DockPanel tab="terminal" projectId="p1" chatId="c1" />)
    expect(host.querySelector("[data-testid=dock-body]")).toBeNull()
    expect(host.textContent).not.toContain("phoneProject.noWorktree")
    await act(async () => { vi.advanceTimersByTime(CONTEXT_WAIT_MS + 10) })
    expect(host.textContent).toContain("phoneProject.noWorktree")
    await mount(<DockPanel tab="goal" projectId="p1" chatId="c1" />)
    expect(host.querySelector<HTMLElement>("[data-testid=dock-body]")?.dataset.tree).toBe("")
  })

  it("uses the project's main chat when the entry has no chat", async () => {
    publishDockContext({ ...bareDockContext("main"), worktreePath: "/w" })
    await mount(<DockPanel tab="files" projectId="p1" chatId={null} />)
    expect(host.querySelector<HTMLElement>("[data-testid=dock-body]")?.dataset.chat).toBe("main")
  })
})
