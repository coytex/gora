import { describe, expect, it } from "vitest"
import type { DesignBrand, DesignComponent, DesignJourney, DesignModel, DesignScreen, DesignToken } from "./design"
import { DESIGN_CHECKS } from "./design"
import {
  blockingCount, buildDesignOverview, contrastRatio, designContextLine, errorNoteGaps, hexToRgb, MODEL_CHECK_IDS, oklchToRgb, runModelChecks,
  checkAccent, checkActionBinding, checkActionOutcomes, checkComponentStates, checkContrast, checkJourneys, checkLinks, checkReachable,
  checkScreenStates, checkStateQuality, checkTokenLayers, flattenFindings,
} from "./design-checks"

const tok = (key: string, extra: Partial<DesignToken>): DesignToken => ({ type: "color", ...extra, key } as DesignToken)
const color = (key: string, role: string, light: string, dark: string, extra: Partial<DesignToken> = {}) => tok(key, { role: role as never, themes: { light, dark }, layer: "identity", ...extra })
const brandOf = (tokens: DesignToken[], extra: Partial<DesignBrand> = {}): DesignBrand =>
  ({ key: "brand", essence: "", tone: "", prohibitions: [], tokens, typeScale: [], radii: [], rules: [], ...extra }) as DesignBrand
const goodTokens = () => [
  color("token:color.bg", "background", "#ffffff", "#111111"),
  color("token:color.fg", "text", "#111111", "#f5f5f5"),
  color("token:color.accent", "accent", "#0034ff", "#6b8cff"),
]
const fiveStates = () => ["ready", "loading", "empty", "error", "edge"].map((id) => ({ id }))
const screen = (slug: string, extra: Partial<DesignScreen> = {}): DesignScreen =>
  ({ key: `screen:web/${slug}`, route: `/${slug}`, purpose: "p", regions: [], states: fiveStates(), data: [], actions: [], ...extra }) as DesignScreen
const model = (extra: Partial<DesignModel> = {}): DesignModel => ({ components: [], screens: [], journeys: [], ...extra })
const rule = (m: DesignModel, id: string) => runModelChecks(m).find((r) => r.id === id)

describe("colour maths", () => {
  it("computes WCAG contrast", () => {
    expect(contrastRatio(hexToRgb("#000000")!, hexToRgb("#ffffff")!)).toBeCloseTo(21, 0)
    expect(contrastRatio(hexToRgb("#777777")!, hexToRgb("#ffffff")!)).toBeLessThan(4.5)
    expect(hexToRgb("#fff")).toEqual([255, 255, 255])
    expect(hexToRgb("nope")).toBeNull()
  })
  it("converts OKLch to sRGB", () => {
    expect(oklchToRgb("oklch(1 0 0)")).toEqual([255, 255, 255])
    expect(oklchToRgb("oklch(0 0 0)")).toEqual([0, 0, 0])
    expect(oklchToRgb("red")).toBeNull()
  })
})

describe("brand.contrast", () => {
  it("passes a readable brand", () => expect(checkContrast(model({ brand: brandOf(goodTokens()) }))).toEqual([]))
  it("blocks low contrast in the theme that fails, and says how to fix it", () => {
    const tokens = [color("token:color.bg", "background", "#ffffff", "#111111"), color("token:color.fg", "text", "#111111", "#222222")]
    const v = checkContrast(model({ brand: brandOf(tokens) }))
    expect(v).toHaveLength(1)
    expect(v[0]!.where).toBe("token:color.fg")
    expect(v[0]!.message).toMatch(/dark theme/)
    expect(v[0]!.fix).toMatch(/4\.5/)
    expect(blockingCount(runModelChecks(model({ brand: brandOf(tokens) })))).toBeGreaterThan(0)
  })
  it("reads a slot token through its alias", () => {
    const tokens = [
      color("token:color.bg", "background", "#ffffff", "#111111"),
      color("token:color.gray", "text-muted", "#cccccc", "#444444"),
      tok("token:color.fg", { role: "text", layer: "slot", alias: "token:color.gray" }),
    ]
    const v = checkContrast(model({ brand: brandOf(tokens) }))
    expect(v.map((x) => x.where).sort()).toEqual(["token:color.fg", "token:color.fg", "token:color.gray", "token:color.gray"].sort())
  })
  it("checks the direction palette in OKLch", () => {
    const pal = { bg: "oklch(0.98 0 0)", surface: "oklch(0.95 0 0)", fg: "oklch(0.9 0 0)", muted: "oklch(0.6 0 0)", border: "oklch(0.9 0 0)", accent: "oklch(0.6 0.2 260)" }
    const v = checkContrast(model({ brand: brandOf([], { palette: pal }) }))
    expect(v.some((x) => x.message.includes("fg on bg"))).toBe(true)
  })
  it("an override judges only what it changed", () => {
    const brand = brandOf(goodTokens(), { overrides: [{ app: "mobile", tokens: [color("token:color.fg", "text", "#f0f0f0", "#f5f5f5")] }] })
    const v = checkContrast(model({ brand }))
    expect(v.length).toBeGreaterThan(0)
    expect(v.every((x) => x.message.includes("app mobile"))).toBe(true)
  })
})

