import { beforeEach, describe, expect, it } from "vitest"
import { GROUP_LIMITS, type StructureItemView, type GroupSet } from "../../../../shared/structure"
import { catalogs } from "../../../../shared/i18n/catalogs"
import { createTranslator } from "../../../../shared/i18n"
import { autoProcesses } from "../extract/processes-auto"
import { aiGroupsInfo, globToRegExp, groupMatcher, loadGroups, pickGroupSet, resetGroups, saveGroupSet } from "../groups"
import * as store from "../kv-store"
import { runStructureTool, type StructureToolDeps } from "../tool-run"
import { buildStructureView } from "../view"
import { memoryKv, type MemoryKv } from "./memory-kv"

const PROJECT = "projG"
const NOW = 1_800_000_000_000
const ctx = { chatId: "chatG" }
const translate = createTranslator(catalogs)
let kv: MemoryKv

const deps = (): StructureToolDeps => ({ sqlite: kv, enabled: true, now: () => NOW, isChatActive: () => true, resolveRoot: () => ({ projectId: PROJECT, root: "/nowhere", projectPath: "/nowhere" }) })
const run = (args: unknown) => runStructureTool(args, ctx, "orchestrator", deps())
const view = () => buildStructureView(PROJECT, NOW, { sqlite: kv, isChatActive: () => true })
const byKey = (key: string) => view().items.find((i) => i.key === key)!
const res = (key: string) => byKey(key).resource

const ep = (method: string, path: string, unit?: string) => ({ kind: "endpoint", name: `${method} ${path}`, method, path, ...(unit ? { unit } : {}) })
const BACKEND = [
  ep("GET", "/api/p2p/orders"), ep("POST", "/api/p2p/orders"), ep("GET", "/api/p2p/orders/{id}"),
  ep("GET", "/api/launchpad/projects"), ep("POST", "/login"), ep("GET", "/favicon.ico"), ep("GET", "/about"),
  { kind: "table", name: "p2p_orders" }, { kind: "table", name: "sessions" },
]

beforeEach(() => {
  kv = memoryKv()
  store.setStructureEnabled(PROJECT, true, kv)
})

