import { describe, expect, it } from "vitest"
import type { WpChat, WpProject } from "../../../../work-projects/work-projects-model"
import { ageParts, buildAgentsSheetModel } from "./agents-model"

const NOW = Date.parse("2026-12-05T12:00:00Z")
const ago = (minutes: number) => new Date(NOW - minutes * 60_000)
const chat = (id: string, state: WpChat["state"], minutes: number | null, isMain = false): WpChat => ({ id, name: id, branch: null, updatedAt: minutes === null ? null : ago(minutes), state, isMain })
const project = (id: string, chats: WpChat[]): WpProject => ({ project: { id, name: `P-${id}` } as WpProject["project"], chats, state: "idle", lastActivity: null })

describe("buildAgentsSheetModel", () => {
  const model = buildAgentsSheetModel([
    project("a", [chat("a-main", "work", null, true), chat("a1", "wait", 14), chat("a2", "work", 21), chat("a3", "idle", 90), chat("a4", "idle", 60 * 30)]),
    project("b", [chat("b1", "idle", 5), chat("b-main", "idle", 3, true)]),
  ], NOW)

  it("lists waiting rows first, then running", () => {
    expect(model.active.map((r) => r.chatId)).toEqual(["a1", "a-main", "a2"])
    expect(model.waiting).toBe(1)
    expect(model.running).toBe(2)
  })
  it("lists only recently finished non-main chats, newest first", () => {
    expect(model.finished.map((r) => r.chatId)).toEqual(["b1", "a3"])
    expect(model.finished.every((r) => r.state === "done")).toBe(true)
  })
  it("marks the main chat (the only stoppable one) and gives it no name", () => {
    const main = model.active.find((r) => r.chatId === "a-main")!
    expect(main.isMain).toBe(true)
    expect(main.chatName).toBeNull()
  })
  it("caps the finished list", () => {
    const many = project("c", Array.from({ length: 9 }, (_, i) => chat(`c${i}`, "idle", i + 1)))
    expect(buildAgentsSheetModel([many], NOW).finished).toHaveLength(5)
  })
  it("is empty with nothing going on", () => {
    expect(buildAgentsSheetModel([], NOW)).toEqual({ active: [], finished: [], waiting: 0, running: 0 })
  })
})

describe("ageParts", () => {
  it("picks minutes, hours or days", () => {
    expect(ageParts(ago(0), NOW)).toEqual({ unit: "min", n: 1 })
    expect(ageParts(ago(14), NOW)).toEqual({ unit: "min", n: 14 })
    expect(ageParts(ago(180), NOW)).toEqual({ unit: "hour", n: 3 })
    expect(ageParts(ago(60 * 48), NOW)).toEqual({ unit: "day", n: 2 })
    expect(ageParts(null, NOW)).toBeNull()
  })
})