describe("brand.accent", () => {
  it("passes one accent, also when a slot aliases it", () => {
    const tokens = [...goodTokens(), tok("token:color.link", { role: "accent", layer: "slot", alias: "token:color.accent" })]
    expect(checkAccent(model({ brand: brandOf(tokens) }))).toEqual([])
  })
  it("warns on two accent colours", () => {
    const tokens = [...goodTokens(), color("token:color.accent2", "accent", "#ff0099", "#ff66bb")]
    const v = checkAccent(model({ brand: brandOf(tokens) }))
    expect(v).toHaveLength(1)
    expect(v[0]!.message).toMatch(/2 different accent/)
  })
  it("warns on too many type sizes", () => {
    const typeScale = Array.from({ length: 10 }, (_, i) => ({ id: `s${i}`, size: 10 + i * 2, lineHeight: 1.4, weight: 400 }))
    const v = checkAccent(model({ brand: brandOf(goodTokens(), { typeScale }) }))
    expect(v[0]!.message).toMatch(/10 different sizes/)
    expect(checkAccent(model({ brand: brandOf(goodTokens(), { typeScale: typeScale.slice(0, 6) }) }))).toEqual([])
  })
  it("is a warning by default and can be raised in design.json", () => {
    const tokens = [...goodTokens(), color("token:color.accent2", "accent", "#ff0099", "#ff66bb")]
    expect(rule(model({ brand: brandOf(tokens) }), "brand.accent")!.severity).toBe("warn")
    const strict = model({ brand: brandOf(tokens), manifest: { version: 1, apps: [], checks: { "brand.accent": "block" } } })
    expect(rule(strict, "brand.accent")!.severity).toBe("block")
    const off = model({ brand: brandOf(tokens), manifest: { version: 1, apps: [], checks: { "brand.accent": "off" } } })
    expect(rule(off, "brand.accent")).toBeUndefined()
  })
})

describe("brand.tokens by layer", () => {
  it("passes a layered brand", () => expect(checkTokenLayers(model({ brand: brandOf(goodTokens()) }))).toEqual([]))
  it("flags a colour on the structure layer, a layer colour without role, missing background/text roles", () => {
    const tokens = [color("token:color.x", "accent", "#000000", "#ffffff", { layer: "structure" }), tok("token:color.y", { layer: "identity", themes: { light: "#000000", dark: "#ffffff" } })]
    const v = checkTokenLayers(model({ brand: brandOf(tokens) }))
    expect(v.map((x) => x.message).join("|")).toMatch(/structure layer/)
    expect(v.map((x) => x.message).join("|")).toMatch(/without a role/)
    expect(v.filter((x) => x.message.includes("none with the role"))).toHaveLength(2)
  })
  it("flags an alias chain that holds no value, but leaves a missing target to links.dangling", () => {
    const a = tok("token:color.a", { layer: "slot", alias: "token:color.b" })
    const b = tok("token:color.b", { layer: "slot", alias: "token:color.a" })
    expect(checkTokenLayers(model({ brand: brandOf([a, b]) })).some((v) => /alias chain/.test(v.message))).toBe(true)
    const lonely = tok("token:color.a", { layer: "slot", alias: "token:color.gone" })
    expect(checkTokenLayers(model({ brand: brandOf([lonely]) })).some((v) => /alias chain/.test(v.message))).toBe(false)
    expect(checkLinks(model({ brand: brandOf([lonely]) }))[0]!.message).toMatch(/does not exist/)
  })
})

