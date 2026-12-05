import { describe, expect, it } from "vitest"
import {
  entryFromHash,
  entryHash,
  initialSnapshot,
  planClose,
  planPush,
  planSegment,
  planSwitchTab,
  sectionTab,
  stackForLink,
  topOf,
  type NavSnapshot,
  type PhoneEntry,
} from "./phone-model"

const project = (over: Partial<Extract<PhoneEntry, { kind: "project" }>> = {}): PhoneEntry => ({ kind: "project", tab: "chats", projectId: "p1", chatId: "c1", segment: "chat", sub: null, ...over })
const snap = (...stack: PhoneEntry[]): NavSnapshot => ({ stack, sheets: 0 })

describe("hash <-> entry", () => {
  it("round-trips every kind of place", () => {
    const entries: PhoneEntry[] = [
      { kind: "tab", tab: "services" },
      { kind: "chat", tab: "chats" },
      project(),
      project({ chatId: null }),
      project({ segment: "preview" }),
      project({ segment: "project", sub: "files" }),
      { kind: "section", tab: "services", section: "files" },
      { kind: "section", tab: "spaces", section: "diary" },
      { kind: "view", tab: "services", view: "settings" },
      { kind: "screen", tab: "services", id: "search" },
      { kind: "screen", tab: "services", id: "space-page", params: { id: "a b", n: "1" } },
    ]
    for (const entry of entries) expect(entryFromHash(entryHash(entry))).toMatchObject({ ...entry, tab: expect.any(String) })
  })

  it("keeps the old readable links working and ignores what is not a place", () => {
    expect(entryHash(project())).toBe("#/p/p1/c1")
    expect(entryFromHash("#/projects")).toEqual({ kind: "tab", tab: "chats" })
    expect(entryFromHash("#/settings")).toMatchObject({ kind: "view", view: "settings" })
    expect(entryFromHash("#token=abc")).toBeNull()
    expect(entryFromHash("")).toBeNull()
    expect(entryFromHash("#/nonsense")).toBeNull()
  })

  it("opens a deep link on top of its tab root so Back never leaves the app", () => {
    expect(stackForLink(project())).toEqual([{ kind: "tab", tab: "chats" }, project()])
    expect(stackForLink({ kind: "tab", tab: "home" })).toEqual([{ kind: "tab", tab: "home" }])
    expect(sectionTab("diary")).toBe("spaces")
    expect(sectionTab("files")).toBe("services")
  })
})

describe("tab switching", () => {
  it("a tap on the active root does nothing; another tab is a new step", () => {
    expect(planSwitchTab(initialSnapshot("home"), "home")).toEqual({ how: "noop" })
    const t = planSwitchTab(initialSnapshot("home"), "chats")
    expect(t).toMatchObject({ how: "push" })
    expect(t.how === "push" && topOf(t.snapshot)).toEqual({ kind: "tab", tab: "chats" })
  })

  it("a tap on the active tab pops to its root when the root is in the stack", () => {
    const s = snap({ kind: "tab", tab: "home" }, { kind: "tab", tab: "services" }, { kind: "section", tab: "services", section: "files" }, { kind: "view", tab: "services", view: "settings" })
    expect(planSwitchTab(s, "services")).toEqual({ how: "back", steps: 2 })
  })

  it("a tab whose root is not below pushes a fresh root", () => {
    const s = snap({ kind: "section", tab: "services", section: "files" })
    expect(planSwitchTab(s, "services")).toMatchObject({ how: "push" })
  })
})

describe("project segments", () => {
  const base = snap({ kind: "tab", tab: "chats" }, project())

  it("chat -> another segment is a step, between non-chat segments it rewrites", () => {
    const first = planSegment(base, "preview")
    expect(first.how).toBe("push")
    const s1 = first.how === "push" ? first.snapshot : base
    expect(s1.stack).toHaveLength(3)
    const second = planSegment(s1, "tasks")
    expect(second.how).toBe("replace")
    const s2 = second.how === "replace" ? second.snapshot : s1
    expect(s2.stack).toHaveLength(3)
    expect(topOf(s2)).toMatchObject({ segment: "tasks" })
  })

  it("back to Чат pops the chat step; the same segment is a noop", () => {
    const onPreview = snap({ kind: "tab", tab: "chats" }, project(), project({ segment: "preview" }))
    expect(planSegment(onPreview, "chat")).toEqual({ how: "back", steps: 1 })
    expect(planSegment(onPreview, "preview")).toEqual({ how: "noop" })
  })

  it("a project opened straight on a segment rewrites to chat instead of popping out", () => {
    const direct = snap({ kind: "tab", tab: "chats" }, project({ segment: "preview" }))
    expect(planSegment(direct, "chat")).toMatchObject({ how: "replace" })
  })
})

describe("close and double taps", () => {
  it("✕ is one step back; a lone deep-linked screen goes to its tab root", () => {
    expect(planClose(snap({ kind: "tab", tab: "chats" }, project()))).toEqual({ how: "back", steps: 1 })
    expect(planClose(snap(project()))).toMatchObject({ how: "replace", snapshot: { stack: [{ kind: "tab", tab: "chats" }] } })
    expect(planClose(initialSnapshot())).toEqual({ how: "noop" })
  })

  it("pushing the place you are on adds no history step", () => {
    expect(planPush(snap({ kind: "tab", tab: "chats" }, project()), project())).toEqual({ how: "noop" })
  })
})
