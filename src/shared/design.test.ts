import { createHash } from "node:crypto"
import { describe, expect, it } from "vitest"
import {
  actionSchema, approvalStatus, brandSchema, canonicalEndpointRef, canonicalJson, claimActive, claimSchema, componentSchema, dependentsOf, deriveLinks,
  DESIGN_CHECKS, DESIGN_LIMITS, DESIGN_ROLE_ACTIONS, DESIGN_ACTIONS, designFileOfPath, designFilePath, designLimitIssues, designLinkKey, effectiveSeverity,
  findDanglingLinks, journeySchema, manifestSchema, parseDesignFile, parseDesignKey, screenSchema, serializeDesignFile, sha256Hex, stageContentHash,
  stageOfPath, stateCovered, tokenSchema, unreachableScreens, type DesignComponent, type DesignJourney, type DesignModel, type DesignScreen,
} from "./design"
import { brandOptionSchema, missingScreenStates, parseOklch, SCREEN_STATES, TOKEN_LAYERS } from "./design"
import { endpointKey } from "./structure"

const colorToken = (key: string, light = "#ffffff", dark = "#111111", role?: string) => ({ key, type: "color", ...(role ? { role } : {}), themes: { light, dark } })

const brand = brandSchema.parse({
  key: "brand", essence: "Calm tool", tone: "Plain, short", prohibitions: ["no gradients"],
  tokens: [colorToken("token:color.accent", "#0034ff", "#4d79ff", "accent"), colorToken("token:color.bg", "#ffffff", "#0b0b0c", "background"), { key: "token:space.4", type: "spacing", value: "16px" }],
  typeScale: [{ id: "body", size: 14, lineHeight: 1.5, weight: 400 }], spacing: { unit: 4, scale: [4, 8, 16] }, radii: [{ id: "md", px: 8 }], rules: [{ id: "no-raw-colors", text: "Colours only through tokens", check: "raw-color" }],
})
const button: DesignComponent = componentSchema.parse({ key: "component:button", purpose: "Primary action", uses: ["token:color.accent", "token:space.4"], states: [{ id: "default" }, { id: "focus" }, { id: "disabled" }] })
const table: DesignComponent = componentSchema.parse({ key: "component:data-table", purpose: "Rows", uses: ["component:button"], states: [{ id: "default" }] })
const list: DesignScreen = screenSchema.parse({
  key: "screen:web/orders.list", route: "/orders", purpose: "See today's orders",
  regions: [{ id: "list", uses: ["component:data-table"] }],
  states: [{ id: "ready" }, { id: "loading" }, { id: "empty" }, { id: "error" }],
  data: [{ id: "orders", reads: "endpoint:GET /api/orders" }],
  actions: [
    { id: "open", kind: "navigate", to: "screen:web/orders.detail" },
    { id: "cancel", kind: "mutate", calls: "endpoint:POST /api/orders/:id/cancel", onSuccess: "refresh the row", onError: "message in the row" },
    { id: "sort", kind: "local", localReason: "sorts rows already loaded" },
  ],
  source: { file: "app/orders/page.tsx" },
})
const detail: DesignScreen = screenSchema.parse({ key: "screen:web/orders.detail", route: "/orders/:id", purpose: "One order", regions: [{ id: "body", uses: ["component:button"] }], states: [{ id: "ready" }], data: [], actions: [] })
const orphan: DesignScreen = screenSchema.parse({ key: "screen:web/settings", route: "/settings", purpose: "Settings", regions: [], states: [], data: [], actions: [] })
const journey: DesignJourney = journeySchema.parse({
  key: "journey:cancel-order", purpose: "Cancel a wrong order",
  steps: [{ ref: "screen:web/orders.list" }, { ref: "screen:web/orders.list@cancel" }], successEnd: "screen:web/orders.list", implements: ["process:cancel-order"],
})
const model: DesignModel = { brand, components: [button, table], screens: [list, detail, orphan], journeys: [journey] }

