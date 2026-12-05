import { beforeEach, describe, expect, it } from "vitest"
import { LOGIC_LIMITS } from "../../../../shared/structure"
import * as store from "../kv-store"
import { runStructureTool, type StructureToolDeps } from "../tool-run"
import { copyFixture } from "./helpers"
import { memoryKv, type MemoryKv } from "./memory-kv"

const PROJECT = "projL"
const NOW = 1_800_000_000_000
const POST = "endpoint:POST /api/v1/orders"
let kv: MemoryKv
let root: string
const ctx = { chatId: "chatL" }
const deps = (over: Partial<StructureToolDeps> = {}): StructureToolDeps => ({
  sqlite: kv, enabled: true, now: () => NOW, isChatActive: () => true,
  resolveRoot: () => ({ projectId: PROJECT, root, projectPath: root }),
  ...over,
})
const run = (args: unknown, role: "orchestrator" | "task" = "orchestrator", d = deps()) => runStructureTool(args, ctx, role, d)
type Row = { id: string; kind: string; label: string; confidence: string; note?: string; planned?: boolean; children?: Row[]; else?: Row[] }
const flatten = (rows: Row[]): Row[] => rows.flatMap((r) => [r, ...flatten(r.children ?? []), ...flatten(r.else ?? [])])

async function flowRows(key = POST, d = deps()): Promise<Row[]> {
  const r = await run({ action: "get", include: ["flow"], flowKey: key }, "orchestrator", d)
  return (r.flow as { steps: Row[] }).steps
}

beforeEach(async () => {
  kv = memoryKv()
  store.setStructureEnabled(PROJECT, true, kv)
  root = copyFixture()
  const r = await run({ action: "refresh" })
  expect(r.ok).toBe(true)
})

describe("refresh and get", () => {
  it("refresh computes the flows too and reports their count", async () => {
    const r = await run({ action: "refresh" })
    expect(r).toMatchObject({ ok: true, counts: { flows: 18, apps: 1 } })
    expect(store.loadLogic(PROJECT, "main", kv)?.flows).toHaveLength(18)
  })

  it("get with filter.kind endpoint adds flow {steps, exits, described} to each endpoint", async () => {
    const r = await run({ action: "get", filter: { kind: ["endpoint"] } })
    const items = r.items as { key: string; flow?: { steps: number; exits: number; described: number } }[]
    expect(items.find((i) => i.key === POST)?.flow).toMatchObject({ steps: expect.any(Number), exits: 2, described: 0 })
    const plain = await run({ action: "get" })
    expect((plain.items as { flow?: unknown }[]).every((i) => i.flow === undefined)).toBe(true)
  })

  it("get include flow lists step ids, kinds, labels and confidence, three levels deep", async () => {
    const rows = await flowRows("POST /api/v1/orders")
    expect(rows.map((r) => r.kind)).toEqual(["middleware", "input", "call", "respond"])
    const submit = rows[2]!
    expect(submit.children?.map((c) => c.kind)).toEqual(["tx", "call"])
    expect(flatten(rows).every((r) => r.id && r.label && r.confidence === "exact")).toBe(true)
  })

  it("include flow without a flowKey or with an unknown one says so; include processes lists them", async () => {
    expect(await run({ action: "get", include: ["flow"] })).toMatchObject({ ok: true, flow: null, flowError: expect.stringContaining("flowKey") })
    expect(await run({ action: "get", include: ["flow"], flowKey: "GET /nope" })).toMatchObject({ flow: null, flowError: expect.stringContaining("no endpoint") })
    const r = await run({ action: "get", include: ["processes"] })
    const procs = r.processes as { id: string; source: string }[]
    expect(procs.length).toBeGreaterThan(3)
    expect(procs.every((p) => p.source === "auto")).toBe(true)
  })
})