describe("set_groups: validation and storage", () => {
  it("needs groups, and every limit is checked", async () => {
    await run({ action: "propose_plan", nodes: BACKEND })
    expect((await run({ action: "set_groups" })).ok).toBe(false)
    expect((await run({ action: "set_groups", groups: [] })).ok).toBe(false)
    const many = Array.from({ length: GROUP_LIMITS.groups + 1 }, (_, i) => ({ name: `g${i}`, patterns: ["/x/*"] }))
    expect((await run({ action: "set_groups", groups: many })).ok).toBe(false)
    const tooManyMembers = [{ name: "a", members: Array.from({ length: GROUP_LIMITS.members + 1 }, (_, i) => `GET /m${i}`) }]
    expect((await run({ action: "set_groups", groups: tooManyMembers })).ok).toBe(false)
    expect(loadGroups(PROJECT, kv).sets).toEqual({})
  })

  it("stores the set with its time and revision, resolves refs and reports unknown members", async () => {
    await run({ action: "propose_plan", nodes: BACKEND })
    const r = await run({
      action: "set_groups",
      groups: [
        { name: "Входы", summary: "Вход и аккаунт", members: ["POST /login", "table:sessions", "GET /ghost"] },
        { name: "Торговля", members: ["endpoint:GET /api/p2p/orders", "GET /api/p2p/orders", "p2p_orders"] },
      ],
    })
    expect(r).toMatchObject({ ok: true, rev: 1, groups: 2, unknownMembers: ["GET /ghost"], unknownCount: 1, duplicateMembers: 1 })
    const set = loadGroups(PROJECT, kv).sets[""]!
    expect(set).toMatchObject({ rev: 1, setAt: NOW })
    expect(set.groups[0]).toEqual({ name: "Входы", summary: "Вход и аккаунт", members: ["endpoint:POST /login", "table:sessions"], patterns: [] })
    expect(set.groups[1]!.members).toEqual(["endpoint:GET /api/p2p/orders", "table:p2porders"])
    // a second call replaces the whole set and raises the revision
    const again = await run({ action: "set_groups", groups: [{ name: "Всё", patterns: ["/*"] }] })
    expect(again).toMatchObject({ ok: true, rev: 2 })
    expect(loadGroups(PROJECT, kv).sets[""]!.groups.map((g) => g.name)).toEqual(["Всё"])
  })

  it("refuses two groups with one name, drops a group that lost everything, keeps the name free of slashes", async () => {
    await run({ action: "propose_plan", nodes: BACKEND })
    expect((await run({ action: "set_groups", groups: [{ name: "A", patterns: ["/a"] }, { name: "a", patterns: ["/b"] }] })).ok).toBe(false)
    const r = await run({ action: "set_groups", groups: [{ name: "Вход / аккаунт", members: ["POST /login"] }, { name: "Пустая", members: ["GET /ghost"] }] })
    expect(r.ok).toBe(true)
    expect(r.warnings).toHaveLength(1)
    expect(loadGroups(PROJECT, kv).sets[""]!.groups.map((g) => g.name)).toEqual(["Вход - аккаунт"])
    expect((await run({ action: "set_groups", groups: [{ name: "Пустая", members: ["GET /ghost"] }] })).ok).toBe(false)
  })

  it("get_groups returns the groups with the number of cards each holds and what no group took", async () => {
    await run({ action: "propose_plan", nodes: BACKEND })
    expect(await run({ action: "get_groups" })).toMatchObject({ ok: true, active: false, sets: [] })
    await run({ action: "set_groups", groups: [{ name: "Торговля", summary: "p2p", patterns: ["/api/p2p/*"], members: ["p2p_orders"] }] })
    const g = (await run({ action: "get_groups" })) as { active: boolean; sets: { unit: string | null; rev: number; groups: { name: string; cards: number; patterns: string[] }[]; unmatched: { endpoints: number; tables: number } }[] }
    expect(g.active).toBe(true)
    expect(g.sets[0]).toMatchObject({ unit: null, rev: 1, unmatched: { endpoints: 4, tables: 1 } })
    expect(g.sets[0]!.groups[0]).toMatchObject({ name: "Торговля", cards: 4, patterns: ["/api/p2p/*"] })
  })

  it("set_groups also reports per group and what is left right away", async () => {
    await run({ action: "propose_plan", nodes: BACKEND })
    const r = (await run({ action: "set_groups", groups: [{ name: "Торговля", patterns: ["/api/p2p/*"] }] })) as { perGroup: { name: string; cards: number }[]; unmatched: { endpoints: number; sample: string[] } }
    expect(r.perGroup).toEqual([{ name: "Торговля", cards: 3 }])
    expect(r.unmatched.endpoints).toBe(4)
    expect(r.unmatched.sample).toContain("GET /about")
  })
})

describe("membership: by key, then by pattern", () => {
  const set = (groups: GroupSet["groups"]): GroupSet => ({ rev: 1, setAt: 1, groups })
  const g = (name: string, members: string[], patterns: string[] = []) => ({ name, summary: "", members, patterns })
  const e = (method: string, path: string) => ({ key: `endpoint:${method} ${path}`, kind: "endpoint", name: `${method} ${path}`, method, path })

  it("a key beats a pattern of an earlier group; the first matching pattern wins", () => {
    const match = groupMatcher(set([g("Trade", [], ["/api/*"]), g("Wallets", ["endpoint:GET /api/wallet/a"], ["/api/wallet/*"]), g("Late", [], ["/api/wallet/*"])]))
    expect(match(e("GET", "/api/wallet/a"))).toBe("Wallets")
    expect(match(e("GET", "/api/wallet/b"))).toBe("Trade")
    expect(match(e("GET", "/other"))).toBeNull()
  })

  it("a trailing /* also takes the bare prefix; case and the query part do not matter; a method may lead", () => {
    const match = groupMatcher(set([g("P2P", [], ["/api/p2p/*"]), g("Writes", [], ["POST /admin/*"])]))
    expect(match(e("GET", "/api/p2p"))).toBe("P2P")
    expect(match(e("GET", "/API/P2P/orders/1?x=1"))).toBe("P2P")
    expect(match(e("GET", "/api/p2pextra"))).toBeNull()
    expect(match(e("POST", "/admin/users"))).toBe("Writes")
    expect(match(e("GET", "/admin/users"))).toBeNull()
    expect(globToRegExp("/a/*/c").test("/a/b/x/c")).toBe(true)
  })

  it("a pattern without a leading slash matches the names of tables, not paths", () => {
    const match = groupMatcher(set([g("Data", [], ["wallet_*"])]))
    expect(match({ key: "table:wallet_items", kind: "table", name: "wallet_items" })).toBe("Data")
    expect(match({ key: "table:items", kind: "table", name: "items" })).toBeNull()
    expect(match(e("GET", "/wallet_x"))).toBeNull()
  })

  it("groups added later join through their pattern without another set_groups call", async () => {
    await run({ action: "propose_plan", nodes: BACKEND })
    await run({ action: "set_groups", groups: [{ name: "Торговля", patterns: ["/api/p2p/*"] }] })
    expect(res("endpoint:GET /api/p2p/orders")).toBe("Торговля")
    await run({ action: "update_plan", nodes: [ep("POST", "/api/p2p/offers")] })
    expect(res("endpoint:POST /api/p2p/offers")).toBe("Торговля")
  })
})

