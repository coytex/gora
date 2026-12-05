import { describe, expect, it } from "vitest"
import {
  DESIGN_SCAN_LIMITS, DRIFT_STATUSES, driftCounts, driftId, emptyDesignScan, isEmptyScan, parseDesignScan, scanId, type DesignScan,
} from "./design-scan"

const full = (): DesignScan => ({
  version: 1, scannedAt: 1_700_000_000_000, branch: "main", stacks: ["next-app", "tailwind4"],
  routes: [{ id: scanId("route", "web", "/orders"), app: "web", route: "/orders", file: "app/orders/page.tsx", kind: "next-app", confidence: "high", screenKey: "screen:web/orders.list", name: "Orders" }],
  tokens: [{ id: scanId("token", "--brand"), name: "--brand", values: { light: "#fff", dark: "#000" }, source: { file: "app/globals.css", line: 3 }, kind: "color" }],
  components: [{ id: scanId("component", "Button"), name: "Button", file: "ui/button.tsx", line: 4, usedBy: 12 }],
  rawValues: [{ file: "app/orders/page.tsx", colors: 2, sizes: 1, spacing: 0 }],
  bindings: [{ id: scanId("binding", "a", "b"), screen: "screen:web/orders.list", endpoint: "endpoint:GET /api/orders", file: "app/orders/page.tsx", line: 10, matched: 1, unmatched: 0 }],
  drift: [
    { id: driftId("missing-in-code", "screen:web/cart"), status: "missing-in-code", subject: "screen:web/cart", message: "No route" },
    { id: driftId("state-not-found", "screen:web/orders.list#empty"), status: "state-not-found", subject: "screen:web/orders.list#empty", message: "No empty state", probable: true },
  ],
})

describe("design scan contract", () => {
  it("parses the empty scan and a full fixture", () => {
    expect(parseDesignScan(emptyDesignScan())).toEqual(emptyDesignScan())
    expect(isEmptyScan(emptyDesignScan())).toBe(true)
    expect(parseDesignScan(full())).toEqual(full())
    expect(isEmptyScan(full())).toBe(false)
  })

  it("requires probable on state-not-found and forbids it elsewhere", () => {
    const s = full()
    s.drift[1] = { ...s.drift[1]!, probable: undefined }
    expect(parseDesignScan(s)).toBeNull()
    const t = full()
    t.drift[0] = { ...t.drift[0]!, probable: true }
    expect(parseDesignScan(t)).toBeNull()
  })

  it("rejects an unknown status and extra keys", () => {
    const s = full()
    ;(s.drift[0] as { status: string }).status = "weird"
    expect(parseDesignScan(s)).toBeNull()
    expect(parseDesignScan({ ...full(), extra: 1 })).toBeNull()
    expect(parseDesignScan({ ...full(), version: 2 })).toBeNull()
    expect(parseDesignScan(null)).toBeNull()
  })

  it("makes stable, distinct ids", () => {
    expect(scanId("route", "web", "/a")).toBe(scanId("route", "web", "/a"))
    expect(scanId("route", "a", "bc")).not.toBe(scanId("route", "ab", "c"))
    expect(scanId("route", "x")).not.toBe(scanId("token", "x"))
    expect(driftId("raw-value", "f.tsx", { file: "f.tsx", line: 1 })).not.toBe(driftId("raw-value", "f.tsx", { file: "f.tsx", line: 2 }))
    expect(driftId("raw-value", "f.tsx")).toBe(driftId("raw-value", "f.tsx"))
  })

  it("caps array sizes and string lengths", () => {
    const s = full()
    s.rawValues = Array.from({ length: DESIGN_SCAN_LIMITS.rawValues + 1 }, (_, i) => ({ file: `f${i}`, colors: 0, sizes: 0, spacing: 0 }))
    expect(parseDesignScan(s)).toBeNull()
    const t = full()
    t.drift[0] = { ...t.drift[0]!, message: "x".repeat(DESIGN_SCAN_LIMITS.text + 1) }
    expect(parseDesignScan(t)).toBeNull()
    const n = full()
    n.rawValues = [{ file: "f", colors: -1, sizes: 0, spacing: 0 }]
    expect(parseDesignScan(n)).toBeNull()
  })

  it("accepts the optional route files, component variants and props, and the coverage block; older scans without them still parse", () => {
    const s = full()
    s.routes[0] = { ...s.routes[0]!, files: ["app/orders/page.tsx", "components/orders/table.tsx"] }
    s.components[0] = { ...s.components[0]!, variants: ["variant:default", "size:sm"], props: ["asChild"] }
    s.coverage = {
      filesScanned: 10, filesSkipped: 2, truncated: true, reasons: ["The size budget ran out"], ignored: { parallel: 1, intercepting: 0, layouts: 2, handlers: 1 },
      calls: { total: 5, matched: 4, unmatched: 1 }, fingerprint: "abc123", durationMs: 40,
    }
    expect(parseDesignScan(s)).toEqual(s)
    expect(parseDesignScan(full())!.coverage).toBeUndefined()
    // strict: a coverage block with a stray key, too many files under a route or too many reasons is refused
    expect(parseDesignScan({ ...s, coverage: { ...s.coverage, extra: 1 } })).toBeNull()
    const many = full()
    many.routes[0] = { ...many.routes[0]!, files: Array.from({ length: DESIGN_SCAN_LIMITS.routeFiles + 1 }, (_, i) => `f${i}.tsx`) }
    expect(parseDesignScan(many)).toBeNull()
    expect(parseDesignScan({ ...s, coverage: { ...s.coverage, reasons: Array.from({ length: DESIGN_SCAN_LIMITS.reasons + 1 }, () => "r") } })).toBeNull()
  })

  it("counts drift by status", () => {
    const counts = driftCounts(full())
    expect(Object.keys(counts).sort()).toEqual([...DRIFT_STATUSES].sort())
    expect(counts["missing-in-code"]).toBe(1)
    expect(counts["state-not-found"]).toBe(1)
    expect(counts["raw-value"]).toBe(0)
  })
})
