import { describe, expect, it } from "vitest"
import type { DesignOverviewScreen } from "../../../../../shared/design-findings"
import { emptyDesignScan, type DesignScan } from "../../../../../shared/design-scan"
import type { ScreensView } from "../../../../../shared/design-screens-view"
import {
  arrowText, buildScreensMap, displayedModel, driftOfScreen, screenOfDriftSubject, initialOpen, journeyFocus, journeyPath, routeSection, SCREENS_LARGE, sectionsToShow, worstDrift,
  type ScreenNodeData,
} from "./screens-model"

const dots = (missing: string[] = []): DesignOverviewScreen["states"] =>
  (["ready", "loading", "empty", "error", "edge"] as const).map((id) => ({ id, status: missing.includes(id) ? "missing" : "described" }))
const key = (app: string, slug: string) => `screen:${app}/${slug}`
function row(app: string, slug: string, route: string, over: Partial<DesignOverviewScreen> = {}): DesignOverviewScreen {
  return { key: key(app, slug), name: slug, route, app, states: dots(), actions: { total: 2, bound: 2 }, built: false, blocking: 0, warnings: 0, ...over }
}
const words = { countLabel: (n: number) => `${n} screens`, otherTitle: "other" }

/** `n` screens in `sections` route sections; screen i links to the next one in its section (action 2 of 3) and to the first screen of the next section. */
function bigMap(n: number, sections: number) {
  const overview: DesignOverviewScreen[] = []
  const view: ScreensView = { screens: [], journeys: [], components: [] }
  for (let i = 0; i < n; i++) {
    const section = i % sections
    const slug = `s${section}.p${Math.floor(i / sections)}`
    overview.push(row("web", slug, `/sec${section}/p${Math.floor(i / sections)}`))
  }
  const per = Math.ceil(n / sections)
  for (let i = 0; i < n; i++) {
    const section = i % sections
    const page = Math.floor(i / sections)
    const next = overview[(i + sections) % n]!.key
    const other = overview[((section + 1) % sections + page * sections) % n]!.key
    view.screens.push({
      key: overview[i]!.key, regions: [{ id: "main", uses: ["component:data-table"] }],
      transitions: [{ n: 2, id: "next", label: "Next", to: next }, { n: 3, id: "jump", label: "Jump", to: other }],
    })
  }
  void per
  return { overview, view }
}

describe("real pictures on the map", () => {
  it("a screen with a picture of the layout pipeline carries it in the canvas's thumbnail field, the others keep none", () => {
    const overview = [row("web", "a", "/a"), row("web", "b", "/b")]
    const view: ScreensView = { screens: [], journeys: [], components: [] }
    const map = buildScreensMap({ overview, view, ...words, thumbnails: new Map([[key("web", "a"), "gora-asset://abc12345"]]) })
    const nodes = Object.fromEntries(map.full.nodes.map((n) => [n.id, n.thumbnail]))
    expect(nodes[key("web", "a")]).toBe("gora-asset://abc12345")
    expect(nodes[key("web", "b")]).toBeUndefined()
  })

  it("the pipeline's picture wins over a thumbnail the compact view carries", () => {
    const overview = [row("web", "a", "/a")]
    const view: ScreensView = { screens: [{ key: key("web", "a"), regions: [], transitions: [], thumbnail: "old://x" }], journeys: [], components: [] }
    expect(buildScreensMap({ overview, view, ...words, thumbnails: new Map([[key("web", "a"), "gora-asset://new"]]) }).full.nodes[0]!.thumbnail).toBe("gora-asset://new")
    expect(buildScreensMap({ overview, view, ...words }).full.nodes[0]!.thumbnail).toBe("old://x")
  })
})

describe("routeSection", () => {
  it("is the first path segment, and / for the root", () => {
    expect(routeSection("/orders")).toBe("/orders")
    expect(routeSection("/orders/new")).toBe("/orders")
    expect(routeSection("/orders/:id/edit?x=1")).toBe("/orders")
    expect(routeSection("/")).toBe("/")
    expect(routeSection("/[locale]/home")).toBe("/[locale]")
  })
})

