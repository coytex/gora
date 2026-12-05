import { describe, expect, it } from "vitest"
import {
  DESIGN_SCAN_LIMITS, scanDriftSchema,
  type DriftStatus, type ScanBinding, type ScanRoute, type ScanToken,
} from "../../../../../shared/design-scan"
import type { DesignModel } from "../../../../../shared/design"
import { brandFixture, screenFixture } from "../../__tests__/helpers"
import { computeDrift, type DriftInput } from "../drift"

const route = (id: string, over: Partial<ScanRoute> = {}): ScanRoute => ({ id, app: "web", route: "/orders", file: "app/orders/page.tsx", kind: "next-app", confidence: "high", ...over })
const model = (screenOver: Record<string, unknown> = {}, brand: unknown = brandFixture()): DesignModel =>
  ({ brand, components: [], screens: [screenFixture("orders.list", screenOver)], journeys: [] }) as unknown as DesignModel
const binding = (endpoint: string, over: Partial<ScanBinding> = {}): ScanBinding => ({ id: "b-" + endpoint, screen: "screen:web/orders.list", endpoint, file: "app/orders/page.tsx", line: 12, matched: 1, unmatched: 0, ...over })
const ep = (key: string, over: Record<string, unknown> = {}) => ({ key, method: "GET", path: "/", inCode: true, approved: false, ...over })
const ORDERS = "endpoint:GET /api/orders"
const CANCEL = "endpoint:POST /api/orders/{}/cancel"
const base = (over: Partial<DriftInput> = {}): DriftInput => ({
  model: model(), routes: [route("r1")], tokens: [], raw: [], bindings: [binding(ORDERS), binding(CANCEL)],
  states: {}, endpoints: [ep(ORDERS), ep(CANCEL)], endpointsKnown: true, scannedApps: ["web"], ...over,
})
const run = (over: Partial<DriftInput> = {}) => computeDrift(base(over))
const of = (r: ReturnType<typeof run>, s: DriftStatus) => r.drift.filter((d) => d.status === s)
const tok = (name: string, values: ScanToken["values"], file = "app/globals.css"): ScanToken => ({ id: "t" + name + file, name, values, source: { file, line: 3 } })