describe("component.states", () => {
  const comp = (states: DesignComponent["states"]): DesignComponent => ({ key: "component:button", purpose: "", states }) as DesignComponent
  it("passes focus and disabled, or a stated reason", () => {
    expect(checkComponentStates(model({ components: [comp([{ id: "focus" }, { id: "disabled" }])] }))).toEqual([])
    expect(checkComponentStates(model({ components: [comp([{ id: "focus" }, { id: "disabled", notNeeded: "never disabled" }])] }))).toEqual([])
  })
  it("warns when one is missing", () => {
    const v = checkComponentStates(model({ components: [comp([{ id: "focus" }])] }))
    expect(v).toHaveLength(1)
    expect(v[0]!.message).toMatch(/disabled/)
    expect(rule(model({ components: [comp([])] }), "component.states")!.severity).toBe("warn")
  })
})

describe("screen.states", () => {
  it("passes five states, or notNeeded with a reason", () => {
    expect(checkScreenStates(model({ screens: [screen("a")] }))).toEqual([])
    const states = [{ id: "ready" }, { id: "loading" }, { id: "empty" }, { id: "error" }, { id: "edge", notNeeded: "fixed-size content" }]
    expect(checkScreenStates(model({ screens: [screen("a", { states })] }))).toEqual([])
  })
  it("blocks a missing state and an empty reason", () => {
    const states = [{ id: "ready" }, { id: "loading" }, { id: "edge", notNeeded: "" }]
    const m = model({ screens: [screen("a", { states })] })
    const v = checkScreenStates(m)
    expect(v[0]!.message).toMatch(/empty, error, edge/)
    expect(rule(m, "screen.states")!.severity).toBe("block")
    expect(blockingCount(runModelChecks(m))).toBe(1)
  })
})

describe("screen.state-quality", () => {
  const withStates = (empty: string, error: string, actions: DesignScreen["actions"] = []) =>
    screen("a", { actions, states: [{ id: "ready" }, { id: "loading" }, { id: "empty", note: empty }, { id: "error", note: error }, { id: "edge" }] })
  const GOOD_EMPTY = "No orders yet: show a hint and a Create order button"
  const GOOD_ERROR = "The list could not be loaded because the server is unreachable; offer Retry. The typed filter is kept."
  it("passes meaningful empty and error notes", () => {
    expect(checkStateQuality(model({ screens: [withStates(GOOD_EMPTY, GOOD_ERROR)] }))).toEqual([])
  })
  it("warns on a blank empty state and a thin error", () => {
    const v = checkStateQuality(model({ screens: [withStates("", "Error")] }))
    expect(v.map((x) => x.message).join("|")).toMatch(/empty state has no real description/)
    expect(v.map((x) => x.message).join("|")).toMatch(/error state does not say/)
    expect(rule(model({ screens: [withStates("", "Error")] }), "screen.state-quality")!.severity).toBe("warn")
  })
  it("asks about kept input only on a screen that changes data", () => {
    const note = "Saving failed because the connection dropped; try again."
    const mutate = [{ id: "save", kind: "mutate", calls: "endpoint:POST /api/x", onSuccess: "ok", onError: "err" }] as DesignScreen["actions"]
    expect(errorNoteGaps(note, { actions: [] })).toEqual([])
    expect(errorNoteGaps(note, { actions: mutate })).toEqual(["that the user's input is kept"])
    expect(errorNoteGaps(`${note} Your input is kept.`, { actions: mutate })).toEqual([])
  })
  it("flags an error described exactly like empty, and a weak notNeeded reason", () => {
    const same = "Nothing to show here, try later because nothing loaded"
    expect(checkStateQuality(model({ screens: [withStates(same, same)] })).some((v) => /exactly like the empty/.test(v.message))).toBe(true)
    const weak = screen("a", { states: [...fiveStates().slice(0, 4), { id: "edge", notNeeded: "n/a" }] })
    expect(checkStateQuality(model({ screens: [weak] })).some((v) => /not a reason/.test(v.message))).toBe(true)
  })
})

