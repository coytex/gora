import Database from "better-sqlite3"
import { drizzle } from "drizzle-orm/better-sqlite3"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { migrateDatabase, REPO_MIGRATIONS_DIR } from "../../../db/migrate"
import * as schema from "../../../db/schema"
import { copyFixture } from "../../../structure/__tests__/helpers"

// structure kv is a profile key/value store; here it is an in-memory map
const mem = vi.hoisted(() => new Map<string, string | null>())
vi.mock("../../../db/kv", () => ({
  get: (k: string) => mem.get(k) ?? null,
  getJson: (k: string) => { const v = mem.get(k); try { return v ? JSON.parse(v) : null } catch { return null } },
  set: (k: string, v: string | null) => void mem.set(k, v),
  setJson: (k: string, v: unknown) => void mem.set(k, JSON.stringify(v)),
  remove: (k: string) => void mem.delete(k),
  getMany: (keys: string[]) => new Map(keys.filter((k) => mem.has(k)).map((k) => [k, mem.get(k) ?? null])),
}))
let db: ReturnType<typeof drizzle<typeof schema>>
vi.mock("../../../db", async (orig) => ({ ...(await orig<object>()), getDatabase: () => db, isDatabaseOpen: () => true }))

const { structureRouter } = await import("../structure")
const { setStructureEnabled } = await import("../../../structure/kv-store")

const ctx = { getWindow: () => null, identity: { kind: "internal", source: "test" } } as never
let caller: ReturnType<typeof structureRouter.createCaller>
let root: string
const PID = "p-logic"
const POST = "endpoint:POST /api/v1/orders"

beforeEach(() => {
  mem.clear()
  process.env.STRUCTURE_LOGIC_NO_FIXTURE = "1"
  const sqlite = new Database(":memory:")
  db = drizzle(sqlite, { schema })
  migrateDatabase(db, REPO_MIGRATIONS_DIR)
  root = copyFixture()
  db.insert(schema.projects).values({ id: PID, name: "Shop", path: root }).run()
  caller = structureRouter.createCaller(ctx)
})

describe("structure tRPC: stage 2 gate and empty states", () => {
  it("a project with the toggle off refuses flow, map, processes and the process mutations", async () => {
    await expect(caller.flow({ projectId: PID, key: POST })).rejects.toThrow(/off for this project/)
    await expect(caller.map({ projectId: PID })).rejects.toThrow(/off for this project/)
    await expect(caller.processes({ projectId: PID })).rejects.toThrow(/off for this project/)
    await expect(caller.renameProcess({ projectId: PID, id: "x", name: "n" })).rejects.toThrow(/off for this project/)
    await expect(caller.hideProcess({ projectId: PID, id: "x", hidden: true })).rejects.toThrow(/off for this project/)
    await expect(caller.deleteProcess({ projectId: PID, id: "x" })).rejects.toThrow(/off for this project/)
    const view = await caller.get({ projectId: PID })
    expect(view).toMatchObject({ enabled: false, items: [], logic: { hasLogic: false, flows: 0, apps: 0, processes: 0 } })
    expect([...mem.keys()].filter((k) => k.startsWith("structure.logic") || k.startsWith("structure.notes") || k.startsWith("structure.processes"))).toEqual([])
  })

  it("an unknown project is NOT_FOUND", async () => {
    await expect(caller.flow({ projectId: "nope", key: POST })).rejects.toThrow()
  })

  it("with the toggle on and no snapshot yet the queries return empty shapes, never throw", async () => {
    setStructureEnabled(PID, true)
    expect(await caller.processes({ projectId: PID })).toEqual([])
    expect(await caller.map({ projectId: PID })).toEqual({ nodes: [], edges: [], apps: [], unmatchedClientCalls: 0, truncated: false })
    expect(await caller.flow({ projectId: PID, key: POST })).toMatchObject({ key: POST, hasCode: false, steps: [], outcomes: [], stale: true, extractedAt: null })
  })

  it("under test, with no snapshot, the golden fixture answers unless it is switched off", async () => {
    setStructureEnabled(PID, true)
    delete process.env.STRUCTURE_LOGIC_NO_FIXTURE
    expect((await caller.processes({ projectId: PID })).length).toBeGreaterThan(0)
    expect((await caller.map({ projectId: PID })).edges.length).toBeGreaterThan(0)
    expect((await caller.flow({ projectId: PID, key: POST })).hasCode).toBe(true)
  })
})

