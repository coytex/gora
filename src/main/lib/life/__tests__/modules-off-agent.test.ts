import { beforeEach, describe, expect, it, vi } from "vitest"
import { initTRPC } from "@trpc/server"
import { z } from "zod"
import type { ModuleId } from "../../../../shared/modules"

const off = new Set<ModuleId>()
vi.mock("../../modules/config", () => ({ moduleOn: (id: ModuleId) => !off.has(id), readModulesConfig: () => ({ modules: {} }) }))

const { hubToolDefinitions } = await import("../hub-tools")
const { buildHubSystemPrompt, formatDigestJson } = await import("../hub-prompt")
const { createHubGoraToolHandler, hubGoraToolDescription } = await import("../hub-gora-tool")
const { lockedHubTools } = await import("../locked-turn")

beforeEach(() => off.clear())

const names = () => hubToolDefinitions({ sourceChatId: "hub" } as never).map((t) => t.name)
const digest = { habitsDue: [{ name: "Бег" }], diaryStreak: 4, followUpsDue: [{ name: "Борис" }] }

describe("hub tools of modules that are off", () => {
  it("are absent from the definitions, evaluated on every call", () => {
    expect(names()).toEqual(expect.arrayContaining(["people", "habits", "goals", "diary", "liabilities", "gora", "reminders", "memory_graph"]))
    off.add("people")
    expect(names()).not.toContain("people")
    expect(names()).toContain("habits")
    off.add("growth"); off.add("spaces"); off.add("finance")
    const now = names()
    for (const gone of ["habits", "goals", "diary", "liabilities"]) expect(now).not.toContain(gone)
    expect(now).toEqual(expect.arrayContaining(["gora", "documents", "reminders", "memory_graph", "evo_memory", "weather"]))
    off.clear()
    expect(names()).toContain("liabilities")
  })

  it("the locked-phone allowlist skips habits and notes", () => {
    const keys = () => Object.keys(lockedHubTools({ sourceChatId: "hub", deviceContext: { timeZone: "UTC", platform: "android", locked: true } as never }))
    expect(keys()).toEqual(expect.arrayContaining(["habits", "notes", "today", "reminders"]))
    off.add("growth"); off.add("spaces")
    expect(keys()).not.toContain("habits")
    expect(keys()).not.toContain("notes")
    expect(keys()).toEqual(expect.arrayContaining(["today", "reminders", "weather"]))
  })
})

describe("gora tool sections", () => {
  const t = initTRPC.create()
  const router = t.router({ accountsList: t.procedure.query(() => []), list: t.procedure.query(() => []) })
  const run = (input: unknown) => createHubGoraToolHandler("hub", { isActiveHub: () => true, loadSection: async () => router, isModuleOn: (id) => !off.has(id) })(input)
  const parse = (r: { content: { text: string }[] }) => JSON.parse(r.content[0]!.text)
  void z

  it("the catalog lists only sections of modules that are on, and a call into an off one is refused", async () => {
    off.add("finance"); off.add("boards"); off.add("spaces"); off.add("calendar")
    const catalog = parse(await run({ action: "catalog" }))
    expect(Object.keys(catalog.sections)).toEqual(["reminders", "agents", "subagents", "systemAgents"])
    expect(JSON.stringify(catalog.otherTools)).not.toContain("diary")
    const refused = await run({ action: "call", section: "finance", operation: "accountsList" })
    expect(refused.isError).toBe(true)
    expect(parse(refused).error).toMatch(/turned off/)
    expect((await run({ action: "call", section: "library", operation: "overview" })).isError).toBe(true)
    expect((await run({ action: "call", section: "reminders", operation: "list" })).isError).toBeUndefined()
  })

  it("the finance guidance leaves the description with the module", () => {
    expect(hubGoraToolDescription(() => true)).toContain("finance.transactionsCreate")
    expect(hubGoraToolDescription((id) => id !== "finance")).not.toMatch(/finance|₽/i)
  })
})

describe("hub prompt", () => {
  const prompt = (disabled: ModuleId[]) => buildHubSystemPrompt({ digest, modules: (id) => !disabled.includes(id) })

  it("everything on: the module text is there", () => {
    const p = prompt([])
    for (const text of ["`diary`", "`habits`", "`goals`", "`people`", "`liabilities`", "Spending: always know", "| Person + fact", "| Goal change", "Feelings belong in diary", "habitsDue", "diaryStreak", "followUpsDue", "calendar (events accept", "finance, boards, spaces, library"]) expect(p).toContain(text)
    expect(p).toBe(buildHubSystemPrompt({ digest }))
  })

  it("an off module is not mentioned at all, memory rules stay", () => {
    const p = prompt(["people", "growth", "spaces", "finance", "calendar", "boards"])
    for (const text of ["diary", "habit", "goals", "people", "liabilit", "Spending", "Person +", "Goal change", "Feelings", "dossier", "followUps", "alertMinutes", "finance", "boards"]) expect(p, text).not.toMatch(new RegExp(text, "i"))
    expect(p).toContain("memory_graph")
    expect(p).toContain("## memory_graph rules")
    expect(p).toContain("| Durable self-fact")
    expect(p).toContain("reminders")
  })

  it("each module takes only its own text", () => {
    expect(prompt(["finance"])).not.toContain("liabilities")
    expect(prompt(["finance"])).toContain("`habits`")
    expect(prompt(["growth"])).not.toContain("`goals`")
    expect(prompt(["growth"])).toContain("`people`")
  })

  it("the digest leaves out the fields of off modules", () => {
    expect(JSON.parse(formatDigestJson(digest, () => true))).toEqual({ habitsDue: ["Бег"], diaryStreak: 4, followUpsDue: ["Борис"] })
    expect(JSON.parse(formatDigestJson(digest, (id) => id !== "growth"))).toEqual({ diaryStreak: 4, followUpsDue: ["Борис"] })
    expect(JSON.parse(formatDigestJson(digest, (id) => id !== "spaces" && id !== "people"))).toEqual({ habitsDue: ["Бег"] })
  })
})