describe("describe_steps", () => {
  it("stores one sentence per step by id; the flow shows it as a note", async () => {
    const rows = await flowRows()
    const r = await run({ action: "describe_steps", flowKey: POST, stepNotes: [{ stepId: rows[1]!.id, text: "Checks the order data" }, { stepId: rows[2]!.children![0]!.id, text: "Saves it all or nothing" }] })
    expect(r).toMatchObject({ ok: true, applied: { notes: 2, extraSteps: 0, removed: 0 }, rejected: [] })
    const after = await flowRows()
    expect(after[1]!.note).toBe("Checks the order data")
    expect(flatten(after).find((x) => x.kind === "tx")?.note).toBe("Saves it all or nothing")
    const get = await run({ action: "get", filter: { kind: ["endpoint"] } })
    expect((get.items as { key: string; flow?: { described: number } }[]).find((i) => i.key === POST)?.flow?.described).toBe(2)
  })

  it("rejects an unknown step id with the valid ids, and stores nothing for it", async () => {
    const rows = await flowRows()
    const r = await run({ action: "describe_steps", flowKey: POST, stepNotes: [{ stepId: "nope", text: "x" }, { stepId: rows[0]!.id, text: "ok" }] })
    expect(r.ok).toBe(true)
    expect(r.applied).toMatchObject({ notes: 1 })
    const rejected = r.rejected as { stepId: string; reason: string }[]
    expect(rejected).toHaveLength(1)
    expect(rejected[0]!.stepId).toBe("nope")
    expect(rejected[0]!.reason).toContain(rows[0]!.id)
  })

  it("extra steps need verified evidence or planned:true; evidence outside the root or on a missing line is rejected", async () => {
    const rows = await flowRows()
    const r = await run({
      action: "describe_steps", flowKey: POST,
      extraSteps: [
        { after: rows[0]!.id, kind: "call", text: "Sends a receipt", evidence: [{ file: "apps/api/src/services/orders.ts", line: 3 }] },
        { after: null, kind: "note", text: "Will notify the warehouse", planned: true },
        { after: null, kind: "call", text: "Escapes the root", evidence: [{ file: "../../../etc/passwd", line: 1 }] },
        { after: null, kind: "call", text: "Past the end", evidence: [{ file: "apps/api/src/services/orders.ts", line: 99999 }] },
        { after: "no-such-step", kind: "note", text: "Bad anchor", planned: true },
      ],
    })
    expect(r.applied).toMatchObject({ extraSteps: 2 })
    expect((r.rejected as { text: string }[]).map((x) => x.text).sort()).toEqual(["Bad anchor", "Escapes the root", "Past the end"])
    const after = await flowRows()
    expect(after.map((x) => x.label)).toEqual(expect.arrayContaining(["Sends a receipt", "Will notify the warehouse"]))
    expect(after.find((x) => x.label === "Will notify the warehouse")).toMatchObject({ planned: true, confidence: "ai" })
  })

  it("removeNotes forgets a note or an extra step", async () => {
    const rows = await flowRows()
    await run({ action: "describe_steps", flowKey: POST, stepNotes: [{ stepId: rows[0]!.id, text: "a" }] })
    const r = await run({ action: "describe_steps", flowKey: POST, removeNotes: [rows[0]!.id] })
    expect(r.applied).toMatchObject({ removed: 1 })
    expect((await flowRows())[0]!.note).toBeUndefined()
  })

  it("reports orphaned notes (an id the current code no longer has)", async () => {
    store.applyNotes(PROJECT, { flowKey: POST, notes: [{ stepId: "old-step", text: "stale" }] }, NOW, kv)
    const rows = await flowRows()
    const r = await run({ action: "describe_steps", flowKey: POST, stepNotes: [{ stepId: rows[0]!.id, text: "fresh" }] })
    expect(r.orphaned).toBe(1)
  })

  it("input validation: texts over 200 chars, unknown flow, nothing to do", async () => {
    const rows = await flowRows()
    expect((await run({ action: "describe_steps", flowKey: POST, stepNotes: [{ stepId: rows[0]!.id, text: "x".repeat(201) }] })).ok).toBe(false)
    expect((await run({ action: "describe_steps", flowKey: "GET /nothing", stepNotes: [{ stepId: "a", text: "b" }] })).ok).toBe(false)
    expect((await run({ action: "describe_steps", flowKey: POST })).ok).toBe(false)
    expect((await run({ action: "describe_steps", stepNotes: [{ stepId: "a", text: "b" }] })).ok).toBe(false)
  })

  it("the note limit is enforced as ok:false", async () => {
    const stepNotes = Array.from({ length: 150 }, (_, i) => ({ stepId: `n${i}`, text: "t" }))
    for (let f = 0; f < 13; f++) store.applyNotes(PROJECT, { flowKey: `endpoint:GET /f${f}`, notes: stepNotes }, NOW, kv)
    expect(() => store.applyNotes(PROJECT, { flowKey: "endpoint:GET /over", notes: stepNotes }, NOW, kv)).toThrow(store.StructureLimitError)
    expect(LOGIC_LIMITS.notes).toBe(2000)
  })
})

