import { appendFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { driftCounts, parseDesignScan } from "../../../../../shared/design-scan"
import { memoryKv } from "../../../structure/__tests__/memory-kv"
import { brandFixture, screenFixture } from "../../__tests__/helpers"
import { loadScan } from "../../profile-store"
import { readDesignModel } from "../../store"
import { runDesignScan } from "../scan"
import { ensureScan, refreshScan } from "../service"
import { cleanupCopies, copyFixture, modelOf } from "./scan-helpers"
import { fixtureRoot, MONOREPO_ENDPOINTS, NEXT_APP_ENDPOINTS, VITE_RR_ENDPOINTS } from "./fixtures"

cleanupCopies()

const token = (key: string, light: string, dark: string, role?: string) => ({ key, type: "color", ...(role ? { role } : {}), themes: { light, dark } })
const SCREENS = {
  orders: () => screenFixture("orders", {
    key: "screen:shop-web/orders", route: "/orders", source: { file: "app/orders/page.tsx" },
    data: [{ id: "orders", reads: "endpoint:GET /api/orders" }],
    actions: [
      { id: "cancel", kind: "mutate", calls: "endpoint:POST /api/orders/:id/cancel", onSuccess: "x", onError: "y" },
      { id: "refund", kind: "mutate", calls: "endpoint:POST /api/orders/:id/refund", onSuccess: "x", onError: "y" },
    ],
  }),
  cart: () => screenFixture("cart", { key: "screen:shop-web/cart", route: "/cart", data: [], actions: [] }),
  detail: () => screenFixture("orders.id", { key: "screen:shop-web/orders.id", route: "/orders/:orderId", data: [{ id: "order", reads: "endpoint:GET /api/orders/:id" }], actions: [] }),
}
const brand = () => ({
  ...brandFixture(),
  tokens: [
    token("token:color.brand", "#0034ff", "#4d79ff", "accent"),
    token("token:color.accent", "#ff0000", "#ff0000"),
    token("token:color.background", "#ffffff", "#0b0b0c", "background"),
    { key: "token:radius.md", type: "radius", value: "10px" },
  ],
})

const base = (root: string) => ({
  root, branch: "main", designHash: "h", endpoints: NEXT_APP_ENDPOINTS, endpointsKnown: true,
  model: modelOf({ brand: brand(), screens: [SCREENS.orders(), SCREENS.cart(), SCREENS.detail()] }),
})

describe("the scan driver on the Next app router fixture", () => {
  it("returns a scan that fits its contract with routes, tokens, components, raw values and bindings", async () => {
    const { scan } = await runDesignScan(base(fixtureRoot("next-app")))
    expect(parseDesignScan(scan)).toEqual(scan)
    expect(scan.stacks).toEqual(["next-app", "tailwind4"])
    expect(scan.routes.map((r) => r.route)).toEqual(["/", "/dashboard", "/docs/:slug+", "/orders", "/orders/:id", "/orders/:id/edit", "/pricing", "/shop/:category*"])
    expect(scan.tokens.length).toBeGreaterThan(5)
    expect(scan.components.map((c) => c.name)).toEqual(["Button", "Card", "CardHeader", "OrderTable"])
    expect(scan.rawValues.map((r) => r.file).sort()).toEqual(["app/globals.css", "app/orders/[id]/page.tsx", "app/page.tsx", "components/orders/order-table.tsx"])
    expect(scan.coverage).toMatchObject({ truncated: false, ignored: { parallel: 1, intercepting: 2, layouts: 3, handlers: 1 }, calls: { total: 5, matched: 4, unmatched: 1 } })
  })

  it("matches routes to design screens (by source file, then by route shape) and lists the files that belong to a screen alone", async () => {
    const { scan } = await runDesignScan(base(fixtureRoot("next-app")))
    const byRoute = Object.fromEntries(scan.routes.map((r) => [r.route, r.screenKey]))
    expect(byRoute["/orders"]).toBe("screen:shop-web/orders")
    expect(byRoute["/orders/:id"]).toBe("screen:shop-web/orders.id")
    expect(byRoute["/pricing"]).toBeUndefined()
    const orders = scan.routes.find((r) => r.route === "/orders")!
    expect(orders.files).toEqual(["app/orders/page.tsx", "app/orders/error.tsx", "app/orders/loading.tsx", "components/orders/order-table.tsx", "lib/api.ts"])
    // the button is reached from two screens: shared, not part of either
    expect(orders.files).not.toContain("components/ui/button.tsx")
  })

  it("produces drift for the statuses the fixture exercises, with stable ids and locations", async () => {
    const a = await runDesignScan(base(fixtureRoot("next-app")))
    const b = await runDesignScan(base(fixtureRoot("next-app")))
    expect(a.scan.drift.map((d) => d.id)).toEqual(b.scan.drift.map((d) => d.id))
    const counts = driftCounts(a.scan)
    expect(counts).toMatchObject({ "missing-in-code": 1, "request-gone": 1, "binding-without-call": 1, "token-diverged": 3, "unplanned-call": 1, "extra-in-code": 6, "raw-value": 4 })
    const subjects = (s: string) => a.scan.drift.filter((d) => d.status === s).map((d) => d.subject)
    expect(subjects("missing-in-code")).toEqual(["screen:shop-web/cart"])
    expect(subjects("request-gone")).toEqual(["screen:shop-web/orders:endpoint:POST /api/orders/{}/refund"])
    expect(subjects("unplanned-call")).toEqual(["screen:shop-web/orders.id:endpoint:GET /api/unknown-thing"])
    expect(subjects("token-diverged").sort()).toEqual(["token:color.accent", "token:color.accent#dark", "token:radius.md"])
    // a call the server does not have is counted, never matched by guess
    expect(a.scan.bindings.find((x) => x.endpoint === "endpoint:GET /api/unknown-thing")).toMatchObject({ matched: 0, unmatched: 1 })
    // the same colour in another notation (#0034ff vs the brand token) is not drift
    expect(subjects("token-diverged")).not.toContain("token:color.brand")
    // every state-not-found carries probable and a code location (none in this fixture: all described states have signs)
    for (const d of a.scan.drift.filter((x) => x.status === "state-not-found")) expect(d.probable === true && !!d.where).toBe(true)
  })

  it("reports request-gone only when the server's requests are known", async () => {
    const { scan } = await runDesignScan({ ...base(fixtureRoot("next-app")), endpointsKnown: false, endpoints: [] })
    expect(driftCounts(scan)["request-gone"]).toBe(0)
  })
})

describe("the scan driver on the other fixtures", () => {
  it("reads Vite + react-router with Tailwind 4", async () => {
    const { scan } = await runDesignScan({ root: fixtureRoot("vite-rr"), branch: null, designHash: "h", endpoints: VITE_RR_ENDPOINTS, endpointsKnown: true, model: modelOf({}) })
    expect(scan.stacks).toEqual(["react-router", "tailwind4"])
    expect(scan.routes.map((r) => r.kind)).toEqual(Array(scan.routes.length).fill("react-router"))
    expect(scan.routes.map((r) => r.route)).toContain("/products/:productId")
    expect(scan.coverage?.calls.matched).toBeGreaterThanOrEqual(4)
    // no design yet: no missing/extra screens, only the raw literal values the fixture really has
    expect(scan.drift.map((d) => d.status)).toEqual(["raw-value", "raw-value"])
    expect(scan.drift.map((d) => d.subject)).toEqual(["src/components/layout/sidebar.tsx", "src/index.css"])
  })

  it("reads a monorepo: two apps, ids from the manifest by dir, the API package is no app", async () => {
    const model = { ...modelOf({}), manifest: { version: 1 as const, apps: [{ id: "storefront", kind: "web" as const, dir: "apps/web" }] } }
    const { scan } = await runDesignScan({ root: fixtureRoot("monorepo"), branch: null, designHash: "h", endpoints: MONOREPO_ENDPOINTS, endpointsKnown: true, model })
    expect(scan.stacks).toEqual(["next-app", "react-router", "tailwind4"])
    expect(new Set(scan.routes.map((r) => r.app))).toEqual(new Set(["storefront", "admin"]))
    expect(scan.routes.find((r) => r.file === "apps/web/src/app/billing/page.tsx")).toBeTruthy()
    expect(scan.bindings.map((b) => b.endpoint).sort()).toEqual(["endpoint:GET /api/invoices", "endpoint:GET /api/users", "endpoint:POST /api/users/{}/ban"])
  })

  it("an empty folder is an empty scan that says it recognised nothing, not an error", async () => {
    const root = copyFixture("tokens-extra")
    const { scan } = await runDesignScan({ root, branch: null, designHash: "h", endpoints: [], endpointsKnown: false, model: modelOf({}) })
    expect(scan.routes).toBeDefined()
    expect(scan.drift.filter((d) => d.status === "missing-in-code")).toEqual([])
  })
})

describe("budgets and truncation are reported, never silent", () => {
  it("a file budget leaves files out and says so in the coverage", async () => {
    const { scan } = await runDesignScan({ ...base(fixtureRoot("next-app")), budget: { maxFiles: 6 } })
    expect(scan.coverage).toMatchObject({ truncated: true })
    expect(scan.coverage!.filesSkipped).toBeGreaterThan(0)
    expect(scan.coverage!.reasons.join(" ")).toMatch(/beyond the limit of 6/)
    expect(parseDesignScan(scan)).toEqual(scan)
  })

  it("a size budget skips big files and a total-bytes budget stops reading", async () => {
    const big = await runDesignScan({ ...base(fixtureRoot("next-app")), budget: { maxFileBytes: 200 } })
    expect(big.scan.coverage!.truncated).toBe(true)
    expect(big.scan.coverage!.reasons.join(" ")).toMatch(/larger than/)
    const total = await runDesignScan({ ...base(fixtureRoot("next-app")), budget: { maxTotalBytes: 1500 } })
    expect(total.scan.coverage!.truncated).toBe(true)
    expect(total.scan.coverage!.reasons.join(" ")).toMatch(/size budget/)
  })

  it("a time budget that is already spent still returns a valid, truncated scan", async () => {
    let t = 0
    const { scan } = await runDesignScan({ ...base(fixtureRoot("next-app")), now: () => (t += 50_000), budget: { budgetMs: 1000 } })
    expect(scan.coverage!.truncated).toBe(true)
    expect(scan.coverage!.reasons.join(" ")).toMatch(/time budget/)
    expect(parseDesignScan(scan)).toEqual(scan)
  })

  it("lists over the contract caps are cut and flagged (raw values)", async () => {
    const root = copyFixture("next-app")
    for (let i = 0; i < 520; i++) writeFileSync(join(root, "components", `raw-${i}.tsx`), `export function R${i}() { return <div style={{ color: "#ff00${(i % 90 + 10).toString(16).padStart(2, "0")}" }}>x</div> }\n`)
    const { scan } = await runDesignScan({ ...base(root), budget: { maxFiles: 9000 } })
    expect(scan.rawValues).toHaveLength(500)
    expect(scan.coverage!.truncated).toBe(true)
    expect(scan.coverage!.reasons.join(" ")).toMatch(/only the 500 files with the most literals/)
  })
})

describe("storing and reusing a scan per project and branch", () => {
  const roots = (root: string) => ({ projectId: "p1", root, projectPath: "/project-main" })

  it("stores the scan under the branch of the working copy and reuses it while nothing changed", async () => {
    const root = copyFixture("next-app")
    const kv = memoryKv()
    const deps = { sqlite: kv, now: () => 5_000, branchOf: async () => "feat/design", endpoints: () => ({ endpoints: NEXT_APP_ENDPOINTS, known: true }) }
    const loaded = await readDesignModel(root)
    const first = await ensureScan(roots(root), loaded, deps)
    expect(first.reused).toBe(false)
    expect(first.scan.branch).toBe("feat/design")
    expect(loadScan("p1", kv, "feat/design")).toEqual(first.scan)
    expect(loadScan("p1", kv).routes).toEqual([])
    const second = await ensureScan(roots(root), loaded, deps)
    expect(second.reused).toBe(true)
    expect(second.scan).toEqual(first.scan)
  })

  it("scans again when a file changes, when the design changes and when the server's requests change", async () => {
    const root = copyFixture("next-app")
    const kv = memoryKv()
    const ep = { endpoints: NEXT_APP_ENDPOINTS, known: true }
    const deps = { sqlite: kv, now: () => 5_000, branchOf: async () => "b", endpoints: () => ep }
    const loaded = await readDesignModel(root)
    await ensureScan(roots(root), loaded, deps)
    appendFileSync(join(root, "app", "page.tsx"), "// edited\n")
    // mtime may be equal at second resolution; the size differs
    expect((await ensureScan(roots(root), loaded, deps)).reused).toBe(false)
    expect((await ensureScan(roots(root), loaded, deps)).reused).toBe(true)
    expect((await ensureScan(roots(root), { ...loaded, files: [{ path: "brand.json", content: "{}" }] }, deps)).reused).toBe(false)
    ep.endpoints = [...NEXT_APP_ENDPOINTS, { key: "endpoint:GET /api/new", method: "GET", path: "/api/new", inCode: true, approved: false }]
    expect((await ensureScan(roots(root), loaded, deps)).reused).toBe(false)
  })

  it("two scans of the same working copy started together share one run", async () => {
    const root = copyFixture("next-app")
    const kv = memoryKv()
    const deps = { sqlite: kv, now: () => 5_000, branchOf: async () => "b", endpoints: () => ({ endpoints: NEXT_APP_ENDPOINTS, known: true }) }
    const loaded = await readDesignModel(root)
    const [a, b] = await Promise.all([refreshScan(roots(root), loaded, deps), refreshScan(roots(root), loaded, deps)])
    expect(b.scan).toBe(a.scan)
    // finished runs are not kept: the next call scans again
    const c = await refreshScan(roots(root), loaded, deps)
    expect(c.scan).not.toBe(a.scan)
    expect(c.scan).toEqual(a.scan)
  })

  it("keeps the project's main copy under the plain project key and a worktree under its branch", async () => {
    const root = copyFixture("next-app")
    const kv = memoryKv()
    const deps = { sqlite: kv, now: () => 5_000, branchOf: async () => "main", endpoints: () => ({ endpoints: [], known: false }) }
    const loaded = await readDesignModel(root)
    await refreshScan({ projectId: "p1", root, projectPath: root }, loaded, deps)
    expect(loadScan("p1", kv).routes.length).toBeGreaterThan(0)
    expect(loadScan("p1", kv, "main").routes).toEqual([])
    await refreshScan(roots(root), loaded, { ...deps, branchOf: async () => "feat/x" })
    expect(loadScan("p1", kv, "feat/x").routes.length).toBeGreaterThan(0)
  })
})
