import { describe, it, expect } from "vitest"
import type { ScanRoute } from "../../../../../shared/design-scan"
import { bindCalls } from "../bindings"
import type { EndpointFact } from "../facts"
import { buildImportGraph } from "../graph"
import { expectGolden } from "./golden"
import { fixtureContext, MONOREPO_ENDPOINTS, NEXT_APP_ENDPOINTS, VITE_RR_ENDPOINTS } from "./fixtures"

type Kind = ScanRoute["kind"]
const route = (app: string, path: string, file: string, kind: Kind, confidence: ScanRoute["confidence"] = "high"): ScanRoute => ({
  id: `${app}:${path}`, app, route: path, file, kind, confidence,
})

async function run(fixture: string, routes: ScanRoute[], endpoints: EndpointFact[]) {
  const ctx = await fixtureContext(fixture)
  const graph = buildImportGraph(ctx)
  const r = bindCalls(ctx, graph, routes, endpoints)
  return { ...r, files: Object.fromEntries(r.files), truncated: ctx.coverage.truncated }
}
const sites = (r: Awaited<ReturnType<typeof run>>) => r.bindings.map((b) => `${b.screen} ${b.endpoint} ${b.file}:${b.line} ${b.matched}/${b.unmatched}`)

describe("bindCalls on next-app", () => {
  const routes = [
    route("next-app", "/orders", "app/orders/page.tsx", "next-app"),
    route("next-app", "/orders/:id", "app/orders/[id]/page.tsx", "next-app"),
    route("next-app", "/orders/:id/edit", "app/orders/[id]/edit/page.tsx", "next-app"),
  ]
  it("follows imports, matches by shape, counts unmatched, ignores external urls", async () => {
    const r = await run("next-app", routes, NEXT_APP_ENDPOINTS)
    expectGolden("bindings-next-app", r)
    expect(sites(r)).toEqual(expect.arrayContaining([
      expect.stringContaining("endpoint:GET /api/orders lib/api.ts"),
      expect.stringContaining("endpoint:POST /api/orders/{}/cancel components/orders/order-table.tsx"),
      expect.stringContaining("endpoint:GET /api/unknown-thing app/orders/[id]/page.tsx"),
    ]))
    expect(r.bindings.some((b) => b.endpoint.includes("stripe"))).toBe(false)
    expect(r.totals.unmatched).toBe(1)
  })
})

describe("bindCalls on vite-rr", () => {
  const routes = [
    route("vite-rr", "/", "src/pages/dashboard.tsx", "react-router"),
    route("vite-rr", "/products", "src/pages/products.tsx", "react-router"),
    route("vite-rr", "/products/:id", "src/pages/product-detail.tsx", "react-router"),
    route("vite-rr", "/reports", "src/pages/reports.tsx", "react-router", "medium"),
  ]
  it("reads axios, fetch and ky calls", async () => {
    const r = await run("vite-rr", routes, VITE_RR_ENDPOINTS)
    expectGolden("bindings-vite-rr", r)
    expect(r.totals.unmatched).toBe(0)
    expect(r.totals.matched).toBeGreaterThanOrEqual(5)
  })
})

describe("bindCalls on monorepo", () => {
  const routes = [
    route("admin", "/users", "apps/admin/app/routes/users.tsx", "react-router"),
    route("admin", "/users/:userId", "apps/admin/app/routes/user-detail.tsx", "react-router"),
    route("web", "/billing", "apps/web/src/app/billing/page.tsx", "next-app"),
    route("web", "/", "apps/web/src/app/page.tsx", "next-app"),
  ]
  it("keeps shared package files out of every screen's own files", async () => {
    const r = await run("monorepo", routes, MONOREPO_ENDPOINTS)
    expectGolden("bindings-monorepo", r)
    const all = Object.values(r.files).flat()
    expect(all.some((f) => f.startsWith("packages/ui/"))).toBe(false)
    expect(r.bindings.map((b) => b.endpoint)).toEqual(expect.arrayContaining(["endpoint:GET /api/users", "endpoint:POST /api/users/{}/ban", "endpoint:GET /api/invoices"]))
  })
})

