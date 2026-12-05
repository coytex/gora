import { describe, expect, it } from "vitest"
import { filterCounts, filterProjects, formatAgo, groupChats, listedChats, pinnedProjectsFirst, projectMatches, switcherChats } from "../work-projects-model"
import { NOW, PROJECTS, makeProjects } from "./fixtures"

const t = (key: string, params?: Record<string, unknown>) => `${key}${params ? JSON.stringify(params) : ""}`

describe("work projects model", () => {
  const all = makeProjects(PROJECTS)

  it("a project waits if any chat waits, works if any works, else idles", () => {
    const states = Object.fromEntries(all.map((wp) => [wp.project.name, wp.state]))
    expect(states).toEqual({ Contour: "idle", Catalog: "wait", Helpdesk: "work", orders: "idle" })
  })

  it("orders waiting, then working, then by last activity", () => {
    expect(filterProjects(all, "all", "").map((wp) => wp.project.name)).toEqual(["Catalog", "Helpdesk", "orders", "Contour"])
  })

  it("pinned projects lead in pin order, also inside a filter or a search", () => {
    expect(filterProjects(all, "all", "", ["idle2", "idle1"]).map((wp) => wp.project.name)).toEqual(["orders", "Contour", "Catalog", "Helpdesk"])
    expect(filterProjects(all, "wait", "", ["idle2"]).map((wp) => wp.project.name)).toEqual(["Catalog"])
    expect(pinnedProjectsFirst(all, []).map((wp) => wp.project.id)).toEqual(all.map((wp) => wp.project.id))
  })

  it("counts and filters by state", () => {
    expect(filterCounts(all)).toEqual({ all: 4, wait: 1, work: 1 })
    expect(filterProjects(all, "wait", "").map((wp) => wp.project.name)).toEqual(["Catalog"])
    expect(filterProjects(all, "work", "").map((wp) => wp.project.name)).toEqual(["Helpdesk"])
  })

  it("searches the project name and every chat name", () => {
    expect(filterProjects(all, "all", "cont").map((wp) => wp.project.name)).toEqual(["Contour"])
    expect(filterProjects(all, "all", "договора").map((wp) => wp.project.name)).toEqual(["Helpdesk"])
    expect(projectMatches(all[0]!, "   ")).toBe(true)
    expect(filterProjects(all, "all", "нет такого")).toEqual([])
  })

  it("keeps the main chat in the project (it carries the state) but not in the lists; groups the chats by state, pinned first", () => {
    const catalog = all.find((wp) => wp.project.id === "wait1")!
    expect(catalog.chats[0]).toMatchObject({ id: "wait1-main", isMain: true, name: "Главный чат" })
    const groups = groupChats(catalog.chats)
    expect(groups.wait.map((chat) => chat.id)).toEqual(["c1"])
    expect(groups.work.map((chat) => chat.id)).toEqual(["c3"])
    expect(groups.idle.map((chat) => chat.id)).toEqual(["c2"])
    expect(groupChats(catalog.chats, new Set(["c2"])).idle.map((chat) => chat.id)).toEqual(["c2"])
    expect(listedChats(catalog.chats).map((chat) => chat.id).sort()).toEqual(["c1", "c2", "c3"])
  })

  it("lists waiting chats first in the switcher and narrows them by a search", () => {
    const catalog = all.find((wp) => wp.project.id === "wait1")!
    expect(switcherChats(catalog.chats, "", "Новый чат").map((chat) => chat.id)).toEqual(["c1", "c3", "c2"])
    expect(switcherChats(catalog.chats, "форма", "Новый чат").map((chat) => chat.id)).toEqual(["c2"])
  })

  it("writes the last activity in short units", () => {
    const at = (ms: number) => new Date(NOW - ms)
    expect(formatAgo(at(10_000), t, NOW)).toBe("shell.sidebar.ago.now")
    expect(formatAgo(at(12 * 60_000), t, NOW)).toBe('shell.sidebar.ago.minutes{"n":12}')
    expect(formatAgo(at(3 * 86_400_000), t, NOW)).toBe('shell.sidebar.ago.days{"n":3}')
    expect(formatAgo(null, t, NOW)).toBe("")
  })
})
