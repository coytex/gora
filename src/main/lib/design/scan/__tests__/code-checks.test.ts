import { describe, expect, it } from "vitest"
import { emptyDesignScan, scanId, type DesignScan } from "../../../../../shared/design-scan"
import { blockingCount, flattenFindings } from "../../../../../shared/design-findings"
import { brandFixture, screenFixture } from "../../__tests__/helpers"
import { runCodeChecks } from "../code-checks"
import type { EndpointFact } from "../facts"
import { modelOf } from "./scan-helpers"

const S = "screen:web/orders"
const ep = (key: string, over: Partial<EndpointFact> = {}): EndpointFact => ({ key, method: key.split(" ")[0]!.replace("endpoint:", ""), path: key.split(" ")[1]!, inCode: true, approved: false, ...over })

const screen = (extra: Record<string, unknown> = {}) => screenFixture("orders", {
  key: S, route: "/orders", source: { file: "app/orders/page.tsx" },
  data: [{ id: "list", reads: "endpoint:GET /api/orders" }],
  actions: [{ id: "cancel", kind: "mutate", calls: "endpoint:POST /api/orders/:id/cancel", onSuccess: "x", onError: "y" }], ...extra,
})

const scanOf = (over: Partial<DesignScan> = {}): DesignScan => ({
  ...emptyDesignScan(1000), stacks: ["next-app"],
  routes: [{ id: scanId("route", "web", "app/orders/page.tsx"), app: "web", route: "/orders", file: "app/orders/page.tsx", kind: "next-app", confidence: "high", screenKey: S, files: ["app/orders/page.tsx", "components/orders/table.tsx"] }],
  rawValues: [{ file: "components/orders/table.tsx", colors: 2, sizes: 1, spacing: 0 }, { file: "lib/unrelated.ts", colors: 9, sizes: 0, spacing: 0 }],
  bindings: [
    { id: "b1", screen: S, endpoint: "endpoint:GET /api/orders", file: "components/orders/table.tsx", line: 3, matched: 1, unmatched: 0 },
    { id: "b2", screen: S, endpoint: "endpoint:GET /api/secret", file: "components/orders/table.tsx", line: 9, matched: 0, unmatched: 1 },
    { id: "b3", screen: S, endpoint: "endpoint:GET /api/nav", file: "components/shared/nav.tsx", line: 4, matched: 1, unmatched: 0 },
  ],
  drift: [{ id: "d", status: "raw-value", subject: "components/orders/table.tsx", message: "m", where: { file: "components/orders/table.tsx", line: 12 } }],
  ...over,
})

const input = (over: Record<string, unknown> = {}) => ({
  model: modelOf({ brand: brandFixture(), screens: [screen()] }), scan: scanOf(),
  endpoints: [ep("endpoint:GET /api/orders"), ep("endpoint:POST /api/orders/{}/cancel"), ep("endpoint:GET /api/nav")], endpointsKnown: true, claimed: new Set<string>(), ...over,
})
const find = (reports: ReturnType<typeof runCodeChecks>, id: string, sev?: string) => reports.filter((r) => r.id === id && (!sev || r.severity === sev))

