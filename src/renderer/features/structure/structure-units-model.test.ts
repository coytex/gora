import { describe, expect, it } from "vitest"
import { sampleItems, sampleUnits, unitItems } from "./structure-fixtures"
import { activeUnits, crossUnitLinks, groupByUnit, selectedUnits, unitLinkLines, unitOfPath } from "./structure-units-model"

describe("units model", () => {
  it("has a service level only for two or more units", () => {
    expect(activeUnits(undefined)).toEqual([])
    expect(activeUnits([])).toEqual([])
    expect(activeUnits(sampleUnits().slice(0, 1))).toEqual([])
    expect(activeUnits(sampleUnits()).map((u) => u.key)).toEqual(["api", "billing", "worker", "reports"])
  })

  it("drops picked services that no longer exist", () => {
    expect(selectedUnits(sampleUnits(), ["gone", "billing"])).toEqual(["billing"])
    expect(selectedUnits([], ["billing"])).toEqual([])
  })

  it("splits the rows by unit, in unit order, the unit-less last; both /health stay with their own service", () => {
    const sections = groupByUnit(unitItems(), sampleUnits())
    expect(sections.map((s) => s.unit?.key ?? null)).toEqual(["api", "billing", "worker", null])
    expect(sections[0]!.items.map((i) => i.key)).toContain("endpoint:api:GET /health")
    expect(sections[1]!.items.map((i) => i.key)).toContain("endpoint:billing:GET /health")
    expect(sections[3]!.items.map((i) => i.key)).toEqual(["service:stripe"])
    expect(sections.flatMap((s) => s.items).some((i) => i.kind === "link")).toBe(false)
  })

  it("takes links between services from the server summary and adds link items it does not count", () => {
    const links = crossUnitLinks(sampleUnits(), unitItems())
    // the api -> billing call is in the summary (3): the link item between the two is not counted again
    expect(links).toEqual([
      { from: "api", to: "billing", relation: "calls", count: 3, likely: false },
      { from: "api", to: "worker", relation: "publishes", count: 1, likely: false },
      { from: "api", to: "billing", relation: "reads", count: 1, likely: true },
    ])
    const bare = sampleUnits().map((u) => ({ ...u, links: [] }))
    expect(crossUnitLinks(bare, unitItems())).toEqual([{ from: "api", to: "billing", relation: "calls", count: 1, likely: false }])
    expect(crossUnitLinks(bare, sampleItems())).toEqual([])
  })

  it("words the lines of a card: one per target and kind of link", () => {
    const units = sampleUnits()
    const lines = unitLinkLines(units[0]!, units, crossUnitLinks(units, unitItems()))
    expect(lines).toEqual([
      { to: "billing", toName: "billing", kind: "calls", count: 3, likely: false },
      { to: "worker", toName: "worker", kind: "queue", count: 1, likely: false },
      { to: "billing", toName: "billing", kind: "data", count: 1, likely: true },
    ])
    expect(unitLinkLines(units[1]!, units, crossUnitLinks(units, unitItems()))).toEqual([])
  })

  it("finds the unit of a code file by its folder; the root unit holds the rest", () => {
    const units = sampleUnits()
    expect(unitOfPath("services/billing/src/charge.ts", units)).toBe("billing")
    expect(unitOfPath("services/billing-old/x.ts", units)).toBeNull()
    expect(unitOfPath("scripts/x.ts", [...units, { ...units[0]!, key: "root", dir: "" }])).toBe("root")
    expect(unitOfPath("services/api/x.ts", [...units, { ...units[0]!, key: "root", dir: "" }])).toBe("api")
  })
})