describe("keys", () => {
  it("parses every kind of key", () => {
    expect(parseDesignKey("token:color.accent")).toMatchObject({ kind: "token", path: "color.accent", group: "color" })
    expect(parseDesignKey("token:color.text.muted")).toMatchObject({ kind: "token", group: "color" })
    expect(parseDesignKey("component:data-table")).toMatchObject({ kind: "component", slug: "data-table" })
    expect(parseDesignKey("screen:web/orders.list")).toMatchObject({ kind: "screen", app: "web", slug: "orders.list" })
    expect(parseDesignKey("screen:web/orders.list@cancel")).toMatchObject({ kind: "action", app: "web", slug: "orders.list", action: "cancel", screen: "screen:web/orders.list" })
    expect(parseDesignKey("journey:checkout")).toMatchObject({ kind: "journey", slug: "checkout" })
    expect(parseDesignKey("process:cancel-order")).toMatchObject({ kind: "process", id: "cancel-order" })
  })
  it("refuses malformed keys", () => {
    for (const bad of ["", "token:accent", "token:Color.accent", "token:color..accent", "component:Button", "component:a b", "screen:web", "screen:/orders", "screen:web/Orders", "screen:web/orders@", "screen:web/orders@Cancel", "journey:", "nokind", "unknown:x", "endpoint:orders", "endpoint:GET orders"]) {
      expect(parseDesignKey(bad), bad).toBeNull()
    }
  })
  it("canonicalises endpoint refs to the structure layer's keys", () => {
    expect(canonicalEndpointRef("endpoint:POST /api/orders/:id/cancel")).toBe(endpointKey("POST", "/api/orders/{id}/cancel"))
    expect(canonicalEndpointRef("endpoint:POST /api/orders/{id}/cancel")).toBe("endpoint:POST /api/orders/{}/cancel")
    expect(canonicalEndpointRef("endpoint:api/GET /health")).toBe("endpoint:api/GET /health")
    expect(parseDesignKey("endpoint:GET /api/orders")).toMatchObject({ kind: "endpoint", method: "GET", path: "/api/orders", unit: null })
    expect(canonicalEndpointRef("GET /x")).toBeNull()
  })
  it("maps keys to files and back", () => {
    expect(designFilePath("component:button")).toBe("components/button.json")
    expect(designFilePath("screen:web/orders.list")).toBe("screens/web/orders.list.json")
    expect(designFilePath("journey:checkout")).toBe("journeys/checkout.json")
    expect(designFilePath("brand")).toBe("brand.json")
    expect(designFilePath("brand-option:bold")).toBe("brand.options/bold.json")
    expect(designFilePath("token:color.accent")).toBeNull()
    expect(designFilePath("screen:web/orders.list@cancel")).toBeNull()
    expect(designFileOfPath(".gora/design/screens/web/orders.list.json")).toEqual({ kind: "screen", key: "screen:web/orders.list" })
    expect(designFileOfPath("design.json")).toEqual({ kind: "manifest", key: null })
    expect(designFileOfPath("components/Button.json")).toBeNull()
    expect(designFileOfPath("screens/web/deep/x.json")).toBeNull()
    for (const k of ["component:button", "screen:mobile/home", "journey:j1", "brand-option:calm"]) expect(designFileOfPath(designFilePath(k)!)?.key).toBe(k)
  })
  it("assigns files to approval stages", () => {
    expect(stageOfPath("brand.json")).toBe("brand")
    expect(stageOfPath("components/button.json")).toBe("brand")
    expect(stageOfPath("screens/web/home.json")).toBe("ux")
    expect(stageOfPath("journeys/a.json")).toBe("ux")
    expect(stageOfPath("design.json")).toBeNull()
    expect(stageOfPath("brand.options/a.json")).toBeNull()
  })
})

describe("brand and tokens", () => {
  it("needs themes for colours and a value for the rest", () => {
    expect(tokenSchema.safeParse({ key: "token:color.x", type: "color", value: "#fff" }).success).toBe(false)
    expect(tokenSchema.safeParse({ key: "token:color.x", type: "color" }).success).toBe(false)
    expect(tokenSchema.safeParse({ key: "token:color.x", type: "color", themes: { light: "red", dark: "#000" } }).success).toBe(false)
    expect(tokenSchema.safeParse({ key: "token:space.1", type: "spacing" }).success).toBe(false)
    expect(tokenSchema.safeParse({ key: "token:space.1", type: "spacing", value: "4px", role: "accent" }).success).toBe(false)
    expect(tokenSchema.safeParse(colorToken("token:color.ok", "#0f0", "#0a0", "success")).success).toBe(true)
  })
  it("refuses duplicate tokens, ids and unknown fields", () => {
    expect(brandSchema.safeParse({ ...brand, tokens: [brand.tokens[0], brand.tokens[0]] }).success).toBe(false)
    expect(brandSchema.safeParse({ ...brand, rules: [brand.rules[0], brand.rules[0]] }).success).toBe(false)
    expect(brandSchema.safeParse({ ...brand, extra: 1 }).success).toBe(false)
    expect(brandSchema.safeParse({ ...brand, key: "brand:x" }).success).toBe(false)
  })
  it("counts override tokens toward the token limit", () => {
    const many = Array.from({ length: 100 }, (_, i) => ({ key: `token:space.o${i}`, type: "spacing", value: "1px" }))
    const base = Array.from({ length: DESIGN_LIMITS.tokens - 50 }, (_, i) => ({ key: `token:space.b${i}`, type: "spacing", value: "1px" }))
    expect(brandSchema.safeParse({ ...brand, tokens: base, overrides: [{ app: "web", tokens: many }] }).success).toBe(false)
    expect(brandSchema.safeParse({ ...brand, tokens: Array.from({ length: DESIGN_LIMITS.tokens + 1 }, (_, i) => ({ key: `token:space.b${i}`, type: "spacing", value: "1px" })) }).success).toBe(false)
  })
})

