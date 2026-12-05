import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { beforeEach, describe, expect, it } from "vitest"
import { STRUCTURE_LIMITS, type CodeItem, type CodeSnapshot, type Field } from "../../../../shared/structure"
import * as store from "../kv-store"
import { verifyEvidence } from "../verify-evidence"
import { memoryKv, type MemoryKv } from "./memory-kv"

const P = "proj1"
const NOW = 1_800_000_000_000
let kv: MemoryKv
beforeEach(() => {
  kv = memoryKv()
})

const ep = (method: "GET" | "POST", path: string) => ({ kind: "endpoint" as const, name: `${method} ${path}`, method, path })
const tbl = (name: string) => ({ kind: "table" as const, name })

describe("toggle", () => {
  it("defaults to off and round-trips", () => {
    expect(store.isStructureEnabled(P, kv)).toBe(false)
    expect(store.setStructureEnabled(P, true, kv)).toBe(true)
    expect(store.isStructureEnabled(P, kv)).toBe(true)
    expect(store.isStructureEnabled("other", kv)).toBe(false)
    expect(store.setStructureEnabled(P, false, kv)).toBe(false)
    expect(store.isStructureEnabled(P, kv)).toBe(false)
  })
})

describe("plan: propose and update", () => {
  it("propose adds cards and bumps the rev once per call", () => {
    const r = store.applyPlanOps(P, { mode: "propose", nodes: [ep("GET", "/orders"), tbl("orders"), tbl("users")] }, kv)
    expect(r.added).toBe(3)
    expect(r.updated).toBe(0)
    const plan = store.loadPlan(P, kv)!
    expect(plan.nodes).toHaveLength(3)
    expect(plan.rev).toBe(r.rev)
    expect(new Set(plan.nodes.map((n) => n.rev))).toEqual(new Set([r.rev]))
    expect(plan.approvedRev).toBeNull()
    expect(Object.values(r.keys)).toEqual(expect.arrayContaining(["endpoint:GET /orders", "table:orders", "table:users"]))
  })

  it("propose leaves an existing key untouched and warns; no rev bump when nothing changed", () => {
    const first = store.applyPlanOps(P, { mode: "propose", nodes: [{ ...tbl("orders"), summary: "original" }] }, kv)
    const again = store.applyPlanOps(P, { mode: "propose", nodes: [{ ...tbl("orders"), summary: "changed" }] }, kv)
    expect(again.added).toBe(0)
    expect(again.warnings.length).toBeGreaterThan(0)
    expect(again.rev).toBe(first.rev)
    const node = store.loadPlan(P, kv)!.nodes[0]!
    expect(node.summary).toBe("original")
  })

  it("update upserts by key and replaces summary and details", () => {
    const first = store.applyPlanOps(P, { mode: "propose", nodes: [{ ...tbl("orders"), summary: "a", details: { columns: [{ name: "id", type: "uuid" }] } }, tbl("users")] }, kv)
    const upd = store.applyPlanOps(
      P,
      { mode: "update", nodes: [{ ...tbl("orders"), summary: "b", details: { columns: [{ name: "id", type: "uuid" }, { name: "total", type: "integer" }] } }, tbl("brand_new")] },
      kv,
    )
    expect(upd.updated).toBe(1)
    expect(upd.added).toBe(1)
    expect(upd.rev).toBe(first.rev + 1)
    const plan = store.loadPlan(P, kv)!
    const orders = plan.nodes.find((n) => n.key === "table:orders")!
    expect(orders.summary).toBe("b")
    expect(orders.details?.columns).toHaveLength(2)
    expect(orders.rev).toBe(upd.rev)
    expect(plan.nodes.find((n) => n.key === "table:users")!.rev).toBe(first.rev)
  })

  it("resolves links by canonical key, METHOD /path and bare name", () => {
    const r = store.applyPlanOps(
      P,
      {
        mode: "propose",
        nodes: [ep("POST", "/orders"), tbl("orders")],
        links: [
          { from: "POST /orders", to: "orders", relation: "writes" },
          { from: "endpoint:POST /orders", to: "table:orders", relation: "reads" },
        ],
      },
      kv,
    )
    expect(r.warnings).toEqual([])
    const plan = store.loadPlan(P, kv)!
    expect(plan.links.map((l) => l.relation).sort()).toEqual(["reads", "writes"])
    expect(plan.links.every((l) => l.from === "endpoint:POST /orders" && l.to === "table:orders")).toBe(true)
  })

  it("drops an unresolvable link with a warning", () => {
    const r = store.applyPlanOps(P, { mode: "propose", nodes: [tbl("orders")], links: [{ from: "ghost", to: "orders", relation: "reads" }] }, kv)
    expect(r.warnings.length).toBeGreaterThan(0)
    expect(store.loadPlan(P, kv)!.links).toEqual([])
  })

  it("resolves a link end against the main code snapshot", () => {
    store.saveSnapshot(P, snapshot("main", [codeTable("users")]), kv)
    store.applyPlanOps(P, { mode: "propose", nodes: [ep("GET", "/me")], links: [{ from: "GET /me", to: "table:users", relation: "reads" }] }, kv)
    expect(store.loadPlan(P, kv)!.links).toHaveLength(1)
  })

  it("remove cascades to links", () => {
    store.applyPlanOps(P, { mode: "propose", nodes: [ep("POST", "/orders"), tbl("orders"), tbl("users")], links: [{ from: "POST /orders", to: "orders", relation: "writes" }, { from: "orders", to: "users", relation: "references" }] }, kv)
    const r = store.applyPlanOps(P, { mode: "update", remove: ["table:orders"] }, kv)
    expect(r.removed).toBe(1)
    const plan = store.loadPlan(P, kv)!
    expect(plan.nodes.map((n) => n.key).sort()).toEqual(["endpoint:POST /orders", "table:users"])
    expect(plan.links).toEqual([])
  })
})

