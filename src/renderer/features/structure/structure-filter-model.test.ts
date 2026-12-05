// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest"
import {
  applyFilters,
  countByOwnerStatus,
  countByStatus,
  defaultFilterState,
  filtersActive,
  groupByResource,
  pathPrefix,
  isDefaultFilter,
  loadFilterState,
  homeMode,
  loadViewMode,
  saveFilterState,
  saveViewMode,
} from "./structure-filter-model"
import { item, link, sampleItems, unitItems } from "./structure-fixtures"

const only = (...statuses: ("ok" | "planned" | "attention")[]) => ({ ...defaultFilterState(), ownerStatuses: statuses })
const keys = (items: { key: string }[]) => items.map((i) => i.key)

describe("structure filter model", () => {
  it("the default state has everything on, no search, grouping on", () => {
    const s = defaultFilterState()
    expect(s.ownerStatuses).toEqual(["ok", "planned", "attention"])
    expect(Object.values(s.kinds).every(Boolean)).toBe(true)
    expect(s).toMatchObject({ search: "", groupByResource: true })
    expect(isDefaultFilter(s)).toBe(true)
  })

  it("shows everything by default, links included while their ends are visible", () => {
    const out = applyFilters(sampleItems(), defaultFilterState())
    // the link to the unknown table:ghost is dropped: one of its ends is not an item
    expect(out.filter((i) => i.kind === "link")).toHaveLength(2)
    expect(out.filter((i) => i.kind !== "link")).toHaveLength(5)
  })

  it("filters by the three owner statuses; links need both ends visible and their own status enabled", () => {
    // planned = draft + in work, attention = diverged + found in code
    expect(keys(applyFilters(sampleItems(), only("planned"))).filter((k) => !k.startsWith("link:"))).toEqual(["endpoint:GET /orders", "table:orders"])
    expect(keys(applyFilters(sampleItems(), only("ok")))).toEqual(["endpoint:POST /orders"])
    expect(keys(applyFilters(sampleItems(), only("attention")))).toEqual(["table:users", "service:payments"])
    // both ends must be visible for the link to show
    const out = applyFilters(sampleItems(), only("ok", "attention"))
    expect(out.some((i) => i.kind === "link" && i.details.to === "table:orders")).toBe(false)
    expect(applyFilters(sampleItems(), only())).toEqual([])
  })

  it("tells when status or kind filters narrow the view (the search does not count)", () => {
    expect(filtersActive(defaultFilterState())).toBe(false)
    expect(filtersActive({ ...defaultFilterState(), search: "x" })).toBe(false)
    expect(filtersActive(only("ok"))).toBe(true)
    expect(filtersActive({ ...defaultFilterState(), kinds: { ...defaultFilterState().kinds, table: false } })).toBe(true)
  })

  it("filters by kind", () => {
    const s = { ...defaultFilterState(), kinds: { ...defaultFilterState().kinds, table: false } }
    const out = applyFilters(sampleItems(), s)
    expect(out.some((i) => i.kind === "table")).toBe(false)
    expect(out.some((i) => i.kind === "link")).toBe(false)
    expect(out.some((i) => i.kind === "endpoint")).toBe(true)
  })

  it("searches name, path, summary, method and resource, case-insensitively", () => {
    const search = (q: string) => keys(applyFilters(sampleItems(), { ...defaultFilterState(), search: q })).filter((k) => !k.startsWith("link:"))
    expect(search("LIST ORD")).toEqual(["endpoint:GET /orders"])
    expect(search("post")).toEqual(["endpoint:POST /orders"])
    expect(search("users")).toEqual(["table:users"])
    expect(search("/orders")).toEqual(["endpoint:GET /orders", "endpoint:POST /orders"])
    expect(search("nothing-like-this")).toEqual([])
  })

  it("groups by resource with the null group last, labelled «Прочее»", () => {
    const groups = groupByResource(sampleItems().filter((i) => i.kind !== "link"))
    expect(groups.map((g) => g.key)).toEqual(["users", "orders", null])   // users has the worse status: problems first
    expect(groups[2]!.label).toBe("Прочее")
    expect(groups[1]!.items).toHaveLength(3)
    expect(groupByResource([item("service:a"), item("table:users", { resource: "users" })]).map((g) => g.key)).toEqual(["users", null])
  })

  it("counts statuses over non-link items", () => {
    expect(countByStatus(sampleItems())).toEqual({ draft: 1, live: 1, in_work: 1, diverged: 1, found: 1 })
    expect(countByStatus([link("a", "b", "live")]).live).toBe(0)
  })

  it("counts the owner statuses over non-link items", () => {
    expect(countByOwnerStatus(sampleItems())).toEqual({ ok: 1, planned: 2, attention: 2 })
  })
})