describe("action.binding and action.outcomes", () => {
  const act = (a: object) => screen("a", { actions: [{ id: "go", ...a }] as never })
  it("passes bound and local-with-reason actions", () => {
    const m = model({ screens: [screen("a", { actions: [
      { id: "open", kind: "navigate", to: "screen:web/b" }, { id: "save", kind: "mutate", calls: "endpoint:POST /api/x", onSuccess: "a", onError: "b" },
      { id: "toggle", kind: "local", localReason: "only changes the open panel" },
    ] as never }), screen("b")] })
    expect(checkActionBinding(m)).toEqual([])
    expect(checkActionOutcomes(m)).toEqual([])
  })
  it("blocks an unbound mutate, a target-less navigate, and a local action without a real reason", () => {
    expect(checkActionBinding(model({ screens: [act({ kind: "mutate" })] }))[0]!.message).toMatch(/not bound to a request/)
    expect(checkActionBinding(model({ screens: [act({ kind: "navigate" })] }))[0]!.message).toMatch(/without a target/)
    expect(checkActionBinding(model({ screens: [act({ kind: "local", localReason: "-" })] }))[0]!.message).toMatch(/without a real reason/)
    expect(rule(model({ screens: [act({ kind: "mutate" })] }), "action.binding")!.severity).toBe("block")
  })
  it("blocks a mutate without success and error outcomes", () => {
    const v = checkActionOutcomes(model({ screens: [act({ kind: "mutate", calls: "endpoint:POST /api/x", onSuccess: "done" })] }))
    expect(v[0]!.message).toMatch(/onError/)
    expect(v[0]!.where).toBe("screen:web/a@go")
    expect(rule(model({ screens: [act({ kind: "mutate", calls: "endpoint:POST /api/x" })] }), "action.outcomes")!.severity).toBe("block")
  })
})

describe("screen.reachable and journey.success", () => {
  const nav = (to: string) => ({ id: "go", kind: "navigate", to }) as never
  it("exempts the root route and a lone screen; flags an orphan", () => {
    expect(checkReachable(model({ screens: [screen("a")] }))).toEqual([])
    const home = screen("home", { route: "/", actions: [nav("screen:web/b")] })
    expect(checkReachable(model({ screens: [home, screen("b")] }))).toEqual([])
    const v = checkReachable(model({ screens: [home, screen("b"), screen("orphan")] }))
    expect(v.map((x) => x.where)).toEqual(["screen:web/orphan"])
    expect(rule(model({ screens: [home, screen("b"), screen("orphan")] }), "screen.reachable")!.severity).toBe("warn")
  })
  it("a journey step makes a screen reachable", () => {
    const j = { key: "journey:j", purpose: "", steps: [{ ref: "screen:web/b" }], successEnd: "screen:web/b" } as DesignJourney
    expect(checkReachable(model({ screens: [screen("home", { route: "/" }), screen("b")], journeys: [j] }))).toEqual([])
  })
  it("passes a journey that walks real navigation to its end", () => {
    const a = screen("a", { actions: [nav("screen:web/b")] })
    const j = { key: "journey:j", purpose: "", steps: [{ ref: "screen:web/a" }, { ref: "screen:web/b" }], successEnd: "screen:web/b" } as DesignJourney
    expect(checkJourneys(model({ screens: [a, screen("b")], journeys: [j] }))).toEqual([])
  })
  it("warns when the end is not reached, not last, or a hop has no navigation", () => {
    const a = screen("a"), b = screen("b")
    const j = (steps: string[], end: string) => ({ key: "journey:j", purpose: "", steps: steps.map((ref) => ({ ref })), successEnd: end }) as DesignJourney
    expect(checkJourneys(model({ screens: [a, b], journeys: [j(["screen:web/a"], "screen:web/b")] }))[0]!.message).toMatch(/no step reaches/)
    expect(checkJourneys(model({ screens: [a, b], journeys: [j(["screen:web/a", "screen:web/b"], "screen:web/a")] })).some((v) => /not the successful end/.test(v.message))).toBe(true)
    expect(checkJourneys(model({ screens: [a, b], journeys: [j(["screen:web/a", "screen:web/b"], "screen:web/b")] }))[0]!.message).toMatch(/no navigate action/)
    expect(rule(model({ journeys: [j(["screen:web/a"], "screen:web/b")] }), "journey.success")!.severity).toBe("warn")
  })
})