describe("components, screens, journeys", () => {
  it("keeps states and explicit not-needed", () => {
    const c = componentSchema.parse({ key: "component:chip", purpose: "x", states: [{ id: "default" }, { id: "focus", notNeeded: "not interactive" }] })
    expect(stateCovered(c.states, "focus")).toBe(true)
    expect(stateCovered(c.states, "disabled")).toBe(false)
    expect(componentSchema.safeParse({ key: "component:a", purpose: "x", uses: ["component:a"], states: [] }).success).toBe(false)
    expect(componentSchema.safeParse({ key: "component:a", purpose: "x", uses: ["screen:web/home"], states: [] }).success).toBe(false)
  })
  it("checks the action kinds", () => {
    expect(actionSchema.safeParse({ id: "go", kind: "navigate" }).success).toBe(false)
    expect(actionSchema.safeParse({ id: "go", kind: "navigate", to: "screen:web/home", calls: "endpoint:GET /x" }).success).toBe(false)
    expect(actionSchema.safeParse({ id: "save", kind: "mutate" }).success).toBe(false)
    expect(actionSchema.safeParse({ id: "save", kind: "mutate", calls: "endpoint:PUT /x", planned: true }).success).toBe(true)
    expect(actionSchema.safeParse({ id: "x", kind: "local" }).success).toBe(false)
    expect(actionSchema.safeParse({ id: "x", kind: "local", localReason: "   " }).success).toBe(false)
    expect(actionSchema.safeParse({ id: "x", kind: "local", localReason: "UI only", onSuccess: "x" }).success).toBe(false)
  })
  it("refuses duplicate ids and bad routes in a screen", () => {
    expect(screenSchema.safeParse({ ...list, actions: [list.actions[0], list.actions[0]] }).success).toBe(false)
    expect(screenSchema.safeParse({ ...list, route: "orders" }).success).toBe(false)
    expect(screenSchema.safeParse({ ...list, data: [{ id: "a", reads: "endpoint:oops" }] }).success).toBe(false)
  })
  it("needs a step and a successful end in a journey", () => {
    expect(journeySchema.safeParse({ ...journey, steps: [] }).success).toBe(false)
    expect(journeySchema.safeParse({ ...journey, successEnd: undefined }).success).toBe(false)
    expect(journeySchema.safeParse({ ...journey, successEnd: "component:button" }).success).toBe(false)
  })
})

describe("manifest, checks, roles", () => {
  it("validates the manifest", () => {
    expect(manifestSchema.safeParse({ version: 1, apps: [{ id: "web", kind: "web" }], checks: { "screen.states": "warn" } }).success).toBe(true)
    expect(manifestSchema.safeParse({ version: 2, apps: [] }).success).toBe(false)
    expect(manifestSchema.safeParse({ version: 1, apps: [{ id: "web", kind: "web" }, { id: "web", kind: "mobile" }] }).success).toBe(false)
    expect(manifestSchema.safeParse({ version: 1, apps: [], checks: { nonsense: "block" } }).success).toBe(false)
  })
  it("applies strictness overrides", () => {
    expect(effectiveSeverity("action.binding")).toBe("block")
    expect(effectiveSeverity("screen.reachable")).toBe("warn")
    expect(effectiveSeverity("action.binding", { checks: { "action.binding": "warn" } })).toBe("warn")
    expect(new Set(DESIGN_CHECKS.map((c) => c.id)).size).toBe(DESIGN_CHECKS.length)
  })
  it("has only known actions per role, with no approve action", () => {
    for (const role of Object.values(DESIGN_ROLE_ACTIONS)) for (const a of role) expect(DESIGN_ACTIONS).toContain(a)
    expect(DESIGN_ACTIONS).not.toContain("approve")
    expect(DESIGN_ROLE_ACTIONS.task).toEqual(expect.arrayContaining(["claim", "release", "check", "attach_shot", "get"]))
    expect(DESIGN_ROLE_ACTIONS.task).not.toContain("remove")
    expect(DESIGN_ROLE_ACTIONS.orchestrator).not.toContain("claim")
  })
})