describe("persistence", () => {
  beforeEach(() => window.localStorage.clear())

  it("round-trips the filters and the view mode per project", () => {
    const s = { ...defaultFilterState(), search: "ord", groupByResource: false, ownerStatuses: ["planned" as const] }
    saveFilterState("p1", s)
    expect(loadFilterState("p1")).toEqual(s)
    expect(loadFilterState("p2")).toEqual(defaultFilterState())
    saveViewMode("p1", "map")
    expect(loadViewMode("p1")).toBe("map")
    expect(loadViewMode("p2")).toBeNull()
  })

  it("every tab is remembered; «branches» (a place, not a tab) and unknown values are not", () => {
    expect(loadViewMode("fresh")).toBeNull()
    for (const mode of ["map", "data", "processes", "list"] as const) {
      saveViewMode("m", mode)
      expect(loadViewMode("m")).toBe(mode)
    }
    saveViewMode("m", "branches")
    expect(loadViewMode("m")).toBe("list")
    window.localStorage.setItem("gora:structure:view2:m", "graph")
    expect(loadViewMode("m")).toBeNull()
  })

  it("migrates the old pick: the map and the data view survive, a stale list or processes pick does not", () => {
    for (const mode of ["map", "data"]) {
      window.localStorage.setItem("gora:structure:view:old", mode)
      expect(loadViewMode("old")).toBe(mode)
    }
    for (const stale of ["list", "processes", "branches", "graph"]) {
      window.localStorage.setItem("gora:structure:view:old", stale)
      expect(loadViewMode("old")).toBeNull()
    }
    // a pick made with the tabs wins over the old one
    window.localStorage.setItem("gora:structure:view:old", "map")
    saveViewMode("old", "list")
    expect(loadViewMode("old")).toBe("list")
  })

  it("a project opens on the map; one with tables and no actions opens on its data", () => {
    expect(homeMode([])).toBe("map")
    expect(homeMode([{ kind: "endpoint" }, { kind: "table" }])).toBe("map")
    expect(homeMode([{ kind: "table" }, { kind: "service" }])).toBe("data")
  })

  it("migrates the five saved stage-1 statuses to the three owner statuses", () => {
    const five = (on: string[]) => Object.fromEntries(["draft", "live", "in_work", "diverged", "found"].map((k) => [k, on.includes(k)]))
    window.localStorage.setItem("gora:structure:filters:p1", JSON.stringify({ statuses: five(["draft"]), kinds: {}, search: "", groupByResource: true }))
    expect(loadFilterState("p1").ownerStatuses).toEqual(["planned"])
    window.localStorage.setItem("gora:structure:filters:p1", JSON.stringify({ statuses: five(["live", "found"]), kinds: {} }))
    expect(loadFilterState("p1").ownerStatuses).toEqual(["ok", "attention"])
  })

  it("falls back to defaults on corrupt storage and when storage throws", () => {
    window.localStorage.setItem("gora:structure:filters:p1", "{not json")
    expect(loadFilterState("p1")).toEqual(defaultFilterState())
    window.localStorage.setItem("gora:structure:filters:p1", JSON.stringify({ ownerStatuses: ["ok", "bogus"], kinds: 5 }))
    const s = loadFilterState("p1")
    expect(s.ownerStatuses).toEqual(["ok"])
    expect(s.kinds.table).toBe(true)
    const original = Object.getOwnPropertyDescriptor(window, "localStorage")!
    Object.defineProperty(window, "localStorage", { get() { throw new Error("blocked") }, configurable: true })
    try {
      expect(loadFilterState("p1")).toEqual(defaultFilterState())
      expect(loadViewMode("p1")).toBeNull()
      expect(() => saveFilterState("p1", defaultFilterState())).not.toThrow()
      expect(() => saveViewMode("p1", "map")).not.toThrow()
    } finally {
      Object.defineProperty(window, "localStorage", original)
    }
  })

  it("pins problem statuses first, in groups and inside a group", () => {
    const groups = groupByResource([
      item("endpoint:GET /a/1", { resource: "a", status: "live", path: "/api/a/1", method: "GET" }),
      item("endpoint:GET /b/1", { resource: "b", status: "live", path: "/api/b/1", method: "GET" }),
      item("endpoint:GET /b/2", { resource: "b", status: "diverged", path: "/api/b/2", method: "GET" }),
      item("endpoint:GET /c/1", { resource: "c", status: "draft", path: "/api/c/1", method: "GET" }),
      item("endpoint:GET /d/1", { resource: "d", status: "in_work", path: "/api/d/1", method: "GET" }),
      item("service:x"),
    ])
    expect(groups.map((g) => g.key)).toEqual(["b", "d", "c", "a", null])
    expect(groups[0]!.items.map((i) => i.status)).toEqual(["diverged", "live"])
  })

  it("labels endpoint groups with their path prefix, not ending on a parameter", () => {
    const e = (path: string) => item(`endpoint:GET ${path}`, { path, method: "GET", resource: "orders" })
    expect(pathPrefix([e("/api/v1/orders"), e("/api/v1/orders/{id}"), e("/api/v1/orders/{id}/pay")])).toBe("/api/v1/orders")
    expect(pathPrefix([e("/api/v1/orders/{id}")])).toBe("/api/v1/orders")
    expect(pathPrefix([e("/a"), e("/b")])).toBeNull()
    expect(pathPrefix([item("table:orders")])).toBeNull()
    expect(groupByResource([e("/api/v1/orders"), item("table:orders", { resource: "orders" })])[0]!.label).toBe("/api/v1/orders")
    expect(groupByResource([item("table:users", { resource: "users" })])[0]!.label).toBe("users")
  })

  it("the service filter keeps the picked units, the outside services they use, and links with both ends visible", () => {
    const billing = applyFilters(unitItems(), { ...defaultFilterState(), units: ["billing"] })
    expect(keys(billing)).toEqual([
      "endpoint:billing:GET /health",
      "endpoint:billing:POST /charge",
      "table:billing:invoices",
      // not of any unit, but billing calls it
      "service:stripe",
      "link:endpoint:billing:POST /charge>calls>service:stripe",
    ])
    const api = applyFilters(unitItems(), { ...defaultFilterState(), units: ["api"] })
    expect(keys(api)).toContain("endpoint:api:GET /health")
    expect(keys(api)).not.toContain("endpoint:billing:GET /health")
    expect(keys(api)).not.toContain("service:stripe")
    // the call into billing loses its far end
    expect(keys(api)).not.toContain("link:endpoint:api:POST /orders>calls>endpoint:billing:POST /charge")
    const both = applyFilters(unitItems(), { ...defaultFilterState(), units: ["api", "billing"] })
    expect(keys(both)).toContain("link:endpoint:api:POST /orders>calls>endpoint:billing:POST /charge")
    expect(keys(both)).not.toContain("table:worker:jobs")
  })

  it("no picked service means no service filter: items without a unit are untouched", () => {
    expect(applyFilters(sampleItems(), defaultFilterState())).toHaveLength(7)
    expect(applyFilters(unitItems(), defaultFilterState())).toHaveLength(unitItems().length)
    expect(defaultFilterState().units).toEqual([])
  })

  it("a picked service counts as an active filter and is remembered; old saved states load without it", () => {
    const state = { ...defaultFilterState(), units: ["billing"] }
    expect(filtersActive(state)).toBe(true)
    expect(isDefaultFilter(state)).toBe(false)
    saveFilterState("pu", state)
    expect(loadFilterState("pu").units).toEqual(["billing"])
    window.localStorage.setItem("gora:structure:filters:old", JSON.stringify({ ownerStatuses: ["ok"], kinds: {}, search: "", groupByResource: true }))
    expect(loadFilterState("old").units).toEqual([])
    window.localStorage.setItem("gora:structure:filters:bad", JSON.stringify({ units: [1, "api", null] }))
    expect(loadFilterState("bad").units).toEqual(["api"])
  })
})
