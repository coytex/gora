import { describe, expect, it, vi } from "vitest"
import type { StructureItemView } from "../../../../shared/structure"
import { MAX_BUILD_TASKS, buildMissing, buildTaskSpec, missingItems, planBuildGroups, planBuildPreview, type BuildDeps } from "../plan-build"

let n = 0
const item = (over: Partial<StructureItemView> & { kind: StructureItemView["kind"] }): StructureItemView => ({
  id: `i${n++}`, key: `${over.kind}:k${n}`, status: "draft", name: `n${n}`, summary: "", resource: null, planned: true, inCode: false, likely: false, planState: "approved",
  evidence: [], diff: [], details: {}, editable: false, ...over,
})
const ep = (path: string, over: Partial<StructureItemView> = {}) => item({ kind: "endpoint", method: "GET", path, name: `GET ${path}`, key: `endpoint:GET ${path}`, ...over })
const plan = (approvedRev: number | null = 3) => ({ exists: true, rev: 3, approvedRev, approvedAt: approvedRev === null ? null : 1, pendingCount: 0 })

describe("what is missing", () => {
  it("only approved cards are built: a card that is only proposed is a draft, not a target", () => {
    const items = [ep("/approved"), ep("/proposed", { planState: "proposed" }), ep("/unplanned", { planState: null, planned: false })]
    expect(missingItems({ items }).map((i) => i.path)).toEqual(["/approved"])
  })

  it("counts only planned cards without code that nobody builds; links, built, in-work and found cards are not missing", () => {
    const items = [
      ep("/a"), item({ kind: "table", name: "orders", key: "table:orders" }), item({ kind: "queue", name: "q", key: "queue:q" }),
      ep("/built", { inCode: true, status: "live" }), ep("/busy", { status: "in_work" }), ep("/found", { planned: false, status: "found", inCode: true }),
      item({ kind: "link", name: "l", key: "link:x", status: "draft" }),
    ]
    expect(missingItems({ items }).map((i) => i.key)).toEqual(["endpoint:GET /a", "table:orders", "queue:q"])
    expect(planBuildPreview({ items, plan: plan() }, null).missing).toBe(3)
  })
})

describe("the preview", () => {
  it("groups by service and part, largest first, with the kinds counted and a short sample", () => {
    const items = [
      ...[1, 2, 3, 4, 5, 6, 7].map((i) => ep(`/orders/${i}`, { resource: "orders", unit: "api" })),
      item({ kind: "table", name: "orders", key: "table:api/orders", resource: "orders", unit: "api" }),
      ep("/pay", { resource: "payments", unit: "billing" }),
      ep("/loose"),
    ]
    const preview = planBuildPreview({ items, plan: plan(), resources: [{ key: "orders", label: "Заказы", count: 8 }] }, { id: "main", name: "beta", label: null })
    expect(preview.groups.map((g) => [g.label, g.unit, g.count, g.endpoints, g.tables])).toEqual([["Заказы", "api", 8, 7, 1], ["payments", "billing", 1, 1, 0], [null, null, 1, 1, 0]])
    expect(preview.groups[0]!.sample).toHaveLength(5)
    expect(preview).toMatchObject({ missing: 10, deferred: 0, approvedRev: 3, branch: { name: "beta" } })
  })

  it("one task per part, at most 12 in one go; the rest is counted as deferred, not lost", () => {
    const items = Array.from({ length: 15 }, (_, i) => ep(`/p${i}`, { resource: `part${i}`, summary: "" }))
    const preview = planBuildPreview({ items, plan: plan() }, null)
    expect(preview.groups).toHaveLength(MAX_BUILD_TASKS)
    expect(preview.deferred).toBe(3)
    expect(preview.missing).toBe(15)
  })

  it("two parts whose names slug to the same id keep separate groups", () => {
    const items = [ep("/a", { resource: "A b" }), ep("/b", { resource: "a-b" })]
    const { groups, members } = planBuildGroups({ items })
    expect(new Set(groups.map((g) => g.id)).size).toBe(2)
    expect([...members.values()].map((l) => l.length)).toEqual([1, 1])
  })
})

describe("creating the tasks", () => {
  const names = { branchNote: "From beta.", title: (g: { label: string | null }) => `Build: ${g.label ?? "other"}` }
  const items = [ep("/a", { resource: "orders" }), ep("/b", { resource: "orders" }), ep("/c", { resource: "users" })]
  const fake = (existing = new Set<string>(), failOn?: string) => {
    const specs: { idempotencyKey: string; title: string; objective: string; context: string }[] = []
    const started: string[] = []
    const deps: BuildDeps = {
      async createTask(spec) {
        if (failOn && spec.title.includes(failOn)) throw new Error("no engine")
        specs.push(spec)
        return { taskId: `t-${spec.idempotencyKey}`, created: !existing.has(spec.idempotencyKey) }
      },
      start: (id) => void started.push(id),
    }
    return { deps, specs, started }
  }

  it("makes one task per part with the cards, the branch and the rules in its brief, and starts the new ones", async () => {
    const f = fake()
    const r = await buildMissing({ items, plan: plan(3) }, names, f.deps)
    expect(r).toMatchObject({ created: 2, existing: 0, failed: 0 })
    expect(f.specs).toHaveLength(2)
    expect(f.specs[0]!.idempotencyKey).toMatch(/^structure-build:.*:r3$/)
    expect(f.specs[0]!.context).toContain("GET /a")
    expect(f.specs[0]!.context).toContain("From beta.")
    expect(f.started).toHaveLength(2)
  })

  it("pressing it again creates and starts nothing twice (the keys carry the plan revision); a newer approval is a new round", async () => {
    const first = fake()
    await buildMissing({ items, plan: plan(3) }, names, first.deps)
    const again = fake(new Set(first.specs.map((s) => s.idempotencyKey)))
    const r = await buildMissing({ items, plan: plan(3) }, names, again.deps)
    expect(r).toMatchObject({ created: 0, existing: 2 })
    expect(again.started).toEqual([])
    const next = fake(new Set(first.specs.map((s) => s.idempotencyKey)))
    expect((await buildMissing({ items, plan: plan(4) }, names, next.deps)).created).toBe(2)
  })

  it("a part whose task cannot be made is reported, the others go on", async () => {
    const f = fake(new Set(), "orders")
    const r = await buildMissing({ items, plan: plan() }, { ...names, title: (g) => `Build: ${g.label ?? "other"}` }, f.deps)
    const orders = r.tasks.find((t) => t.part === "orders")
    expect(r).toMatchObject({ created: 1, failed: 1 })
    expect(orders).toMatchObject({ taskId: null, created: false, error: "no engine" })
  })

  it("the brief names how many more cards there are when a part is big", () => {
    const many = Array.from({ length: 60 }, (_, i) => ep(`/x${i}`, { resource: "big" }))
    const { groups, members } = planBuildGroups({ items: many })
    const spec = buildTaskSpec(groups[0]!, members.get(groups[0]!.id)!, 2, "", "t")
    expect(spec.context).toContain("20 more")
    expect(spec.context.length).toBeLessThan(8_000)
    expect(vi.isMockFunction(spec.title)).toBe(false)
  })
})