describe("approvals and claims", () => {
  const files = [{ path: "brand.json", content: "{}\n" }, { path: "components/button.json", content: "{\"a\":1}\n" }, { path: "screens/web/home.json", content: "{}\n" }]
  it("hashes the stage content, ignoring the other stage and the file order", () => {
    const h = stageContentHash("brand", files)
    expect(h).toMatch(/^[0-9a-f]{64}$/)
    expect(stageContentHash("brand", [...files].reverse())).toBe(h)
    expect(stageContentHash("brand", [...files, { path: "screens/web/other.json", content: "{}" }])).toBe(h)
    expect(stageContentHash("brand", [{ path: ".gora/design/brand.json", content: "{}\n" }, files[1]!])).toBe(h)
    expect(stageContentHash("brand", [files[0]!, { path: "components/button.json", content: "{\"a\":2}\n" }])).not.toBe(h)
    expect(stageContentHash("ux", files)).not.toBe(h)
  })
  it("returns a stage to proposed after an edit", () => {
    const h = stageContentHash("brand", files)
    const approvals = { brand: { stage: "brand" as const, hash: h, at: 1_700_000_000_000 } }
    expect(approvalStatus(approvals, "brand", h)).toBe("approved")
    expect(approvalStatus(approvals, "brand", stageContentHash("brand", [files[0]!]))).toBe("proposed")
    expect(approvalStatus(approvals, "ux", h)).toBe("proposed")
    expect(approvalStatus(null, "brand", h)).toBe("proposed")
  })
  it("validates claims", () => {
    const c = claimSchema.parse({ key: "screen:web/home", by: "chat-1", since: 10, expiresAt: 20 })
    expect(claimActive(c, 15)).toBe(true)
    expect(claimActive(c, 20)).toBe(false)
    expect(claimSchema.safeParse({ ...c, key: "screen:web/home@x" }).success).toBe(false)
  })
})

describe("sha256Hex", () => {
  it.each(["", "abc", "Схема: бренд → экраны", "a".repeat(55), "a".repeat(56), "a".repeat(64), "x".repeat(1000)])("matches node:crypto for %s", (s) => {
    expect(sha256Hex(s)).toBe(createHash("sha256").update(s, "utf8").digest("hex"))
  })
})

describe("derived links", () => {
  const links = deriveLinks(model)
  const has = (from: string, relation: string, to: string, via?: string) => links.some((l) => l.from === from && l.relation === relation && l.to === to && l.via === via)
  it("derives every relation of section 4", () => {
    expect(has("component:button", "uses", "token:color.accent")).toBe(true)
    expect(has("component:data-table", "uses", "component:button")).toBe(true)
    expect(has("screen:web/orders.list", "contains", "component:data-table")).toBe(true)
    expect(has("screen:web/orders.list", "navigates", "screen:web/orders.detail", "screen:web/orders.list@open")).toBe(true)
    expect(has("screen:web/orders.list", "reads", "endpoint:GET /api/orders")).toBe(true)
    expect(has("screen:web/orders.list@cancel", "calls", "endpoint:POST /api/orders/{}/cancel")).toBe(true)
    expect(has("journey:cancel-order", "steps", "screen:web/orders.list@cancel")).toBe(true)
    expect(has("journey:cancel-order", "implements", "process:cancel-order")).toBe(true)
  })
  it("derives nothing from local actions and is sorted without duplicates", () => {
    expect(links.some((l) => l.from.endsWith("@sort"))).toBe(false)
    const keys = links.map(designLinkKey)
    expect(new Set(keys).size).toBe(keys.length)
    expect(keys).toEqual([...keys].sort())
  })
  it("marks planned bindings", () => {
    const s = screenSchema.parse({ ...list, data: [{ id: "x", reads: "endpoint:GET /api/new", planned: true }], actions: [] })
    expect(deriveLinks({ components: [], screens: [s], journeys: [] }).filter((l) => l.relation === "reads")).toEqual([{ from: s.key, relation: "reads", to: "endpoint:GET /api/new", planned: true }])
  })
  it("finds dangling links", () => {
    expect(findDanglingLinks(model)).toEqual([])
    const broken: DesignModel = { ...model, components: [button] }
    expect(findDanglingLinks(broken).map((l) => l.to)).toEqual(["component:data-table"])
    const ext = findDanglingLinks(model, (k) => k.startsWith("endpoint:GET"))
    expect(ext.map((l) => l.to).sort()).toEqual(["endpoint:POST /api/orders/{}/cancel", "process:cancel-order"])
    const bad = screenSchema.parse({ ...detail, actions: [{ id: "back", kind: "navigate", to: "screen:web/nowhere" }] })
    expect(findDanglingLinks({ ...model, screens: [list, bad, orphan] }).map((l) => l.to)).toEqual(["screen:web/nowhere"])
  })
  it("walks dependents backwards (impact)", () => {
    expect(dependentsOf(links, "token:color.accent")).toEqual(["component:button", "component:data-table", "journey:cancel-order", "screen:web/orders.detail", "screen:web/orders.list", "screen:web/orders.list@open"])
    expect(dependentsOf(links, "endpoint:POST /api/orders/{}/cancel")).toEqual(["journey:cancel-order", "screen:web/orders.list@cancel"])
    expect(dependentsOf(links, "token:nothing.here")).toEqual([])
  })
  it("lists screens nothing leads to", () => {
    expect(unreachableScreens(model)).toEqual(["screen:web/settings"])
  })
})