describe("computeDrift", () => {
  it("is quiet when design and code agree", () => {
    expect(run().drift).toEqual([])
  })

  it("missing-in-code: a design screen without a route", () => {
    const r = run({ routes: [route("r1", { route: "/other", file: "app/other/page.tsx" })], bindings: [] })
    expect(of(r, "missing-in-code").map((d) => d.subject)).toEqual(["screen:web/orders.list"])
    // twin: app not scanned, or screen matched
    expect(of(run({ routes: [], bindings: [], scannedApps: ["admin"] }), "missing-in-code")).toEqual([])
    expect(of(run(), "missing-in-code")).toEqual([])
  })

  it("missing-in-code carries the source file when set", () => {
    const m = model({ source: { file: "app/orders/old.tsx" } })
    const r = run({ model: m, routes: [route("r1", { route: "/x", file: "app/x/page.tsx" })], bindings: [] })
    expect(of(r, "missing-in-code")[0]!.where).toEqual({ file: "app/orders/old.tsx" })
  })

  it("extra-in-code: a route without a screen, only when the app has a design", () => {
    const routes = [route("r1"), route("r2", { route: "/settings", file: "app/settings/page.tsx" })]
    expect(of(run({ routes }), "extra-in-code").map((d) => d.subject)).toEqual(["screen:web/settings"])
    expect(of(run({ routes: [...routes, route("r3", { app: "admin", route: "/a", file: "a.tsx" })] }), "extra-in-code")).toHaveLength(1)
    expect(of(run({ routes: [route("r1"), route("r4", { route: "/low", file: "l.tsx", confidence: "low" })] }), "extra-in-code")).toEqual([])
    expect(of(run({ model: { ...model(), screens: [] }, bindings: [], endpointsKnown: false }), "extra-in-code")).toEqual([])
  })

  it("token-diverged: a different colour, per theme", () => {
    const tokens = [tok("--color-accent", { light: "#ff0000", dark: "#4d79ff" })]
    const r = run({ tokens })
    const items = of(r, "token-diverged")
    expect(items.map((d) => d.subject)).toEqual(["token:color.accent"])
    expect(items[0]!.message).toContain("#0034ff")
    expect(items[0]!.message).toContain("#ff0000")
    expect(items[0]!.where).toEqual({ file: "app/globals.css", line: 3 })
    const dark = of(run({ tokens: [tok("--color-accent", { light: "#0034ff", dark: "#ff0000" })] }), "token-diverged")
    expect(dark.map((d) => d.subject)).toEqual(["token:color.accent#dark"])
  })

  it("token-diverged: the same colour in oklch or an hsl triplet is not drift", () => {
    const same = [tok("--color-accent", { light: "oklch(0.486 0.2903 264.11)" })]
    expect(of(run({ tokens: same }), "token-diverged")).toEqual([])
    expect(of(run({ tokens: [tok("--color-bg", { light: "0 0% 100%" })] }), "token-diverged")).toEqual([])
    expect(of(run({ tokens: [tok("--color-accent", { light: "oklch(0.8 0.15 90)" })] }), "token-diverged")).toHaveLength(1)
  })

  it("token-diverged: var() and unparseable values are skipped; dark only when the scan has one", () => {
    expect(of(run({ tokens: [tok("--color-accent", { light: "var(--blue)" })] }), "token-diverged")).toEqual([])
    expect(of(run({ tokens: [tok("--color-accent", { light: "banana" })] }), "token-diverged")).toEqual([])
    expect(of(run({ tokens: [tok("--color-accent", { light: "#0034ff" })] }), "token-diverged")).toEqual([])
  })

  it("token-diverged: non-colours compare normalised, rem as 16px; one item per token when apps repeat a name", () => {
    expect(of(run({ tokens: [tok("--space-4", { default: "1rem" })] }), "token-diverged")).toEqual([])
    const r = run({ tokens: [tok("--space-4", { default: "20px" }, "a/x.css"), tok("--space-4", { default: "24px" }, "b/x.css")] })
    expect(of(r, "token-diverged")).toHaveLength(1)
  })

  it("raw-value: one per file with literals", () => {
    const r = run({ raw: [{ file: "src/a.tsx", colors: 2, sizes: 1, spacing: 0, lines: [7, 9] }, { file: "src/b.tsx", colors: 0, sizes: 0, spacing: 0, lines: [] }] })
    const items = of(r, "raw-value")
    expect(items).toHaveLength(1)
    expect(items[0]!.where).toEqual({ file: "src/a.tsx", line: 7 })
    expect(items[0]!.message).toContain("2 literal colours")
  })

  it("state-not-found: probable, only with a code location and detection data", () => {
    const hints = { loading: { found: true }, empty: { found: false }, error: { found: false } }
    const r = run({ states: { r1: hints } })
    const items = of(r, "state-not-found")
    expect(items.map((d) => d.subject)).toEqual(["screen:web/orders.list#empty", "screen:web/orders.list#error"])
    expect(items.every((d) => d.probable === true && d.where?.file === "app/orders/page.tsx")).toBe(true)
    // no detection run, low confidence, no file: nothing
    expect(of(run({ states: {} }), "state-not-found")).toEqual([])
    expect(of(run({ routes: [route("r1", { confidence: "low" })], states: { r1: hints } }), "state-not-found")).toEqual([])
    expect(of(run({ routes: [route("r1", { file: "" })], states: { r1: hints } }), "state-not-found")).toEqual([])
  })

  it("state-not-found: never for notNeeded, ready or edge", () => {
    const m = model({ states: [{ id: "ready" }, { id: "empty", notNeeded: "always has rows" }, { id: "edge", note: "x" }] })
    const all = { loading: { found: false }, empty: { found: false }, error: { found: false } }
    expect(of(run({ model: m, states: { r1: all } }), "state-not-found")).toEqual([])
  })

  it("unplanned-call: a binding the design does not list", () => {
    const b = binding("endpoint:DELETE /api/orders/{}", { unmatched: 1, line: 40 })
    const items = of(run({ bindings: [binding(ORDERS), binding(CANCEL), b] }), "unplanned-call")
    expect(items).toHaveLength(1)
    expect(items[0]!.where).toEqual({ file: "app/orders/page.tsx", line: 40 })
    expect(items[0]!.message).toContain("missing from the server structure")
    expect(of(run(), "unplanned-call")).toEqual([])
  })

  it("unplanned-call: calls in a file shared with other screens are not charged to this screen", () => {
    const shared = binding("endpoint:GET /api/nav", { file: "lib/api.ts", line: 4 })
    const own = binding("endpoint:GET /api/own-extra", { file: "app/orders/page.tsx", line: 9 })
    const routes = [route("r1", { files: ["app/orders/page.tsx", "components/orders/table.tsx"] })]
    const items = of(run({ routes, bindings: [binding(ORDERS), binding(CANCEL), shared, own] }), "unplanned-call")
    expect(items.map((d) => d.subject)).toEqual(["screen:web/orders.list:endpoint:GET /api/own-extra"])
    // a route without a files list (older scan) keeps judging every reached call
    expect(of(run({ bindings: [binding(ORDERS), binding(CANCEL), shared] }), "unplanned-call")).toHaveLength(1)
  })

  it("token-diverged: a bare --name is only compared for a two-part token key", () => {
    const brand = { ...(brandFixture() as Record<string, unknown>), tokens: [
      { key: "token:color.text.primary", type: "color", themes: { light: "#111111", dark: "#eeeeee" } },
      { key: "token:color.primary", type: "color", themes: { light: "#111111", dark: "#eeeeee" } },
    ] }
    const tokens = [tok("--primary", { light: "#2563eb", dark: "#3b82f6" })]
    const items = of(run({ model: model({}, brand), tokens }), "token-diverged").map((d) => d.subject)
    // token:color.primary is the shadcn-style --primary; token:color.text.primary has no such variable and is not judged against it
    expect(items.sort()).toEqual(["token:color.primary", "token:color.primary#dark"])
  })

  it("binding-without-call: a design request no call reaches; planned ones are exempt", () => {
    const r = run({ bindings: [binding(ORDERS)] })
    expect(of(r, "binding-without-call").map((d) => d.subject)).toEqual([`screen:web/orders.list:${CANCEL}`])
    const planned = model({ data: [{ id: "orders", reads: ORDERS }, { id: "x", reads: "endpoint:GET /api/later", planned: true }], actions: [] })
    expect(of(run({ model: planned, bindings: [binding(ORDERS)] }), "binding-without-call")).toEqual([])
    expect(of(run({ bindings: [binding(ORDERS), binding(CANCEL)] }), "binding-without-call")).toEqual([])
  })

  it("unit-prefixed and suffix-different endpoint keys count as the same request", () => {
    const r = run({
      bindings: [binding("endpoint:api/GET /api/orders"), binding("endpoint:POST /v1/api/orders/{}/cancel")],
      endpoints: [ep("endpoint:api/GET /api/orders"), ep("endpoint:POST /v1/api/orders/{}/cancel")],
    })
    expect(r.drift).toEqual([])
  })

  it("request-gone: only when the structure is known, planned and approved are fine", () => {
    const gone = run({ endpoints: [ep(ORDERS)] })
    expect(of(gone, "request-gone").map((d) => d.subject)).toEqual([`screen:web/orders.list:${CANCEL}`])
    expect(of(gone, "request-gone")[0]!.where).toBeUndefined()
    expect(of(run({ endpoints: [ep(ORDERS), ep(CANCEL, { inCode: false, approved: true })] }), "request-gone")).toEqual([])
    expect(of(run({ endpoints: [ep(ORDERS), ep(CANCEL, { inCode: false })] }), "request-gone")).toHaveLength(1)
    expect(of(run({ endpoints: [], endpointsKnown: false }), "request-gone")).toEqual([])
    const planned = model({ data: [{ id: "orders", reads: ORDERS }, { id: "x", reads: "endpoint:GET /api/later", planned: true }], actions: [] })
    expect(of(run({ model: planned, endpoints: [ep(ORDERS)] }), "request-gone")).toEqual([])
  })

  it("every item parses with scanDriftSchema", () => {
    const r = run({
      routes: [route("r1"), route("r2", { route: "/s", file: "s.tsx" })], bindings: [binding("endpoint:GET /nope")], endpoints: [],
      tokens: [tok("--color-accent", { light: "#ff0000" })], raw: [{ file: "a.tsx", colors: 1, sizes: 0, spacing: 0, lines: [2] }],
      states: { r1: { loading: { found: false }, empty: { found: false }, error: { found: false } } },
    })
    const seen = new Set(r.drift.map((d) => d.status))
    expect(seen.size).toBeGreaterThanOrEqual(6)
    for (const d of r.drift) {
      expect(scanDriftSchema.safeParse(d).success, JSON.stringify(d)).toBe(true)
      expect(d.message.length).toBeLessThanOrEqual(300)
    }
  })

  it("ids are stable and the output does not depend on input order", () => {
    const input = base({
      routes: [route("r1"), route("r2", { route: "/s", file: "s.tsx" }), route("r3", { route: "/t", file: "t.tsx" })],
      raw: [{ file: "b.tsx", colors: 1, sizes: 0, spacing: 0, lines: [1] }, { file: "a.tsx", colors: 1, sizes: 0, spacing: 0, lines: [1] }],
      bindings: [binding(ORDERS), binding("endpoint:GET /z"), binding("endpoint:GET /y")], endpoints: [],
    })
    const a = computeDrift(input)
    expect(computeDrift(input)).toEqual(a)
    const shuffled = { ...input, routes: [...input.routes].reverse(), raw: [...input.raw].reverse(), bindings: [...input.bindings].reverse() }
    expect(computeDrift(shuffled)).toEqual(a)
  })

  it("orders by severity then subject", () => {
    const r = run({
      routes: [route("r1"), route("r2", { route: "/s", file: "s.tsx" })], endpoints: [], bindings: [binding(ORDERS)],
      raw: [{ file: "a.tsx", colors: 1, sizes: 0, spacing: 0, lines: [1] }],
    })
    const order = ["request-gone", "binding-without-call", "unplanned-call", "missing-in-code", "token-diverged", "state-not-found", "extra-in-code", "raw-value"]
    const idx = r.drift.map((d) => order.indexOf(d.status))
    expect(idx).toEqual([...idx].sort((x, y) => x - y))
    expect(r.drift[0]!.status).toBe("request-gone")
    expect(r.drift.at(-1)!.status).toBe("raw-value")
  })

  it("caps at the limit from the end of the order and reports truncation", () => {
    const raw = Array.from({ length: 1600 }, (_, i) => ({ file: `src/f${i}.tsx`, colors: 1, sizes: 0, spacing: 0, lines: [1] }))
    const r = run({ raw, endpoints: [ep(ORDERS)] })
    expect(r.truncated).toBe(true)
    expect(r.drift).toHaveLength(DESIGN_SCAN_LIMITS.drift)
    expect(of(r, "request-gone")).toHaveLength(1)
    expect(of(r, "raw-value")).toHaveLength(DESIGN_SCAN_LIMITS.drift - 1)
    expect(run().truncated).toBe(false)
  })
})