describe("a small map", () => {
  const overview = [
    row("web", "orders.list", "/orders"), row("web", "orders.new", "/orders/new"), row("web", "orders.detail", "/orders/:id", { blocking: 2 }),
    row("web", "login", "/login"), row("web", "home", "/"),
  ]
  const view: ScreensView = {
    screens: [
      { key: key("web", "orders.list"), regions: [{ id: "main", uses: ["component:data-table"] }], transitions: [{ n: 2, id: "create", label: "Create", to: key("web", "orders.new") }, { n: 3, id: "open", label: "Open", to: key("web", "orders.detail") }] },
      { key: key("web", "orders.new"), regions: [], transitions: [{ n: 1, id: "save", label: "Save", to: key("web", "orders.list") }, { n: 4, id: "gone", label: "Gone", to: key("web", "nowhere") }, { n: 5, id: "again", label: "Again", to: key("web", "orders.new") }] },
      { key: key("web", "home"), regions: [], transitions: [{ n: 1, id: "login", label: "Log in", to: key("web", "login") }] },
    ],
    journeys: [{ key: "journey:create", name: "create", steps: [key("web", "home"), `${key("web", "orders.list")}@create`, key("web", "orders.new")], successEnd: key("web", "orders.new") }],
    components: [],
  }

  it("is not large: cards, sections of several screens framed, single screens free, every section open", () => {
    const map = buildScreensMap({ overview, view, ...words })
    expect(map.large).toBe(false)
    expect(map.density).toBe("card")
    expect(map.sections.map((s) => [s.title, s.keys.length])).toEqual([["/orders", 3]])
    expect(map.full.groups!.map((g) => g.id)).toEqual(["section:web/orders"])
    expect(map.full.nodes.filter((n) => n.group).length).toBe(3)
    expect(map.full.nodes.filter((n) => !n.group).map((n) => n.title).sort()).toEqual(["home", "login"])
    expect(map.full.nodes.every((n) => n.kind === "screen")).toBe(true)
    expect([...initialOpen(map)]).toEqual(["section:web/orders"])
  })

  it("makes one arrow per transition to a screen that exists and not to itself, labelled number then verb", () => {
    const map = buildScreensMap({ overview, view, ...words })
    expect(map.edges).toBe(4)
    expect(map.full.edges.map((e) => [e.from.split("/")[1], e.to.split("/")[1], e.label])).toEqual([
      ["orders.list", "orders.new", "2 Create"], ["orders.list", "orders.detail", "3 Open"], ["orders.new", "orders.list", "1 Save"], ["home", "login", "1 Log in"],
    ])
    expect(new Set(map.full.edges.map((e) => e.id)).size).toBe(4)
  })

  it("carries the card's data: dots, bound count, blocking and attention status", () => {
    const map = buildScreensMap({ overview, view, ...words })
    const detail = map.full.nodes.find((n) => n.title === "orders.detail")!
    expect(detail.status).toBe("attention")
    const data = detail.data as ScreenNodeData
    expect(data).toMatchObject({ route: "/orders/:id", bound: 2, total: 2, blocking: 2, density: "card", drift: null })
    expect(data.states).toHaveLength(5)
    expect((map.full.nodes.find((n) => n.title === "orders.list")!.data as ScreenNodeData).regions).toEqual([{ id: "main", uses: ["component:data-table"] }])
  })

  it("highlights the picked journey's path in the accent tone, and nothing else", () => {
    const map = buildScreensMap({ overview, view, journey: "journey:create", ...words })
    expect(map.path.screens).toEqual([key("web", "home"), key("web", "orders.list"), key("web", "orders.new")])
    const accent = map.full.edges.filter((e) => e.tone === "accent").map((e) => e.label)
    // home -> orders.list has no transition, so only list -> new is on the path
    expect(accent).toEqual(["2 Create"])
    expect(map.full.edges.filter((e) => e.tone !== "accent")).toHaveLength(3)
  })

  it("lights the journey's screens, standing in for a screen in a folded section by its section", () => {
    const map = buildScreensMap({ overview, view, journey: "journey:create", ...words })
    expect(journeyFocus(map, initialOpen(map))).toEqual([key("web", "home"), key("web", "orders.list"), key("web", "orders.new")])
    expect(journeyFocus(map, new Set())).toEqual([key("web", "home"), "section:web/orders"])
    expect(journeyFocus(buildScreensMap({ overview, view, ...words }), new Set())).toBeNull()
  })

  it("folds a section into one card and lifts its arrows to it", () => {
    const map = buildScreensMap({ overview, view, ...words })
    const folded = displayedModel(map, new Set())
    expect(folded.nodes.map((n) => n.title).sort()).toEqual(["home", "login"])
    expect(folded.groups).toHaveLength(1)
    expect(folded.groups![0]).toMatchObject({ collapsed: true, countLabel: "3 screens" })
    // the arrows inside the section vanish; the one between home and login stays
    expect(folded.edges).toHaveLength(1)
    const opened = displayedModel(map, initialOpen(map))
    expect(opened.nodes).toHaveLength(5)
    expect(opened.edges).toHaveLength(4)
  })

  it("draws parallel transitions between two screens as one arrow naming both", () => {
    const two = buildScreensMap({
      overview: [row("web", "a", "/a"), row("web", "b", "/b")],
      view: { screens: [{ key: key("web", "a"), regions: [], transitions: [{ n: 1, id: "x", label: "Open", to: key("web", "b") }, { n: 2, id: "y", label: "Edit", to: key("web", "b") }] }], journeys: [], components: [] },
      ...words,
    })
    const shown = displayedModel(two, new Set())
    expect(shown.edges).toHaveLength(1)
    expect(shown.edges[0]!.count).toBe(2)
    expect(arrowText({ relations: shown.edges[0]!.relations ?? [], count: 2, label: shown.edges[0]!.label }, (n) => `+${n}`)).toBe("1 Open, 2 Edit")
  })
})