describe("bindCalls on bindings-extra", () => {
  const ENDPOINTS: EndpointFact[] = ["/api/items", "/api/deep", "/api/shared"].map((p) => ({ key: `endpoint:GET ${p}`, method: "GET", path: p, inCode: true, approved: false }))
  const routes = [
    route("extra", "/one", "src/pages/one.tsx", "react-router"),
    route("extra", "/two", "src/pages/two.tsx", "react-router"),
    route("extra", "/cycle", "src/pages/cycle-a.tsx", "react-router"),
    route("extra", "/deep", "src/pages/deep.tsx", "react-router"),
    route("extra", "/", "src/router.tsx", "react-router", "low"),
  ]
  it("survives cycles, stops at depth 6, doubles shared calls and skips low routes", async () => {
    const r = await run("bindings-extra", routes, ENDPOINTS)
    expectGolden("bindings-extra", r)
    const s = sites(r)
    // cycle: a -> b -> a, the call in b is bound once
    expect(s.filter((x) => x.includes("endpoint:GET /api/items"))).toHaveLength(1)
    // depth: level6 (6 hops) is in, level7 is out
    expect(s.some((x) => x.includes("/api/deep"))).toBe(true)
    expect(s.some((x) => x.includes("too-deep"))).toBe(false)
    // shared: one binding per route, but one call site
    expect(s.filter((x) => x.includes("/api/shared"))).toHaveLength(2)
    expect(r.files["extra:/one"]).toEqual(["src/pages/one.tsx", "src/pages/only-one.tsx"])
    expect(r.files["extra:/two"]).toEqual(["src/pages/two.tsx"])
    // the low route is skipped: no files, and its imports (the router file imports every page) do not make pages "shared"
    expect(r.files["extra:/"]).toBeUndefined()
    expect(r.bindings.every((b) => !b.screen.endsWith("/home"))).toBe(true)
    expect(r.totals).toEqual({ total: 3, matched: 3, unmatched: 0 })
  })
})

describe("bindCalls ownership", () => {
  const routes = [
    route("s", "/a", "src/a.tsx", "react-router"),
    route("s", "/b", "src/b.tsx", "react-router"),
    route("s", "/low", "src/low.tsx", "react-router", "low"),
  ]
  it("a low-confidence route (it points at the router file) takes no ownership from the real screens", async () => {
    const r = await run("bindings-fix-shared", routes, [])
    expect(r.files["s:/a"]).toEqual(["src/a.tsx", "src/mine.tsx"])
    expect(r.files["s:/b"]).toEqual(["src/b.tsx"])
    expect(r.files["s:/low"]).toBeUndefined()
  })
  it("claims only route files when the time budget cuts the reach loop", async () => {
    const ctx = await fixtureContext("bindings-fix-shared")
    let calls = 0
    // expired() flips after the first check, so the second route is never followed
    const cut = { ...ctx, expired: () => ++calls > 1 } as typeof ctx
    const r = bindCalls(cut, buildImportGraph(ctx), routes, [])
    expect(Object.fromEntries(r.files)).toEqual({ "s:/a": ["src/a.tsx"], "s:/b": ["src/b.tsx"] })
    expect(ctx.coverage.truncated).toBe(true)
  })
})

describe("bindCalls binding cap", () => {
  const routes = Array.from({ length: 40 }, (_, i) => route("c", `/p${String(i).padStart(2, "0")}`, `src/p${String(i).padStart(2, "0")}.tsx`, "react-router"))
  const endpoints: EndpointFact[] = [{ key: "endpoint:GET /api/items/{}", method: "GET", path: "/api/items/:id", inCode: true, approved: false }]
  it("keeps a fair share for every screen and keeps totals before the cut", async () => {
    const ctx = await fixtureContext("bindings-fix-cap")
    const r = bindCalls(ctx, buildImportGraph(ctx), routes, endpoints, { maxBindings: 300 })
    expect(r.bindings.length).toBeLessThanOrEqual(300)
    const per = new Map<string, number>()
    for (const b of r.bindings) per.set(b.screen, (per.get(b.screen) ?? 0) + 1)
    expect(per.size).toBe(40)
    expect(Math.min(...per.values())).toBeGreaterThanOrEqual(5)
    expect(r.calls).toHaveLength(r.bindings.length)
    expect(r.totals.total).toBe(30)
    const order = r.bindings.map((b) => `${b.screen}|${b.file}|${String(b.line).padStart(5, "0")}`)
    expect(order).toEqual([...order].sort())
    expect(ctx.coverage.truncated).toBe(true)
  })
  it("trims the biggest screens first when five per screen still exceeds the cap", async () => {
    const ctx = await fixtureContext("bindings-fix-cap")
    const r = bindCalls(ctx, buildImportGraph(ctx), routes, endpoints, { maxBindings: 100 })
    expect(r.bindings).toHaveLength(100)
    const screens = new Set(r.bindings.map((b) => b.screen))
    expect(screens.size).toBe(40)
  })
})
