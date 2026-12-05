import { describe, expect, it } from "vitest"
import type { WpChat, WpProject } from "../../../../work-projects/work-projects-model"
import { chatStamp, dayTitle, projectInitials, projectLine, projectStatus, recentChats, sortDay, type DayItem } from "./format"

// Keys come back as they are, with the count appended, so the tests read the choice of key.
const t = ((key: string, params?: Record<string, unknown>) => (params?.count !== undefined ? `${key}:${params.count}` : key)) as never

const now = new Date(2026, 11, 5, 15, 0)
const chat = (id: string, state: WpChat["state"], updatedAt: Date | null = null, isMain = false): WpChat => ({ id, name: id, branch: null, updatedAt, state, isMain })
const project = (id: string, chats: WpChat[], tasks: { status: string }[] = []): WpProject => ({ project: { id, name: id, tasks } as never, chats, state: "idle", lastActivity: null })

describe("chatStamp", () => {
  it("shows the time today, «yesterday», then a short date", () => {
    expect(chatStamp(new Date(2026, 11, 5, 9, 12), t, "en-GB", now)).toBe("09:12")
    expect(chatStamp(new Date(2026, 11, 4, 23, 0), t, "en-GB", now)).toBe("phoneHome.yesterday")
    expect(chatStamp(new Date(2026, 11, 2, 12, 0), t, "en-GB", now)).toMatch(/2/)
    expect(chatStamp(new Date(2025, 5, 2, 12, 0), t, "en-GB", now)).toMatch(/2025/)
    expect(chatStamp(null, t, "en-GB", now)).toBe("")
  })
})

describe("dayTitle", () => {
  it("is a short weekday, the day and the month, capitalised", () => {
    expect(dayTitle(new Date(2026, 11, 5), "ru-RU")).toBe("Сб, 5 декабря")
    expect(dayTitle(new Date(2026, 11, 5), "en-US")).toMatch(/^Sat/)
  })
})

describe("projectInitials", () => {
  it("takes the first letters of up to two words", () => {
    expect(projectInitials("Gora Mobile")).toBe("GM")
    expect(projectInitials("Лендинг")).toBe("Л")
    expect(projectInitials("Личный бюджет")).toBe("ЛБ")
    expect(projectInitials("  ")).toBe("?")
  })
})

describe("project rows", () => {
  it("counts what runs and what waits, not the main chat as a chat", () => {
    const wp = project("p", [chat("main", "work", null, true), chat("a", "work"), chat("b", "wait"), chat("c", "idle")], [{ status: "running" }, { status: "done" }])
    expect(projectStatus(wp)).toEqual({ working: 2, waiting: 1, chats: 3, tasks: 1 })
  })
  it("says what runs and waits, else how big the project is", () => {
    expect(projectLine({ working: 2, waiting: 1, chats: 3, tasks: 0 }, t)).toEqual({ text: "phoneHome.chats.working:2 · phoneHome.chats.waiting:1", working: true })
    expect(projectLine({ working: 0, waiting: 1, chats: 3, tasks: 0 }, t).working).toBe(false)
    expect(projectLine({ working: 0, waiting: 0, chats: 4, tasks: 0 }, t).text).toBe("phoneHome.chats.chatCount:4 · phoneHome.chats.noTasks")
    expect(projectLine({ working: 0, waiting: 0, chats: 4, tasks: 2 }, t).text).toBe("phoneHome.chats.chatCount:4 · phoneHome.chats.taskCount:2")
  })
})

describe("recentChats", () => {
  it("lists chats of all projects newest first, without main chats, within the limit", () => {
    const a = project("a", [chat("main", "idle", new Date(2026, 11, 5), true), chat("a1", "idle", new Date(2026, 11, 1))])
    const b = project("b", [chat("b1", "idle", new Date(2026, 11, 3)), chat("b2", "idle", null)])
    expect(recentChats([a, b]).map((row) => row.chat.id)).toEqual(["b1", "a1", "b2"])
    expect(recentChats([a, b], 2)).toHaveLength(2)
  })
})

describe("sortDay", () => {
  const item = (key: string, at: number): DayItem => ({ key, kind: "event", time: "", title: key, sub: "", urgent: false, done: false, streak: null, sourceId: null, at })
  it("puts timed items first by time, the rest after in their order", () => {
    expect(sortDay([item("x", 0), item("late", 20), item("y", 0), item("early", 10)]).map((row) => row.key)).toEqual(["early", "late", "x", "y"])
  })
})