describe("journeyPath", () => {
  const known = new Set(["screen:web/a", "screen:web/b", "screen:web/c"])
  it("walks the steps as screens, once for a repeat, skipping what does not exist", () => {
    const path = journeyPath({ steps: ["screen:web/a", "screen:web/a@go", "screen:web/zzz", "screen:web/b", "screen:web/c"] }, known)
    expect(path.screens).toEqual(["screen:web/a", "screen:web/b", "screen:web/c"])
    expect([...path.pairs]).toEqual(["screen:web/a>screen:web/b", "screen:web/b>screen:web/c"])
    expect(journeyPath(undefined, known)).toEqual({ screens: [], pairs: new Set() })
  })
})

describe("drift from the scan", () => {
  const scan: DesignScan = {
    ...emptyDesignScan(10),
    drift: [
      { id: "1", status: "raw-value", subject: key("web", "a"), message: "m" },
      { id: "2", status: "missing-in-code", subject: `${key("web", "a")}@go`, message: "m" },
      { id: "3", status: "extra-in-code", subject: "route:/stray", message: "m" },
    ],
  }
  it("picks the items of a screen and its actions, and the most serious status", () => {
    const items = driftOfScreen(scan, key("web", "a"))
    expect(items).toHaveLength(2)
    expect(worstDrift(items)).toEqual({ status: "missing-in-code", total: 2 })
    expect(worstDrift([])).toBeNull()
  })

  it("also takes the items about a request (`:`) and a state (`#`) of the screen, but not those of a screen whose key starts the same", () => {
    const a = key("web", "a")
    const items = driftOfScreen({ ...emptyDesignScan(10), drift: [
      { id: "1", status: "unplanned-call", subject: `${a}:endpoint:DELETE /api/x/{}`, message: "m" },
      { id: "2", status: "state-not-found", subject: `${a}#empty`, message: "m" },
      { id: "3", status: "unplanned-call", subject: `${a}.list:endpoint:GET /api/y`, message: "m" },
    ] }, a)
    expect(items.map((d) => d.id)).toEqual(["1", "2"])
    expect(screenOfDriftSubject(`${a}:endpoint:DELETE /api/x/{}`)).toBe(a)
    expect(screenOfDriftSubject(`${a}#empty`)).toBe(a)
    expect(screenOfDriftSubject("route:/stray")).toBe("route:/stray")
  })

  it("puts the chip on the card and counts what belongs to no screen", () => {
    const map = buildScreensMap({ overview: [row("web", "a", "/a"), row("web", "b", "/b")], view: { screens: [], journeys: [], components: [] }, scan, ...words })
    expect((map.full.nodes[0]!.data as ScreenNodeData).drift).toEqual({ status: "missing-in-code", total: 2 })
    expect((map.full.nodes[1]!.data as ScreenNodeData).drift).toBeNull()
    expect(map.driftScreens).toBe(1)
    expect(map.driftOther).toBe(1)
  })

  it("works with the empty scan and with none", () => {
    for (const s of [emptyDesignScan(), null, undefined]) {
      const map = buildScreensMap({ overview: [row("web", "a", "/a")], view: { screens: [], journeys: [], components: [] }, scan: s, ...words })
      expect(map.driftScreens).toBe(0)
      expect(map.driftOther).toBe(0)
    }
  })
})