describe("code checks over a stored scan", () => {
  it("raw values: block in the files of a claimed screen, warn when nobody holds it; unrelated files are never charged to the screen", () => {
    const claimed = runCodeChecks(input({ claimed: new Set([S]) }))
    const blocking = find(claimed, "code.raw-values", "block")[0]!
    expect(blocking.violations).toHaveLength(1)
    expect(blocking.violations[0]).toMatchObject({ where: S })
    expect(blocking.violations[0]!.message).toBe("components/orders/table.tsx:12: 2 colour, 1 size and 0 spacing literals outside tokens")
    expect(find(claimed, "code.raw-values", "warn")).toHaveLength(0)
    const open = runCodeChecks(input())
    expect(find(open, "code.raw-values", "block")[0]!.violations).toHaveLength(0)
    expect(find(open, "code.raw-values", "warn")[0]!.violations).toHaveLength(1)
    expect(blockingCount(open.filter((r) => r.id === "code.raw-values"))).toBe(0)
  })

  it("unplanned calls: block in the screen's own files, warn in shared ones; planned calls are fine", () => {
    const r = runCodeChecks(input())
    const own = find(r, "code.unplanned-calls", "block")[0]!
    expect(own.violations.map((v) => v.message)).toEqual(["components/orders/table.tsx:9 calls endpoint:GET /api/secret (not a request of the server structure), which is not in the schema of screen:web/orders"])
    const shared = find(r, "code.unplanned-calls", "warn")[0]!
    expect(shared.violations.map((v) => v.message)).toEqual(["components/shared/nav.tsx:4 calls endpoint:GET /api/nav, which is not in the schema of screen:web/orders"])
  })

  it("bound requests: judged against the code and the approved plan; silent when nothing is known", () => {
    const gone = runCodeChecks(input({ endpoints: [ep("endpoint:GET /api/orders")] }))
    expect(find(gone, "binding.exists")[0]!.violations.map((v) => v.where)).toEqual([`${S}@cancel`])
    const approved = runCodeChecks(input({ endpoints: [ep("endpoint:GET /api/orders"), ep("endpoint:POST /api/orders/{}/cancel", { inCode: false, approved: true })] }))
    expect(find(approved, "binding.exists")[0]!.violations).toEqual([])
    const draftOnly = runCodeChecks(input({ endpoints: [ep("endpoint:GET /api/orders"), ep("endpoint:POST /api/orders/{}/cancel", { inCode: false, approved: false })] }))
    expect(find(draftOnly, "binding.exists")[0]!.violations).toHaveLength(1)
    const unknown = runCodeChecks(input({ endpoints: [], endpointsKnown: false }))
    expect(find(unknown, "binding.exists")[0]!.violations).toEqual([])
    // a planned binding is checked at stage 3 like any other
    const planned = runCodeChecks(input({ endpoints: [ep("endpoint:GET /api/orders")], model: modelOf({ brand: brandFixture(), screens: [screen({ actions: [{ id: "cancel", kind: "mutate", calls: "endpoint:POST /api/orders/:id/cancel", planned: true, onSuccess: "x", onError: "y" }] })] }) }))
    expect(find(planned, "binding.exists")[0]!.violations[0]!.message).toMatch(/marked planned/)
  })

  it("the manifest's strictness applies: off drops a rule, warn softens it", () => {
    const manifest = { version: 1 as const, apps: [], checks: { "code.raw-values": "off" as const, "code.unplanned-calls": "warn" as const, "shots.coverage": "off" as const } }
    const r = runCodeChecks(input({ claimed: new Set([S]), model: { ...modelOf({ brand: brandFixture(), screens: [screen()] }), manifest } }))
    expect(find(r, "code.raw-values")).toHaveLength(0)
    expect(find(r, "shots.coverage")).toHaveLength(0)
    expect(find(r, "code.unplanned-calls").every((x) => x.severity === "warn")).toBe(true)
    expect(blockingCount(r)).toBe(0)
  })

  it("shots: a built screen needs a shot for each described state; notNeeded states do not", () => {
    const none = runCodeChecks(input())
    expect(find(none, "shots.coverage")[0]!.violations[0]!.message).toBe("screen:web/orders has no screenshot for states ready, loading, empty, error")
    const some = runCodeChecks(input({ shots: [{ screen: S, state: "ready" }, { screen: S, state: "loading" }, { screen: S, state: "empty" }, { screen: S, state: "error" }] }))
    expect(find(some, "shots.coverage")[0]!.violations).toEqual([])
    const unbuilt = runCodeChecks(input({ scan: scanOf({ routes: [] }), model: modelOf({ brand: brandFixture(), screens: [screen({ source: undefined })] }) }))
    expect(find(unbuilt, "shots.coverage")[0]!.violations).toEqual([])
  })

  it("token drift: the brand against the CSS values found, as a warning on the token", () => {
    const scan = scanOf({ tokens: [{ id: "t1", name: "--color-accent", values: { default: "#ff0000" }, source: { file: "app/globals.css", line: 3 }, kind: "color" }] })
    const r = runCodeChecks(input({ scan }))
    const drift = find(r, "css.token-drift")[0]!
    expect(drift.severity).toBe("warn")
    expect(drift.violations[0]).toMatchObject({ where: "token:color.accent" })
    expect(drift.violations[0]!.message).toMatch(/#0034ff in the design but #ff0000 in --color-accent at app\/globals\.css/)
  })

  it("`only` keeps the violations of one entity, and routes are re-matched against the current design (a stale screenKey is not trusted)", () => {
    const two = modelOf({ brand: brandFixture(), screens: [screen(), screenFixture("cart", { key: "screen:web/cart", route: "/cart", data: [{ id: "x", reads: "endpoint:GET /api/gone" }], actions: [] })] })
    const r = runCodeChecks(input({ model: two, only: "screen:web/cart", endpoints: [ep("endpoint:GET /api/orders")] }))
    expect(flattenFindings(r).every((f) => f.where.startsWith("screen:web/cart"))).toBe(true)
    // the screen was renamed since the scan: the route still pairs with it by file, and its bindings are found under the scan's key
    const renamed = modelOf({ brand: brandFixture(), screens: [screen({ key: "screen:web/orders-v2" })] })
    const rr = runCodeChecks(input({ model: renamed, claimed: new Set(["screen:web/orders-v2"]) }))
    expect(find(rr, "code.raw-values", "block")[0]!.violations).toHaveLength(1)
    expect(find(rr, "code.unplanned-calls", "block")[0]!.violations).toHaveLength(1)
  })
})