describe("links.dangling", () => {
  it("blocks a region that uses a component that does not exist", () => {
    const m = model({ screens: [screen("a", { regions: [{ id: "r", uses: ["component:ghost"] }] as never })] })
    expect(checkLinks(m)[0]!.message).toMatch(/component:ghost, which does not exist/)
    expect(rule(m, "links.dangling")!.severity).toBe("block")
    expect(checkLinks(model({ screens: [screen("a")] }))).toEqual([])
  })
})

describe("runner", () => {
  it("runs only model rules (never stage 3 code rules), each with its default severity", () => {
    const ids = runModelChecks(model()).map((r) => r.id)
    expect(ids).toEqual(DESIGN_CHECKS.filter((c) => MODEL_CHECK_IDS.includes(c.id)).map((c) => c.id))
    expect(ids.every((id) => DESIGN_CHECKS.find((c) => c.id === id)!.stage !== 3)).toBe(true)
    expect(ids.some((id) => id.startsWith("lint."))).toBe(false)
  })
  it("`only` keeps one screen and its actions", () => {
    const bad = screen("a", { states: [], actions: [{ id: "go", kind: "mutate" }] as never })
    const m = model({ screens: [bad, screen("b", { states: [] })] })
    const reports = runModelChecks(m, "screen:web/a")
    const where = reports.flatMap((r) => r.violations.map((v) => v.where))
    expect(where.length).toBeGreaterThan(0)
    expect(where.every((w) => w.startsWith("screen:web/a"))).toBe(true)
  })
  it("flattens findings with rule and severity", () => {
    const f = flattenFindings(runModelChecks(model({ screens: [screen("a", { states: [] })] })))
    expect(f[0]).toMatchObject({ rule: "screen.states", severity: "block", where: "screen:web/a" })
    expect(f[0]!.fix).toBeTruthy()
  })
})

describe("overview and context line", () => {
  it("builds state dots, bound x/y, unbuilt and claims", () => {
    const states = [{ id: "ready" }, { id: "loading" }, { id: "edge", notNeeded: "fixed content here" }]
    const s = screen("a", { states, source: undefined, actions: [{ id: "x", kind: "mutate" }, { id: "y", kind: "local", localReason: "panel toggle only" }] as never })
    const built = screen("b", { source: { file: "app/b.tsx" } })
    const m = model({ screens: [s, built] })
    const ov = buildDesignOverview(m, runModelChecks(m), { claimedBy: new Map([["screen:web/a", "chat-1"]]) })
    const a = ov.screens[0]!
    expect(a.states.map((x) => x.status)).toEqual(["described", "described", "missing", "missing", "notNeeded"])
    expect(a.actions).toEqual({ total: 2, bound: 1 })
    expect(a.claimedBy).toBe("chat-1")
    expect(a.blocking).toBeGreaterThan(0)
    expect(ov.unbuilt).toBe(1)
    expect(ov.findingsTotal.block).toBeGreaterThan(0)
    expect(ov.findings[0]!.severity).toBe("block")
  })
  it("caps the findings and keeps the totals", () => {
    const screens = Array.from({ length: 5 }, (_, i) => screen(`s${i}`, { states: [] }))
    const m = model({ screens })
    const ov = buildDesignOverview(m, runModelChecks(m), { cap: 2 })
    expect(ov.findings).toHaveLength(2)
    expect(ov.findingsTotal.block).toBeGreaterThanOrEqual(5)
  })
  it("writes the one-line context in Russian", () => {
    expect(designContextLine({ brand: "approved", ux: "approved", screens: 14, unbuilt: 3, violations: 5 })).toBe("дизайн: бренд утверждён, UX-схема утверждена, 14 экранов, 3 не построены, 5 нарушений")
    expect(designContextLine({ brand: "proposed", ux: "proposed", screens: 1, unbuilt: 1, violations: 1 })).toBe("дизайн: бренд на утверждении, UX-схема на утверждении, 1 экран, 1 не построен, 1 нарушение")
    expect(designContextLine({ brand: "none", ux: "none", screens: 22, unbuilt: 0, violations: 2 })).toBe("дизайн: бренда нет, UX-схемы нет, 22 экрана, 0 не построены, 2 нарушения")
    expect(designContextLine({ brand: "approved", ux: "approved", screens: 11, unbuilt: 11, violations: 21 })).toMatch(/11 экранов, 11 не построены, 21 нарушение$/)
  })
})