describe("a map of 400 screens (the limit of the contract)", () => {
  const { overview, view } = bigMap(400, 25)

  it("is large: rows, every section folded at the start, every screen inside some section", () => {
    const started = performance.now()
    const map = buildScreensMap({ overview, view, ...words })
    expect(performance.now() - started).toBeLessThan(500)
    expect(map.large).toBe(true)
    expect(map.full.large).toBe(true)
    expect(map.density).toBe("row")
    expect(map.sections).toHaveLength(25)
    expect(map.sections.every((s) => s.keys.length === 16)).toBe(true)
    expect(map.full.nodes).toHaveLength(400)
    expect(map.full.nodes.every((n) => n.kind === "screen-row" && !!n.group)).toBe(true)
    expect(initialOpen(map).size).toBe(0)
    expect(map.edges).toBe(800)
  })

  it("folds to the 25 sections and a bounded number of lifted arrows, and costs little to fold", () => {
    const map = buildScreensMap({ overview, view, ...words })
    const started = performance.now()
    const folded = displayedModel(map, initialOpen(map))
    expect(performance.now() - started).toBeLessThan(500)
    expect(folded.nodes).toHaveLength(0)
    expect(folded.groups).toHaveLength(25)
    expect(folded.groups!.every((g) => g.collapsed)).toBe(true)
    // arrows run between sections only, merged: at most one per ordered pair, far fewer than the 800 transitions
    expect(folded.edges.length).toBeLessThanOrEqual(25 * 24)
    expect(folded.edges.length).toBeLessThan(map.edges)
    expect(folded.large).toBe(true)
  })

  it("opens one section into its 16 rows, the others stay folded, and the arrows of the open one are lifted", () => {
    const map = buildScreensMap({ overview, view, ...words })
    const open = new Set([map.sections[3]!.id])
    const shown = displayedModel(map, open)
    expect(shown.nodes).toHaveLength(16)
    expect(shown.groups!.filter((g) => !g.collapsed)).toHaveLength(1)
    expect(shown.groups!.filter((g) => g.collapsed)).toHaveLength(24)
    expect(shown.nodes.every((n) => n.group === map.sections[3]!.id)).toBe(true)
    const ids = new Set([...shown.nodes.map((n) => n.id), ...shown.groups!.map((g) => g.id)])
    for (const e of shown.edges) {
      expect(ids.has(e.from)).toBe(true)
      expect(ids.has(e.to)).toBe(true)
      expect(e.from).not.toBe(e.to)
    }
  })

  it("opens the sections of the picked screen and the journey so they are on the drawing", () => {
    const withJourney: ScreensView = { ...view, journeys: [{ key: "journey:j", name: "j", steps: [overview[0]!.key, overview[1]!.key, overview[26]!.key], successEnd: overview[26]!.key }] }
    const map = buildScreensMap({ overview, view: withJourney, journey: "journey:j", ...words })
    const ids = sectionsToShow(map, [...map.path.screens, overview[7]!.key, null])
    expect(ids.length).toBeGreaterThanOrEqual(2)
    const shown = displayedModel(map, new Set(ids))
    expect(shown.nodes.map((n) => n.id)).toEqual(expect.arrayContaining([overview[0]!.key, overview[1]!.key, overview[7]!.key]))
    // the journey lights its sections while they are folded
    expect(journeyFocus(map, new Set())!.every((id) => id.startsWith("section:"))).toBe(true)
  })

  it("puts single screens of an app into one frame so they can fold too", () => {
    const lone = [...overview, row("web", "solo", "/solo")]
    const map = buildScreensMap({ overview: lone, view, ...words })
    const other = map.sections.find((s) => s.id === "section:web~other")!
    expect(other.keys).toEqual([key("web", "solo")])
    expect(other.title).toBe("other")
    expect(map.full.nodes.find((n) => n.id === key("web", "solo"))!.group).toBe("section:web~other")
  })

  it("switches to rows exactly past the threshold", () => {
    const at = bigMap(SCREENS_LARGE, 4)
    expect(buildScreensMap({ overview: at.overview, view: at.view, ...words }).large).toBe(false)
    const over = bigMap(SCREENS_LARGE + 1, 4)
    expect(buildScreensMap({ overview: over.overview, view: over.view, ...words }).large).toBe(true)
  })
})