describe("limits", () => {
  it("reports collections over the limits", () => {
    expect(designLimitIssues(model)).toEqual([])
    const over = { ...model, screens: Array.from({ length: DESIGN_LIMITS.screens + 1 }, (_, i) => ({ ...orphan, key: `screen:web/s${i}` })) }
    expect(designLimitIssues(over)).toHaveLength(1)
    expect(DESIGN_LIMITS).toMatchObject({ screens: 400, components: 300, tokens: 600, journeys: 100, fileBytes: 65536 })
  })
})

describe("canonical serializer", () => {
  it("writes keys in the fixed order whatever the input order", () => {
    const a = serializeDesignFile("screen", { actions: list.actions, source: list.source, data: list.data, states: list.states, regions: list.regions, purpose: list.purpose, route: list.route, key: list.key })
    const b = serializeDesignFile("screen", list)
    expect(a.ok && b.ok).toBe(true)
    if (!a.ok || !b.ok) return
    expect(a.text).toBe(b.text)
    expect(Object.keys(JSON.parse(a.text))).toEqual(["key", "route", "purpose", "regions", "states", "data", "actions", "source"])
    const action = JSON.parse(a.text).actions[1]
    expect(Object.keys(action)).toEqual(["id", "kind", "calls", "onSuccess", "onError"])
    expect(a.text.endsWith("}\n")).toBe(true)
  })
  it("round-trips: parse(serialize(x)) serialises to the same text", () => {
    for (const [kind, value] of [["brand", brand], ["component", button], ["screen", list], ["journey", journey], ["manifest", { version: 1, apps: [{ id: "web", kind: "web" }], checks: { "screen.states": "warn", "action.binding": "block" } }]] as const) {
      const s = serializeDesignFile(kind, value)
      expect(s.ok, kind).toBe(true)
      if (!s.ok) continue
      const p = parseDesignFile(kind, s.text)
      expect(p.ok, kind).toBe(true)
      expect(serializeDesignFile(kind, p.ok ? p.value : null)).toEqual(s)
    }
  })
  it("sorts unknown record keys alphabetically and drops undefined", () => {
    expect(canonicalJson({ b: 1, a: undefined, version: 1, c: { z: 1, y: 2 } })).toBe('{\n  "version": 1,\n  "b": 1,\n  "c": {\n    "y": 2,\n    "z": 1\n  }\n}\n')
    const s = serializeDesignFile("manifest", { version: 1, apps: [], checks: { "shots.coverage": "off", "action.binding": "warn" } })
    expect(s.ok && Object.keys(JSON.parse(s.text).checks)).toEqual(["action.binding", "shots.coverage"])
  })
  it("refuses an invalid entity and a file over 64 KB", () => {
    expect(serializeDesignFile("screen", { ...list, route: "x" }).ok).toBe(false)
    const big = componentSchema.parse({ key: "component:big", purpose: "x", states: [] })
    const fat = { ...big, uses: [] as string[] }
    expect(serializeDesignFile("component", fat).ok).toBe(true)
    const tokens = Array.from({ length: 600 }, (_, i) => ({ key: `token:space.long-name-number-${i}`, type: "other", value: "v".repeat(190), note: "n".repeat(200) }))
    const r = serializeDesignFile("brand", { ...brand, tokens })
    expect(r.ok).toBe(false)
    expect(!r.ok && r.issues[0]!.message).toMatch(/larger than 65536/)
  })
})