describe("the merged view with groups", () => {
  const GROUPS = [
    { name: "Торговля", summary: "Объявления и сделки", patterns: ["/api/p2p/*"], members: ["p2p_orders"] },
    { name: "Вход и аккаунт", members: ["POST /login", "table:sessions"] },
  ]

  it("without groups the URL grouping shows, and there is no aiGroups info", async () => {
    await run({ action: "propose_plan", nodes: BACKEND })
    const v = view()
    expect(v.aiGroups).toBeUndefined()
    expect(v.items.some((i) => i.groupAi)).toBe(false)
    expect(res("endpoint:GET /api/p2p/orders")).toBe("p2p")
  })

  it("resources become the groups; labels are the names as written; what no group takes has no resource", async () => {
    await run({ action: "propose_plan", nodes: BACKEND })
    await run({ action: "set_groups", groups: GROUPS })
    const v = view()
    expect(res("endpoint:GET /api/p2p/orders")).toBe("Торговля")
    expect(res("table:p2porders")).toBe("Торговля")
    expect(res("endpoint:POST /login")).toBe("Вход и аккаунт")
    expect(res("table:sessions")).toBe("Вход и аккаунт")
    // no group takes it: it stays in «Прочее» (no resource), it does not fall back to a URL group of its own
    expect(res("endpoint:GET /about")).toBeNull()
    expect(res("endpoint:GET /api/launchpad/projects")).toBeNull()
    expect(byKey("endpoint:GET /api/p2p/orders").groupAi).toBe(true)
    expect(byKey("endpoint:GET /about").groupAi).toBeUndefined()
    expect(v.resources).toEqual([{ key: "Вход и аккаунт", label: "Вход и аккаунт", count: 2 }, { key: "Торговля", label: "Торговля", count: 4 }])
    expect(v.aiGroups).toEqual({ groups: 2, setAt: NOW, rev: 1, units: [] })
  })

  it("a table that matches no group stays without a group", async () => {
    await run({ action: "propose_plan", nodes: [...BACKEND, { kind: "table", name: "audit_log" }] })
    await run({ action: "set_groups", groups: GROUPS })
    expect(res("table:auditlog")).toBeNull()
  })

  it("links follow the group of their from end", async () => {
    await run({ action: "propose_plan", nodes: BACKEND, links: [{ from: "POST /login", to: "sessions", relation: "writes" }] })
    await run({ action: "set_groups", groups: GROUPS })
    const link = view().items.find((i) => i.kind === "link")!
    expect(link.resource).toBe("Вход и аккаунт")
  })

  it("auto-processes follow the groups: one per group, named after it, static files kept apart", async () => {
    await run({ action: "propose_plan", nodes: BACKEND })
    await run({ action: "set_groups", groups: [...GROUPS, { name: "Страницы сайта", members: ["GET /about", "GET /favicon.ico"] }] })
    const list = autoProcesses(view().items, (k) => translate("ru", k))
    const names = list.map((p) => p.name).sort()
    expect(names).toEqual(["Вход и аккаунт", "Файлы сайта", "Страницы сайта", "Торговля"].sort())
    expect(list.find((p) => p.name === "Торговля")!.endpoints).toHaveLength(3)
    expect(list.find((p) => p.name === "Страницы сайта")!.endpoints.map((e) => e.key)).toEqual(["endpoint:GET /about"])
    expect(new Set(list.map((p) => p.id)).size).toBe(list.length)
    // an agent's name is not turned into a path-like label
    const dash = autoProcesses([{ ...byGroupItem("Админ-панель") }], (k) => k)
    expect(dash[0]!.name).toBe("Админ-панель")
  })
})