describe("approval", () => {
  it("approvePlan returns null without a plan", () => {
    expect(store.approvePlan(P, kv)).toBeNull()
  })

  it("approves the current rev and counts later edits as pending", () => {
    store.applyPlanOps(P, { mode: "propose", nodes: [tbl("orders"), tbl("users")] }, kv)
    const a = store.approvePlan(P, kv, )!
    const plan = store.loadPlan(P, kv)!
    expect(a.approvedRev).toBe(plan.rev)
    expect(a.approvedCount).toBe(2)
    expect(plan.approvedRev).toBe(plan.rev)
    expect(plan.nodes.filter((n) => n.rev > plan.approvedRev!)).toHaveLength(0)

    store.applyPlanOps(P, { mode: "propose", nodes: [tbl("late")] }, kv)
    const after = store.loadPlan(P, kv)!
    expect(after.approvedRev).toBe(a.approvedRev)
    expect(after.nodes.filter((n) => n.rev > after.approvedRev!).map((n) => n.key)).toEqual(["table:late"])
  })

  it("discardPlanItems removes cards without touching approvedRev", () => {
    store.applyPlanOps(P, { mode: "propose", nodes: [tbl("orders"), tbl("users")], links: [{ from: "orders", to: "users", relation: "references" }] }, kv)
    const a = store.approvePlan(P, kv)!
    // the count may include the cascaded link; the unknown key adds nothing
    expect(store.discardPlanItems(P, ["table:users", "table:nope"], kv)).toBeGreaterThanOrEqual(1)
    const plan = store.loadPlan(P, kv)!
    expect(plan.nodes.map((n) => n.key)).toEqual(["table:orders"])
    expect(plan.links).toEqual([])
    expect(plan.approvedRev).toBe(a.approvedRev)
  })
})

const codeTable = (name: string, fields: Field[] = []): CodeItem => ({
  key: `table:${name}`,
  kind: "table",
  name,
  evidence: [{ file: "s.ts", line: 1 }],
  confidence: "exact",
  origin: "extractor",
  details: fields.length ? { columns: fields } : undefined,
})
const snapshot = (source: string, items: CodeItem[], extractedAt = NOW, root = "/p"): CodeSnapshot => ({
  v: 1, source, root, extractedAt, durationMs: 1, filesScanned: 1, stacks: ["drizzle"], truncated: false, warnings: [], items,
})