describe("parseDesignFile", () => {
  it("reports a JSON syntax error with its line", () => {
    const r = parseDesignFile("screen", '{\n  "key": "screen:web/a",\n  "route": \n}\n')
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.issues[0]!.message).toMatch(/invalid JSON/)
    expect(r.issues[0]!.line).toBeGreaterThanOrEqual(3)
  })
  it("reports schema issues with a path and the line of the key", () => {
    const text = '{\n  "key": "screen:web/a",\n  "route": "no-slash",\n  "purpose": "x",\n  "regions": [],\n  "states": [],\n  "data": [],\n  "actions": []\n}\n'
    const r = parseDesignFile("screen", text)
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.issues[0]).toMatchObject({ path: "route", line: 3 })
  })
  it("checks the key against the path", () => {
    const ok = serializeDesignFile("component", button)
    if (!ok.ok) throw new Error("setup")
    expect(parseDesignFile("component", ok.text, "components/button.json").ok).toBe(true)
    const bad = parseDesignFile("component", ok.text, "components/other.json")
    expect(bad.ok).toBe(false)
    expect(!bad.ok && bad.issues[0]!.message).toMatch(/does not match the path/)
    expect(parseDesignFile("component", ok.text, "screens/web/a.json").ok).toBe(false)
  })
  it("refuses a file over 64 KB before parsing it", () => {
    const r = parseDesignFile("component", " ".repeat(DESIGN_LIMITS.fileBytes + 1))
    expect(r.ok).toBe(false)
  })
})

// ---- brand direction, token layers and aliases, five screen states (the Open Design additions) ----
const direction = {
  summary: "FIXTURE: a plain test brand.",
  palette: { bg: "oklch(0.99 0 0)", surface: "oklch(97% 0.005 264)", fg: "oklch(0.2 0.02 264)", muted: "oklch(0.55 0.02 264)", border: "oklch(0.9 0.01 264 / 0.8)", accent: "oklch(0.55 0.22 264deg)" },
  fonts: { display: "Fixture Display", body: "Fixture Text" },
  mood: "FIXTURE test pattern",
  directionRules: ["One accent, at most twice per screen", "8px grid", "Corners 8px"],
}
const baseBrand = { key: "brand", essence: "e", tone: "t", prohibitions: [], tokens: [], typeScale: [], radii: [], rules: [] }
const tok = (key: string, extra: Record<string, unknown> = {}) => ({ key, type: "spacing", value: "4px", ...extra })

describe("brand direction", () => {
  it("parses OKLch colours and refuses anything else", () => {
    expect(parseOklch("oklch(0.62 0.19 264)")).toEqual({ l: 0.62, c: 0.19, h: 264, alpha: 1 })
    expect(parseOklch("OKLCH(62% 0.19 264deg / 50%)")).toEqual({ l: 0.62, c: 0.19, h: 264, alpha: 0.5 })
    for (const bad of ["#0034ff", "oklch(1.2 0.1 10)", "oklch(0.5 0.9 10)", "oklch(0.5 0.1 400)", "oklch(0.5 0.1)", "oklch(a b c)", "rgb(0 0 0)", "oklch(0.5 0.1 10 / 2)"]) expect(parseOklch(bad), bad).toBeNull()
  })
  it("is optional in a brand file (an earlier or partial brand still reads)", () => {
    expect(brandSchema.safeParse(baseBrand).success).toBe(true)
    expect(brandSchema.safeParse({ ...baseBrand, ...direction }).success).toBe(true)
    expect(brandSchema.safeParse({ ...baseBrand, ...direction, rationale: { why: "w", projectDetail: "d", sources: ["README.md"], basedOn: "extracted" } }).success).toBe(true)
  })
  it("reads a rationale in part and refuses an unknown basedOn or an extra field", () => {
    const ok = (rationale: unknown) => brandSchema.safeParse({ ...baseBrand, rationale }).success
    expect(ok({})).toBe(true)
    expect(ok({ why: "w" })).toBe(true)
    for (const basedOn of ["new", "extracted", "owner-reference"]) expect(ok({ basedOn }), basedOn).toBe(true)
    expect(ok({ basedOn: "preset" })).toBe(false)
    expect(ok({ why: "w", mood: "x" })).toBe(false)
    expect(ok({ sources: Array.from({ length: 21 }, (_, i) => `s${i}`) })).toBe(false)
    expect(ok("a text")).toBe(false)
  })
  it("a history entry is a brand under a history key: any subset of the identity, a date, and either kind of rationale", () => {
    const entry = (extra: Record<string, unknown>) => brandOptionSchema.safeParse({ ...baseBrand, key: "brand-option:20261201-100000", ...extra }).success
    expect(entry({})).toBe(true)
    expect(entry({ ...direction, archivedAt: 1_000_000, rationale: { why: "w", basedOn: "new" } })).toBe(true)
    // a file of the earlier format: a title and a one-line text rationale
    expect(entry({ ...direction, title: "Old", rationale: "one line" })).toBe(true)
    expect(entry({ key: "brand:old" })).toBe(false)
    expect(entry({ archivedAt: -1 })).toBe(false)
  })
  it("checks the palette, the fonts and the 3-5 rules", () => {
    const ok = (extra: Record<string, unknown>) => brandSchema.safeParse({ ...baseBrand, ...direction, ...extra }).success
    expect(ok({ palette: { ...direction.palette, accent: "#0034ff" } })).toBe(false)
    expect(ok({ palette: { bg: direction.palette.bg } })).toBe(false)
    expect(ok({ palette: { ...direction.palette, extra: "oklch(0.5 0.1 10)" } })).toBe(false)
    expect(ok({ fonts: { display: "X" } })).toBe(false)
    expect(ok({ directionRules: ["a", "b"] })).toBe(false)
    expect(ok({ directionRules: ["a", "b", "c", "d", "e", "f"] })).toBe(false)
    expect(ok({ paletteDark: direction.palette, references: ["a", "b"] })).toBe(true)
    expect(ok({ references: Array.from({ length: 7 }, (_, i) => `r${i}`) })).toBe(false)
  })
  it("keeps the canonical order: summary, mood, palette, fonts, rules, with palette keys in a fixed order", () => {
    const r = serializeDesignFile("brand", { ...baseBrand, ...direction, tokens: [tok("token:space.1", { layer: "structure" })] })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    const keys = Object.keys(JSON.parse(r.text))
    expect(keys.indexOf("tone")).toBeLessThan(keys.indexOf("summary"))
    expect(keys.indexOf("summary")).toBeLessThan(keys.indexOf("palette"))
    expect(keys.indexOf("palette")).toBeLessThan(keys.indexOf("fonts"))
    expect(Object.keys(JSON.parse(r.text).palette)).toEqual(["bg", "surface", "fg", "muted", "border", "accent"])
    expect(serializeDesignFile("brand", JSON.parse(r.text))).toEqual(r)
  })
})