describe("structure tRPC: with a refreshed project", () => {
  beforeEach(async () => {
    setStructureEnabled(PID, true)
    const r = await caller.refresh({ projectId: PID })
    expect(r.ok).toBe(true)
  })

  it("flow, map and processes come from the stored snapshot", async () => {
    const flow = await caller.flow({ projectId: PID, key: "POST /api/v1/orders" })
    expect(flow).toMatchObject({ key: POST, hasCode: true, endpointStatus: "live", ownerStatus: "ok", stats: { external: 1 } })
    const map = await caller.map({ projectId: PID })
    expect(map.edges.some((e) => e.from === POST && e.relation === "calls")).toBe(true)
    expect(map.nodes.find((n) => n.key === POST)).toMatchObject({ kind: "endpoint" })
    expect(map.apps.map((a) => a.key)).toEqual(["app:web"])
    expect(map.unmatchedClientCalls).toBe(1)
    const procs = await caller.processes({ projectId: PID })
    expect(procs.every((p) => p.source === "auto")).toBe(true)
    expect(procs.map((p) => p.id)).toContain("auto-orders")
    const view = await caller.get({ projectId: PID })
    expect(view.logic).toMatchObject({ hasLogic: true, flows: 18, apps: 1, autoProcesses: true })
    expect(view.items.find((i) => i.key === POST)?.flow?.exits).toBe(2)
  })

  it("renaming an auto process promotes it into a stored owner process with the endpoints it had", async () => {
    expect(await caller.renameProcess({ projectId: PID, id: "auto-orders", name: "Заказы" })).toEqual({ ok: true })
    const procs = await caller.processes({ projectId: PID })
    const orders = procs.find((p) => p.id === "auto-orders")!
    expect(orders).toMatchObject({ name: "Заказы", source: "owner", described: true })
    expect(orders.endpoints.length).toBeGreaterThan(3)
    // the rest of the endpoints is now a bucket, the promoted process no longer in it
    const rest = procs.find((p) => p.id === "auto-rest")!
    expect(rest.endpoints.map((e) => e.key)).not.toContain(POST)
  })

  it("hide promotes the same way; hidden ones are left out unless asked for; un-hide restores", async () => {
    await caller.hideProcess({ projectId: PID, id: "auto-orders", hidden: true })
    expect((await caller.processes({ projectId: PID })).some((p) => p.id === "auto-orders")).toBe(false)
    const all = await caller.processes({ projectId: PID, includeHidden: true })
    expect(all.find((p) => p.id === "auto-orders")).toMatchObject({ hidden: true, source: "owner" })
    await caller.hideProcess({ projectId: PID, id: "auto-orders", hidden: false })
    expect((await caller.processes({ projectId: PID })).some((p) => p.id === "auto-orders")).toBe(true)
  })

  it("delete removes a stored process; deleting an auto one hides it; an unknown id is not ok", async () => {
    await caller.renameProcess({ projectId: PID, id: "auto-orders", name: "X" })
    expect(await caller.deleteProcess({ projectId: PID, id: "auto-orders" })).toEqual({ ok: true })
    // nothing is stored any more, so the auto processes are back, orders among them
    expect((await caller.processes({ projectId: PID })).find((p) => p.id === "auto-orders")).toMatchObject({ source: "auto" })
    expect(await caller.deleteProcess({ projectId: PID, id: "auto-products" })).toEqual({ ok: true })
    expect((await caller.processes({ projectId: PID })).some((p) => p.id === "auto-products")).toBe(false)
    expect((await caller.processes({ projectId: PID, includeHidden: true })).find((p) => p.id === "auto-products")).toMatchObject({ hidden: true })
    expect(await caller.deleteProcess({ projectId: PID, id: "auto-nothing" })).toEqual({ ok: false })
  })
})