describe("snapshots", () => {
  it("round-trips and keeps an index of sources", () => {
    store.saveSnapshot(P, snapshot("main", [codeTable("users")]), kv)
    store.saveSnapshot(P, snapshot("wt:c1", [codeTable("orders")]), kv)
    expect(store.loadSnapshot(P, "main", kv)!.items[0]!.key).toBe("table:users")
    expect(store.loadSnapshot(P, "wt:c1", kv)!.items[0]!.key).toBe("table:orders")
    expect(store.loadSnapshot(P, "wt:none", kv)).toBeNull()
    const idx = JSON.parse(kv.data.get(store.structureKeys.codeIndex(P)) ?? "[]") as string[]
    expect(idx).toEqual(expect.arrayContaining(["main", "wt:c1"]))
  })

  it("trims an oversized snapshot below the byte cap and says so", () => {
    const fields: Field[] = Array.from({ length: 150 }, (_, i) => ({ name: `column_${i}`, type: "varchar", note: "x".repeat(60) }))
    const items = Array.from({ length: 300 }, (_, i) => codeTable(`table_${i}`, fields))
    store.saveSnapshot(P, snapshot("main", items), kv)
    const raw = kv.data.get(store.structureKeys.code(P, "main"))!
    expect(raw.length).toBeLessThanOrEqual(STRUCTURE_LIMITS.snapshotBytes)
    const loaded = store.loadSnapshot(P, "main", kv)!
    expect(loaded.truncated).toBe(true)
    expect(loaded.warnings.length).toBeGreaterThan(0)
    expect(loaded.items).toHaveLength(300)
  })
})

describe("overlays", () => {
  it("applies the age and count limits, never lists main", () => {
    store.saveSnapshot(P, snapshot("main", []), kv)
    for (let i = 0; i < 8; i++) store.saveSnapshot(P, snapshot(`wt:c${i}`, [], NOW - i * 1000), kv)
    store.saveSnapshot(P, snapshot("wt:old", [], NOW - STRUCTURE_LIMITS.overlayMaxAgeMs - 1), kv)
    const list = store.listOverlays(P, NOW, kv)
    expect(list).toHaveLength(STRUCTURE_LIMITS.overlays)
    expect(list.map((s) => s.source)).toEqual(["wt:c0", "wt:c1", "wt:c2", "wt:c3", "wt:c4", "wt:c5"])
  })

  it("pruneOverlays removes overlays whose worktree is gone, old ones, and extras", () => {
    store.saveSnapshot(P, snapshot("main", [], NOW), kv)
    store.saveSnapshot(P, snapshot("wt:alive", [], NOW, "/exists"), kv)
    store.saveSnapshot(P, snapshot("wt:gone", [], NOW, "/missing"), kv)
    store.saveSnapshot(P, snapshot("wt:old", [], NOW - STRUCTURE_LIMITS.overlayMaxAgeMs - 5, "/exists"), kv)
    store.pruneOverlays(P, NOW, (root) => root === "/exists", kv)
    expect(store.loadSnapshot(P, "wt:alive", kv)).not.toBeNull()
    expect(store.loadSnapshot(P, "wt:gone", kv)).toBeNull()
    expect(store.loadSnapshot(P, "wt:old", kv)).toBeNull()
    expect(store.loadSnapshot(P, "main", kv)).not.toBeNull()
  })
})

describe("claims", () => {
  it("are active only while the chat is active and within the TTL", () => {
    store.claimKeys(P, "c1", ["table:orders", "table:users"], "building", NOW, kv)
    const active = store.activeClaims(P, NOW + 1000, () => true, kv)
    expect(active.claims.map((c) => c.key).sort()).toEqual(["table:orders", "table:users"])
    expect(active.claims[0]!.chatId).toBe("c1")
    expect(store.activeClaims(P, NOW + 1000, () => false, kv).claims).toEqual([])
    expect(store.activeClaims(P, NOW + STRUCTURE_LIMITS.claimTtlMs + 1, () => true, kv).claims).toEqual([])
  })

  it("release removes the named keys, or all keys of that chat when none are named", () => {
    store.claimKeys(P, "c1", ["table:a", "table:b"], "", NOW, kv)
    store.claimKeys(P, "c2", ["table:c"], "", NOW, kv)
    store.releaseKeys(P, "c1", ["table:a"], kv)
    expect(store.activeClaims(P, NOW, () => true, kv).claims.map((c) => c.key).sort()).toEqual(["table:b", "table:c"])
    store.releaseKeys(P, "c1", "all", kv)
    expect(store.activeClaims(P, NOW, () => true, kv).claims.map((c) => c.key)).toEqual(["table:c"])
  })

  it("claiming the same key again does not duplicate it", () => {
    store.claimKeys(P, "c1", ["table:a"], "", NOW, kv)
    store.claimKeys(P, "c1", ["table:a"], "", NOW + 5, kv)
    expect(store.activeClaims(P, NOW + 5, () => true, kv).claims.filter((c) => c.key === "table:a")).toHaveLength(1)
  })
})