function byGroupItem(resource: string): StructureItemView {
  return { key: "endpoint:GET /a", kind: "endpoint", method: "GET", path: "/a", name: "GET /a", resource, groupAi: true, evidence: [] } as unknown as StructureItemView
}

describe("groups of a project with several services", () => {
  const MULTI = {
    action: "propose_plan",
    units: [{ name: "api" }, { name: "billing" }],
    nodes: [ep("GET", "/orders", "api"), ep("GET", "/orders/{id}", "api"), ep("GET", "/invoices", "billing"), ep("GET", "/health", "billing")],
  }

  it("needs the unit, rejects an unknown one, and applies only inside its unit", async () => {
    await run(MULTI)
    expect(view().units?.map((u) => u.key)).toEqual(["api", "billing"])
    const noUnit = await run({ action: "set_groups", groups: [{ name: "Заказы", patterns: ["/orders*"] }] })
    expect(noUnit.ok).toBe(false)
    expect(String(noUnit.error)).toContain("api, billing")
    expect((await run({ action: "set_groups", unit: "ghost", groups: [{ name: "Z", patterns: ["/x"] }] })).ok).toBe(false)
    const ok = await run({ action: "set_groups", unit: "api", groups: [{ name: "Заказы", patterns: ["/orders*"] }] })
    expect(ok).toMatchObject({ ok: true, unit: "api", rev: 1 })
    expect(loadGroups(PROJECT, kv).sets.api!.groups[0]!.name).toBe("Заказы")
    expect(res("endpoint:api/GET /orders")).toBe("Заказы")
    expect(res("endpoint:api/GET /orders/{}")).toBe("Заказы")
    // billing keeps its URL grouping
    expect(res("endpoint:billing/GET /invoices")).toBe("invoices")
    expect(view().aiGroups).toMatchObject({ groups: 1, units: ["api"] })
  })

  it("each unit has its own set and revision; the same group name in two units is fine", async () => {
    await run(MULTI)
    await run({ action: "set_groups", unit: "api", groups: [{ name: "Основное", patterns: ["/*"] }] })
    await run({ action: "set_groups", unit: "billing", groups: [{ name: "Основное", patterns: ["/invoices"] }] })
    await run({ action: "set_groups", unit: "api", groups: [{ name: "Основное", patterns: ["/orders"] }] })
    const sets = loadGroups(PROJECT, kv).sets
    expect(sets.api!.rev).toBe(2)
    expect(sets.billing!.rev).toBe(1)
    expect(res("endpoint:billing/GET /invoices")).toBe("Основное")
    expect(res("endpoint:billing/GET /health")).toBeNull()
    expect(res("endpoint:api/GET /orders")).toBe("Основное")
    expect(res("endpoint:api/GET /orders/{}")).toBeNull()
  })

  it("a set without a unit serves a project of one service", () => {
    const state = { v: 1 as const, sets: { "": { rev: 1, setAt: 1, groups: [{ name: "A", summary: "", members: [], patterns: ["/*"] }] } } }
    expect(pickGroupSet(state, "only", 1)?.groups[0]!.name).toBe("A")
    expect(pickGroupSet(state, null, 0)?.groups[0]!.name).toBe("A")
    expect(pickGroupSet(state, "api", 2)).toBeNull()
    expect(aiGroupsInfo(state)).toEqual({ groups: 1, setAt: 1, rev: 1, units: [] })
  })
})

describe("reset", () => {
  it("drops every set, the URL grouping shows again, and a second reset reports nothing to drop", async () => {
    await run({ action: "propose_plan", nodes: BACKEND })
    await run({ action: "set_groups", groups: [{ name: "Торговля", patterns: ["/api/p2p/*"] }] })
    expect(res("endpoint:GET /api/p2p/orders")).toBe("Торговля")
    expect(resetGroups(PROJECT, kv)).toBe(true)
    expect(loadGroups(PROJECT, kv).sets).toEqual({})
    expect(res("endpoint:GET /api/p2p/orders")).toBe("p2p")
    expect(view().aiGroups).toBeUndefined()
    expect(resetGroups(PROJECT, kv)).toBe(false)
  })

  it("a broken stored value reads as no groups", () => {
    saveGroupSet(PROJECT, null, [{ name: "A", summary: "", members: [], patterns: ["/*"] }], NOW, kv)
    kv.data.set(`structure.groups.v1:${PROJECT}`, "{not json")
    expect(loadGroups(PROJECT, kv).sets).toEqual({})
  })
})