describe("describe_process", () => {
  const checkout = { name: "Оформление заказа", summary: "Покупатель оформляет заказ", endpoints: [{ ref: "POST /api/v1/orders", label: "Оформить" }, { ref: "GET /api/v1/orders/:id" }] }

  it("upserts by id (default: slug of the name), resolving endpoint refs to canonical keys", async () => {
    const r = await run({ action: "describe_process", processes: [{ ...checkout, id: "checkout" }] })
    expect(r).toMatchObject({ ok: true, applied: { processes: 1, removed: 0 }, rejected: [] })
    const p = store.loadProcesses(PROJECT, kv).processes[0]!
    expect(p).toMatchObject({ id: "checkout", source: "ai", endpoints: [{ ref: POST, label: "Оформить" }, { ref: "endpoint:GET /api/v1/orders/{}" }] })
    const again = await run({ action: "describe_process", processes: [{ ...checkout, id: "checkout", summary: "Changed" }] })
    expect(again.ok).toBe(true)
    expect(store.loadProcesses(PROJECT, kv).processes).toHaveLength(1)
    expect(store.loadProcesses(PROJECT, kv).processes[0]).toMatchObject({ summary: "Changed", rev: 2 })
    const noId = await run({ action: "describe_process", processes: [{ name: "Two Words", endpoints: [{ ref: POST }] }] })
    expect(noId.ok).toBe(true)
    expect(store.loadProcesses(PROJECT, kv).processes.map((x) => x.id)).toContain("two-words")
  })

  it("rejects unresolved refs and does not store them; a process with none resolved is rejected whole", async () => {
    const r = await run({ action: "describe_process", processes: [{ name: "Mixed", endpoints: [{ ref: POST }, { ref: "GET /nowhere" }] }, { name: "Nothing", endpoints: [{ ref: "GET /nowhere" }] }] })
    expect(r.applied).toMatchObject({ processes: 1 })
    expect((r.rejected as { ref?: string; name?: string }[]).map((x) => `${x.name}:${x.ref ?? ""}`)).toEqual(["Mixed:GET /nowhere", "Nothing:GET /nowhere", "Nothing:"])
    expect(store.loadProcesses(PROJECT, kv).processes.map((p) => p.id)).toEqual(["mixed"])
    expect(store.loadProcesses(PROJECT, kv).processes[0]!.endpoints).toHaveLength(1)
  })

  it("an owner rename and a hide survive an agent update; the shown name is the owner's", async () => {
    await run({ action: "describe_process", processes: [{ ...checkout, id: "checkout" }] })
    store.ownerEditProcess(PROJECT, "checkout", { ownerName: "My checkout", hidden: true }, null, NOW, kv)
    await run({ action: "describe_process", processes: [{ ...checkout, id: "checkout", name: "Agent name again" }] })
    expect(store.loadProcesses(PROJECT, kv).processes[0]).toMatchObject({ ownerName: "My checkout", hidden: true, name: "Agent name again" })
    const list = (await run({ action: "get", include: ["processes"] })).processes as { id: string; name: string; hidden: boolean }[]
    expect(list.find((p) => p.id === "checkout")).toMatchObject({ name: "My checkout", hidden: true })
  })

  it("an owner-sourced process only takes the agent's endpoints and summary, and the agent cannot delete it", async () => {
    store.ownerEditProcess(PROJECT, "mine", { ownerName: "Mine" }, { name: "Mine", summary: "mine", endpoints: [{ ref: POST }] }, NOW, kv)
    await run({ action: "describe_process", processes: [{ id: "mine", name: "Renamed by agent", summary: "new", endpoints: [{ ref: "GET /api/v1/orders" }] }] })
    expect(store.loadProcesses(PROJECT, kv).processes[0]).toMatchObject({ source: "owner", name: "Mine", summary: "new", endpoints: [{ ref: "endpoint:GET /api/v1/orders" }] })
    const r = await run({ action: "describe_process", removeProcesses: ["mine", "ghost"] })
    expect(r.applied).toMatchObject({ removed: 0 })
    expect((r.rejected as { id: string }[]).map((x) => x.id)).toEqual(["mine", "ghost"])
    expect(store.loadProcesses(PROJECT, kv).processes).toHaveLength(1)
  })

  it("an agent can remove its own process", async () => {
    await run({ action: "describe_process", processes: [{ ...checkout, id: "checkout" }] })
    const r = await run({ action: "describe_process", removeProcesses: ["checkout"] })
    expect(r.applied).toMatchObject({ removed: 1 })
    expect(store.loadProcesses(PROJECT, kv).processes).toEqual([])
  })

  it("the process limit gives ok:false", async () => {
    for (let i = 0; i < LOGIC_LIMITS.processes; i++) store.upsertProcess(PROJECT, { id: `p${i}`, name: `P${i}`, endpoints: [{ ref: POST }] }, "ai", NOW, kv)
    const r = await run({ action: "describe_process", processes: [{ name: "One too many", endpoints: [{ ref: POST }] }] })
    expect(r.ok).toBe(false)
  })
})

describe("roles and gating", () => {
  it("both roles may describe", async () => {
    for (const role of ["orchestrator", "task"] as const) {
      const r = await run({ action: "describe_process", processes: [{ id: role, name: role, endpoints: [{ ref: POST }] }] }, role)
      expect(r.ok, role).toBe(true)
    }
  })

  it("a disabled project refuses the new actions and writes nothing", async () => {
    const d = deps({ enabled: false })
    for (const args of [
      { action: "describe_process", processes: [{ name: "x", endpoints: [{ ref: POST }] }] },
      { action: "describe_steps", flowKey: POST, stepNotes: [{ stepId: "a", text: "b" }] },
      { action: "get", include: ["flow"], flowKey: POST },
    ]) expect((await run(args, "orchestrator", d)).ok, args.action).toBe(false)
    expect(store.loadProcesses(PROJECT, kv).processes).toEqual([])
    expect(store.loadNotes(PROJECT, kv).flows).toEqual({})
  })
})