describe("token layers and aliases", () => {
  const brandWith = (tokens: unknown[], extra: Record<string, unknown> = {}) => brandSchema.safeParse({ ...baseBrand, tokens, ...extra })
  it("knows the four layers", () => {
    expect([...TOKEN_LAYERS]).toEqual(["identity", "structure", "default", "slot"])
    expect(brandWith([tok("token:space.1", { layer: "default" })]).success).toBe(true)
    expect(brandWith([tok("token:space.1", { layer: "nope" })]).success).toBe(false)
  })
  it("a slot token has an alias and no value; an alias belongs only to a slot", () => {
    const base = tok("token:space.1")
    expect(brandWith([base, { key: "token:space.gap", type: "spacing", layer: "slot", alias: "token:space.1" }]).success).toBe(true)
    expect(brandWith([base, { key: "token:space.gap", type: "spacing", layer: "slot" }]).success).toBe(false)
    expect(brandWith([base, { key: "token:space.gap", type: "spacing", layer: "slot", alias: "token:space.1", value: "8px" }]).success).toBe(false)
    expect(brandWith([base, { key: "token:space.gap", type: "spacing", layer: "default", alias: "token:space.1" }]).success).toBe(false)
    expect(brandWith([base, { key: "token:space.gap", type: "spacing", alias: "token:space.1" }]).success).toBe(false)
    expect(brandWith([{ key: "token:space.gap", type: "spacing", layer: "slot", alias: "token:space.gap" }]).success).toBe(false)
    expect(brandWith([{ key: "token:space.gap", type: "spacing", layer: "slot", alias: "space.1" }]).success).toBe(false)
  })
  it("a colour slot needs no themes", () => {
    const accent = { key: "token:color.accent", type: "color", layer: "identity", themes: { light: "#0034ff", dark: "#4d79ff" } }
    expect(brandWith([accent, { key: "token:color.link", type: "color", role: "accent", layer: "slot", alias: "token:color.accent" }]).success).toBe(true)
  })
  it("refuses a cycle and an alias of another type; a missing target is left to the dangling-link check", () => {
    const a = { key: "token:space.a", type: "spacing", layer: "slot", alias: "token:space.b" }
    const b = { key: "token:space.b", type: "spacing", layer: "slot", alias: "token:space.a" }
    const cycle = brandWith([a, b])
    expect(cycle.success).toBe(false)
    expect(JSON.stringify(cycle.error?.issues)).toMatch(/alias cycle/)
    const mixed = brandWith([tok("token:space.1"), { key: "token:size.x", type: "size", layer: "slot", alias: "token:space.1" }])
    expect(mixed.success).toBe(false)
    expect(JSON.stringify(mixed.error?.issues)).toMatch(/aliases token:space.1, a spacing token/)
    expect(brandWith([{ key: "token:space.gap", type: "spacing", layer: "slot", alias: "token:space.gone" }]).success).toBe(true)
  })
  it("an override may alias a base token, and an override cycle is refused", () => {
    const base = [tok("token:space.1")]
    const okOverride = brandWith(base, { overrides: [{ app: "web", tokens: [{ key: "token:space.gap", type: "spacing", layer: "slot", alias: "token:space.1" }] }] })
    expect(okOverride.success).toBe(true)
    const cyc = brandWith(base, { overrides: [{ app: "web", tokens: [{ key: "token:space.a", type: "spacing", layer: "slot", alias: "token:space.b" }, { key: "token:space.b", type: "spacing", layer: "slot", alias: "token:space.a" }] }] })
    expect(cyc.success).toBe(false)
  })
  it("derives an aliases link and reports a missing target as dangling", () => {
    const b = brandSchema.parse({ ...baseBrand, tokens: [tok("token:space.1"), { key: "token:space.gap", type: "spacing", layer: "slot", alias: "token:space.1" }, { key: "token:space.lost", type: "spacing", layer: "slot", alias: "token:space.gone" }] })
    const m: DesignModel = { brand: b, components: [], screens: [], journeys: [] }
    expect(deriveLinks(m).filter((l) => l.relation === "aliases").map((l) => `${l.from}>${l.to}`)).toEqual(["token:space.gap>token:space.1", "token:space.lost>token:space.gone"])
    expect(findDanglingLinks(m).map((l) => l.to)).toEqual(["token:space.gone"])
    expect(dependentsOf(deriveLinks(m), "token:space.1")).toEqual(["token:space.gap"])
  })
})

