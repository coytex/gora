import { describe, expect, it } from "vitest"
import { impactFixture } from "./impact-fixtures"
import { impactGroups, impactJump, impactLabel, impactSubject } from "./impact-model"

describe("impact groups", () => {
  it("lists the non-empty groups in reading order", () => {
    const result = impactFixture({ groups: { screens: [{ key: "screen:web/a", depth: 1, via: "endpoint:GET /x" }], tables: [{ key: "table:orders", depth: 1, via: "endpoint:GET /x" }], requests: [{ key: "endpoint:GET /x", depth: 1, via: "table:orders" }] } as never })
    expect(impactGroups(result).map((g) => g.id)).toEqual(["screens", "requests", "tables"])
  })

  it("says how many hits the server's cap left out of a group", () => {
    const base = impactFixture({ groups: { screens: [{ key: "screen:web/a", depth: 1, via: "k" }] } as never })
    const result = { ...base, counts: { ...base.counts, screens: 5 } }
    expect(impactGroups(result)[0]).toMatchObject({ id: "screens", count: 5, hidden: 4 })
    expect(impactGroups(impactFixture())).toEqual([])
  })
})

describe("labels, jumps and subjects", () => {
  it("shows the part of a key a reader calls it by", () => {
    expect(impactLabel("screen:web/orders.list")).toBe("orders.list")
    expect(impactLabel("endpoint:GET /api/orders")).toBe("GET /api/orders")
    expect(impactLabel("table:orders")).toBe("orders")
    expect(impactLabel("screen:web/orders.list", (k) => (k === "screen:web/orders.list" ? "Заказы" : undefined))).toBe("Заказы")
  })

  it("jumps inside the view for a key it can pick, to the server card for a request or table that has one, nowhere otherwise", () => {
    const canSelect = (k: string) => k.startsWith("screen:")
    const serverKeyOf = (k: string) => (k === "endpoint:GET /x" ? "api:GET /x" : null)
    expect(impactJump("screen:web/a", { canSelect, serverKeyOf, canOpenServer: true })).toEqual({ kind: "select", key: "screen:web/a" })
    expect(impactJump("endpoint:GET /x", { canSelect, serverKeyOf, canOpenServer: true })).toEqual({ kind: "server", key: "api:GET /x" })
    expect(impactJump("endpoint:GET /x", { canSelect, serverKeyOf, canOpenServer: false })).toBeNull()
    expect(impactJump("token:color.accent", { canSelect, serverKeyOf, canOpenServer: true })).toBeNull()
  })

  it("asks about a key only when it looks like one", () => {
    expect(impactSubject("screen:web/a")).toBe("screen:web/a")
    expect(impactSubject("endpoint:GET /x")).toBe("endpoint:GET /x")
    expect(impactSubject("")).toBeNull()
    expect(impactSubject(null)).toBeNull()
    expect(impactSubject("just text")).toBeNull()
  })
})