describe("reported items", () => {
  it("round-trip", () => {
    expect(store.loadReported(P, kv)).toBeNull()
    store.saveReported(P, { v: 1, items: [{ ...codeTable("x"), confidence: "likely", origin: "agent" }], updatedAt: NOW }, kv)
    expect(store.loadReported(P, kv)!.items[0]!.key).toBe("table:x")
  })
})

describe("corrupt storage", () => {
  it("returns null and never throws", () => {
    kv.data.set(store.structureKeys.plan(P), "{not json")
    kv.data.set(store.structureKeys.code(P, "main"), "[]")
    kv.data.set(store.structureKeys.reported(P), '{"v":2}')
    kv.data.set(store.structureKeys.mode(P), "garbage")
    expect(store.loadPlan(P, kv)).toBeNull()
    expect(store.loadSnapshot(P, "main", kv)).toBeNull()
    expect(store.loadReported(P, kv)).toBeNull()
    expect(store.isStructureEnabled(P, kv)).toBe(false)
    kv.data.set(store.structureKeys.claims(P), "null")
    expect(() => store.activeClaims(P, NOW, () => true, kv)).not.toThrow()
  })

  it("a valid plan JSON with the wrong shape is null", () => {
    kv.data.set(store.structureKeys.plan(P), JSON.stringify({ v: 1, rev: "x" }))
    expect(store.loadPlan(P, kv)).toBeNull()
  })

  it("a write after corruption starts a fresh plan", () => {
    kv.data.set(store.structureKeys.plan(P), "{not json")
    store.applyPlanOps(P, { mode: "propose", nodes: [tbl("orders")] }, kv)
    expect(store.loadPlan(P, kv)!.nodes).toHaveLength(1)
  })
})

describe("verifyEvidence", () => {
  const setup = () => {
    const base = mkdtempSync(join(tmpdir(), "structure-ev-"))
    const root = join(base, "root")
    const outside = join(base, "outside")
    mkdirSync(join(root, "src"), { recursive: true })
    mkdirSync(outside)
    writeFileSync(join(root, "src/a.ts"), "one\ntwo\nthree\n")
    writeFileSync(join(outside, "secret.ts"), "secret\nsecret\n")
    symlinkSync(join(outside, "secret.ts"), join(root, "src/link.ts"))
    symlinkSync(outside, join(root, "linkdir"))
    return { root, outside }
  }

  it("keeps valid evidence", async () => {
    const { root } = setup()
    const r = await verifyEvidence(root, [{ file: "src/a.ts", line: 2 }])
    expect(r.ok).toEqual([{ file: "src/a.ts", line: 2 }])
    expect(r.dropped).toEqual([])
  })

  it.each([
    ["a missing file", { file: "src/nope.ts", line: 1 }],
    ["a line past the end", { file: "src/a.ts", line: 99 }],
    ["a .. escape", { file: "../outside/secret.ts", line: 1 }],
    ["a nested .. escape", { file: "src/../../outside/secret.ts", line: 1 }],
    ["an absolute path", { file: "/etc/passwd", line: 1 }],
    ["a symlink file escaping the root", { file: "src/link.ts", line: 1 }],
    ["a symlinked directory escaping the root", { file: "linkdir/secret.ts", line: 1 }],
  ])("drops %s with a reason", async (_name, ev) => {
    const { root } = setup()
    const r = await verifyEvidence(root, [ev])
    expect(r.ok).toEqual([])
    expect(r.dropped).toHaveLength(1)
    expect(r.dropped[0]!.length).toBeGreaterThan(0)
  })

  it("keeps the good ones next to the bad ones", async () => {
    const { root } = setup()
    const r = await verifyEvidence(root, [{ file: "src/a.ts", line: 1 }, { file: "src/nope.ts", line: 1 }, { file: "src/a.ts", line: 3 }])
    expect(r.ok.map((e) => e.line)).toEqual([1, 3])
    expect(r.dropped).toHaveLength(1)
  })
})