describe("arrowText", () => {
  it("shows a single label, joins two, and counts the rest", () => {
    const more = (n: number) => `+${n}`
    expect(arrowText({ relations: ["1 A"], count: 1, label: "1 A" }, more)).toBe("1 A")
    expect(arrowText({ relations: ["1 A", "2 B"], count: 2 }, more)).toBe("1 A, 2 B")
    expect(arrowText({ relations: ["1 A", "2 B", "3 C", "4 D"], count: 4 }, more)).toBe("1 A, 2 B +2")
    expect(arrowText({ relations: [], count: 0 }, more)).toBe("")
  })
})

describe("the order of the sections (what a busy grid keeps)", () => {
  const rows = [
    row("web", "a.orders", "/orders"), row("web", "a.orders2", "/orders/new"), row("web", "b.home", "/"), row("web", "b.home2", "/dashboard"),
    row("web", "c.sec10", "/sec10"), row("web", "c.sec10b", "/sec10/x"), row("web", "c.sec2", "/sec2"), row("web", "c.sec2b", "/sec2/x"),
    row("web", "z.solo", "/solo"),
  ]
  it("is the app's root first, then the sections by route as a person counts (sec2 before sec10), regardless of the order the files came in", () => {
    const map = buildScreensMap({ overview: rows, view: { screens: [], journeys: [], components: [] }, ...words })
    expect(map.sections.map((s) => s.id)).toEqual(["section:web/orders", "section:web/sec2", "section:web/sec10"])
    const big = buildScreensMap({ overview: [...bigMap(SCREENS_LARGE, 12).overview, row("web", "solo", "/solo")], view: { screens: [], journeys: [], components: [] }, ...words })
    expect(big.large).toBe(true)
    const ids = big.sections.map((s) => s.id)
    expect(ids[ids.length - 1]).toBe("section:web~other")
    expect(ids.slice(0, 3)).toEqual(["section:web/sec0", "section:web/sec1", "section:web/sec2"])
    expect(ids.indexOf("section:web/sec2")).toBeLessThan(ids.indexOf("section:web/sec10"))
  })
  it("puts the root section first when it frames several screens, and keeps each app's sections together in the order the apps come", () => {
    const two = [row("web", "r1", "/"), row("web", "r2", "/"), row("web", "x1", "/x"), row("web", "x2", "/x"), row("admin", "a1", "/a"), row("admin", "a2", "/a")]
    const map = buildScreensMap({ overview: two, view: { screens: [], journeys: [], components: [] }, ...words })
    expect(map.sections.map((s) => s.id)).toEqual(["section:web/", "section:web/x", "section:admin/a"])
  })
})
