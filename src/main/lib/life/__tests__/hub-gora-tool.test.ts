import { describe, expect, it, vi } from "vitest"
import { initTRPC } from "@trpc/server"
import { z } from "zod"
import { createHubGoraToolHandler } from "../hub-gora-tool"

const t = initTRPC.create()
function fixture(isHub = true) {
  const save = vi.fn((input) => input)
  const router = t.router({
    eventsList: t.procedure.input(z.object({ from: z.number().optional() })).query(() => []),
    entriesList: t.procedure.input(z.object({})).query(() => []),
    eventsCreate: t.procedure.input(z.object({ title: z.string().min(1), startAt: z.number() })).mutation(({ input }) => save(input)),
    eventsUpdate: t.procedure.input(z.object({ id: z.string(), title: z.string() })).mutation(({ input }) => save(input)),
    eventsDelete: t.procedure.input(z.object({ id: z.string() })).mutation(({ input }) => save(input)),
    credentials: t.procedure.query(() => "secret"),
  })
  const loadSection = vi.fn(async () => router)
  return { save, loadSection, run: createHubGoraToolHandler("hub", { isActiveHub: () => isHub, loadSection }) }
}
const payload = (r: { content: { text: string }[] }) => JSON.parse(r.content[0].text)

describe("Hub section tool", () => {
  it("rejects non-Hub and archived sources before loading a section", async () => {
    const f = fixture(false)
    expect((await f.run({ action: "call", section: "calendar", operation: "eventsDelete", input: { id: "x" } })).isError).toBe(true)
    expect(f.loadSection).not.toHaveBeenCalled()
  })
  it("discovers real operation schemas without executing them", async () => {
    const f = fixture()
    const catalog = payload(await f.run({ action: "catalog", section: "calendar" }))
    const create = catalog.operations.find((x: any) => x.operation === "eventsCreate")
    expect(create.kind).toBe("mutation")
    expect(create.inputSchema.required).toEqual(["title", "startAt"])
    expect(f.save).not.toHaveBeenCalled()
  })
  it("reuses the existing router validation and returns confirmed results", async () => {
    const f = fixture()
    expect((await f.run({ action: "call", section: "calendar", operation: "eventsCreate", input: { title: "" } })).isError).toBe(true)
    expect(f.save).not.toHaveBeenCalled()
    const input = { title: "Synthetic event", startAt: 1234 }
    expect(payload(await f.run({ action: "call", section: "calendar", operation: "eventsCreate", input })).result).toEqual(input)
    expect(f.save).toHaveBeenCalledOnce()
  })
  it("speaks major units for finance while the service stores kopecks", async () => {
    const stored = vi.fn((input) => ({ id: "t1", ...input, date: new Date(0) }))
    const router = t.router({
      transactionsCreate: t.procedure.input(z.object({ type: z.string(), amount: z.number() })).mutation(({ input }) => stored(input)),
      accountsList: t.procedure.query(() => [{ id: "a1", balance: 41000 }]),
    })
    const run = createHubGoraToolHandler("hub", { isActiveHub: () => true, loadSection: async () => router })
    const created = payload(await run({ action: "call", section: "finance", operation: "transactionsCreate", input: { type: "expense", amount: 4000, source: "none" } }))
    expect(created.error).toBeUndefined()
    expect(stored).toHaveBeenCalledWith({ type: "expense", amount: 400000 })
    expect(created.result.amount).toBe(4000)
    expect(payload(await run({ action: "call", section: "finance", operation: "accountsList" })).result).toEqual([{ id: "a1", balance: 410 }])
  })
  it("accepts the operation input as JSON text, so numbers survive models that drop them in objects", async () => {
    const f = fixture()
    const created = payload(await f.run({ action: "call", section: "calendar", operation: "eventsCreate", input: '{"title":"Synthetic event","startAt":1234}' }))
    expect(created.result).toEqual({ title: "Synthetic event", startAt: 1234 })
    for (const input of ["{not json", "[1,2]", "42"]) {
      expect((await f.run({ action: "call", section: "calendar", operation: "eventsCreate", input })).isError).toBe(true)
    }
    expect(f.save).toHaveBeenCalledOnce()
  })
  it("never dispatches unknown sections, unlisted methods or prototype keys", async () => {
    const f = fixture()
    for (const [section, operation] of [["calendar", "credentials"], ["calendar", "eventsCreate.secret"], ["__proto__", "call"], ["providers", "credentials"]]) {
      expect((await f.run({ action: "call", section, operation })).isError).toBe(true)
    }
    expect(f.loadSection).not.toHaveBeenCalled()
  })
  it("keeps document writes on the revision-aware documents tool", async () => {
    const f = fixture()
    for (const [section, operation] of [["spaces", "entriesUpdate"], ["spaces", "historyRestore"], ["library", "parentSet"]]) {
      expect((await f.run({ action: "call", section, operation })).isError).toBe(true)
    }
    expect(f.loadSection).not.toHaveBeenCalled()
  })
  it("cannot inspect or cancel a subagent from another profile", async () => {
    const cancel = vi.fn()
    const run = createHubGoraToolHandler("hub", {
      isActiveHub: () => true,
      ownedSubagentRunIds: async () => new Set(["mine"]),
      loadSection: async () => t.router({
        activeRuns: t.procedure.query(() => [{ runId: "mine" }, { runId: "foreign" }]),
        cancel: t.procedure.input(z.object({ runId: z.string() })).mutation(({ input }) => { cancel(input.runId); return true }),
      }),
    })
    expect(payload(await run({ action: "call", section: "subagents", operation: "activeRuns" })).result).toEqual([{ runId: "mine" }])
    expect((await run({ action: "call", section: "subagents", operation: "cancel", input: { runId: "foreign" } })).isError).toBe(true)
    expect(cancel).not.toHaveBeenCalled()
    expect(payload(await run({ action: "call", section: "subagents", operation: "cancel", input: { runId: "mine" } })).result).toBe(true)
  })
})