describe("five screen states", () => {
  it("are ready (populated), loading, empty, error and edge", () => {
    expect([...SCREEN_STATES]).toEqual(["ready", "loading", "empty", "error", "edge"])
    expect(DESIGN_CHECKS.find((c) => c.id === "screen.states")!.title).toMatch(/edge/)
  })
  it("reports what is neither described nor excused with a reason", () => {
    const states = [{ id: "ready" }, { id: "loading" }, { id: "error", note: "what, why, what to do" }, { id: "empty", notNeeded: "" }, { id: "edge", notNeeded: "a form has no extremes" }]
    expect(missingScreenStates(states)).toEqual(["empty"])
    expect(missingScreenStates([])).toEqual([...SCREEN_STATES])
  })
  it("keeps accepting a screen with the old four ids", () => {
    expect(screenSchema.safeParse({ key: "screen:web/x", route: "/x", purpose: "p", regions: [], states: [{ id: "ready" }, { id: "loading" }, { id: "empty" }, { id: "error" }], data: [], actions: [] }).success).toBe(true)
  })
})

describe("the optional region of an action", () => {
  const withRegion = (region?: string) => screenSchema.safeParse({ ...list, actions: [{ id: "sort", kind: "local", localReason: "rows already loaded", ...(region ? { region } : {}) }] })

  it("names a block of the screen: accepted when the screen has it, refused (with where) when it does not", () => {
    expect(withRegion("list").success).toBe(true)
    const bad = withRegion("sidebar")
    expect(bad.success).toBe(false)
    if (!bad.success) expect(bad.error.issues[0]).toMatchObject({ path: ["actions", 0, "region"], message: expect.stringMatching(/does not have/) })
  })

  it("changes nothing for a file without it: the same text and so the same approval hash", () => {
    const plain = serializeDesignFile("screen", list)
    expect(plain.ok).toBe(true)
    if (!plain.ok) return
    expect(plain.text).not.toContain("region\"")
    const parsed = parseDesignFile("screen", plain.text, "screens/web/orders.list.json")
    expect(parsed.ok).toBe(true)
    const again = serializeDesignFile("screen", parsed.ok ? parsed.value : null)
    expect(again.ok && again.text).toBe(plain.text)
  })

  it("is written right after the label, so the diff of adding it is one line", () => {
    const out = serializeDesignFile("screen", { ...list, actions: [{ id: "sort", kind: "local", label: "Sort", region: "list", localReason: "rows already loaded" }] })
    expect(out.ok).toBe(true)
    if (out.ok) expect(out.text.indexOf('"label"')).toBeLessThan(out.text.indexOf('"region"'))
  })
})
