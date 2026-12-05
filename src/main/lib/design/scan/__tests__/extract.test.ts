import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { DESIGN_LIMITS, serializeDesignFile, type DesignModel } from "../../../../../shared/design"
import type { ScanBinding, ScanComponent, ScanRoute, ScanToken } from "../../../../../shared/design-scan"
import { cleanupRoots, brandFixture, screenFixture, tempRoot } from "../../__tests__/helpers"
import { readDesignModel } from "../../store"
import { applyAdoption, planExtract, type ExtractInput } from "../extract"

cleanupRoots()

const route = (r: string, file: string, extra: Partial<ScanRoute> = {}): ScanRoute =>
  ({ id: `r-${r}`, app: "web", route: r, file, kind: "next-app", confidence: "high", ...extra })
const tok = (name: string, values: ScanToken["values"], file = "app/globals.css", line = 1): ScanToken => ({ id: `t-${name}-${file}`, name, values, source: { file, line } })
const comp = (name: string, file: string, extra: Partial<ScanComponent> = {}): ScanComponent => ({ id: `c-${name}-${file}`, name, file, usedBy: 1, ...extra })
const bind = (screen: string, endpoint: string, extra: Partial<ScanBinding> = {}): ScanBinding => ({ id: `b-${endpoint}`, screen, endpoint, file: "x.tsx", line: 1, matched: 1, unmatched: 0, ...extra })

const emptyModel = (): DesignModel => ({ brand: null, components: [], screens: [], journeys: [] })
const input = (facts: Partial<ExtractInput["facts"]>, extra: Partial<ExtractInput> = {}): ExtractInput => ({
  facts: { routes: [], tokens: [], components: [], bindings: [], ...facts },
  model: emptyModel(), stages: { brand: "none", ux: "none" }, options: {}, ...extra,
})
const kinds = { brand: "brand", component: "component", screen: "screen" } as const
const allSerialize = (plan: ReturnType<typeof planExtract>) => {
  expect(plan.drafts.length).toBeGreaterThan(0)
  for (const d of plan.drafts) expect(serializeDesignFile(kinds[d.kind], d.value).ok, d.key).toBe(true)
}
const brandTokens = (plan: ReturnType<typeof planExtract>) => plan.drafts.find((d) => d.kind === "brand")!.value.tokens as Record<string, unknown>[]
const byKey = (list: Record<string, unknown>[]) => Object.fromEntries(list.map((t) => [t.key as string, t]))
const colorTokens = [
  tok("--color-primary", { default: "#0034ff" }),
  tok("--color-background", { default: "#ffffff", dark: "#000000" }),
]
const STATIC_NOTE = "в коде нет тёмной темы: то же значение"

describe("screens", () => {
  it("drafts a screen per route with no invented states", () => {
    const plan = planExtract(input({ routes: [route("/orders", "app/orders/page.tsx", { name: "Orders" }), route("/orders/:id", "app/orders/[id]/page.tsx")] }))
    expect(plan.drafts.map((d) => d.key)).toEqual(["screen:web/orders", "screen:web/orders.id"])
    expect(plan.drafts[0]!.value).toEqual({
      key: "screen:web/orders", name: "Orders", route: "/orders",
      purpose: "Найден в коде: app/orders/page.tsx. Черновик: опишите назначение экрана.",
      regions: [], states: [], data: [], actions: [], source: { file: "app/orders/page.tsx" },
    })
    expect(plan.found.screens.items).toHaveLength(2)
    expect(plan.found.screens.items[0]).toMatchObject({ status: "found", exists: false, source: { file: "app/orders/page.tsx" } })
    allSerialize(plan)
  })

  it("skips low confidence and matched routes, and routes already in a screen file", () => {
    const model: DesignModel = { ...emptyModel(), screens: [{ ...screenFixture("orders"), source: { file: "app/orders/page.tsx" } } as never] }
    const plan = planExtract(input({
      routes: [route("/a", "a.tsx", { confidence: "low" }), route("/b", "b.tsx", { screenKey: "screen:web/b" }), route("/orders", "app/orders/page.tsx")],
    }, { model }))
    expect(plan.drafts).toEqual([])
    expect(plan.skipped).toEqual([{ key: "screen:web/orders", reason: "exists" }])
    expect(plan.found.screens.items.map((i) => [i.key, i.exists])).toEqual([["screen:web/b", true], ["screen:web/orders", true]])
  })

  it("suffixes a key taken by an existing screen or an earlier draft", () => {
    const model: DesignModel = { ...emptyModel(), screens: [screenFixture("orders") as never] }
    const plan = planExtract(input({ routes: [route("/orders", "app/orders/page.tsx"), route("/orders/", "pages/orders.tsx"), route("/Orders", "x/orders.tsx")] }, { model }))
    expect(plan.drafts.map((d) => d.key)).toEqual(["screen:web/orders-2", "screen:web/orders-3", "screen:web/orders-4"])
    allSerialize(plan)
  })

  it("takes data and actions only from bindings matched exactly once", () => {
    const k = "screen:web/orders"
    const plan = planExtract(input({
      routes: [route("/orders", "app/orders/page.tsx")],
      bindings: [
        bind(k, "endpoint:GET /api/orders"),
        bind(k, "endpoint:GET /api/orders/{}/items"),
        bind(k, "endpoint:GET /api/v1/orders/{}"),
        bind(k, "endpoint:POST /api/orders/{}/cancel"),
        bind(k, "endpoint:DELETE /api/orders/{}"),
        bind(k, "endpoint:GET /api/ghost", { matched: 0, unmatched: 1 }),
        bind(k, "endpoint:POST /api/ambiguous", { matched: 2 }),
        bind(k, "endpoint:GET /api/orders"),
        bind("screen:web/other", "endpoint:GET /api/other"),
      ],
    }))
    const v = plan.drafts[0]!.value
    expect(v.data).toEqual([
      { id: "orders", reads: "endpoint:GET /api/orders" },
      { id: "items", reads: "endpoint:GET /api/orders/{}/items" },
      { id: "orders-2", reads: "endpoint:GET /api/v1/orders/{}" },
    ])
    expect(v.actions).toEqual([
      { id: "post-cancel", kind: "mutate", calls: "endpoint:POST /api/orders/{}/cancel" },
      { id: "delete-orders", kind: "mutate", calls: "endpoint:DELETE /api/orders/{}" },
    ])
    allSerialize(plan)
  })

  it("uses the matched screen key of a route's bindings and a read fallback id", () => {
    const plan = planExtract(input({
      routes: [route("/", "app/page.tsx"), route("/x", "app/x/page.tsx", { screenKey: "screen:web/old" }), route("/y", "app/y/page.tsx")],
      bindings: [bind("screen:web/home", "endpoint:GET /api/{}"), bind("screen:web/old", "endpoint:GET /api/old")],
    }))
    expect(plan.drafts.map((d) => d.key)).toEqual(["screen:web/home", "screen:web/y"])
    expect(plan.drafts[0]!.value.data).toEqual([{ id: "read", reads: "endpoint:GET /api/{}" }])
    expect(plan.drafts[1]!.value.data).toEqual([])
  })

  it("approved ux skips every screen; prefix is on a segment boundary; only and limit work", () => {
    const routes = [route("/orders", "a.tsx"), route("/orders/:id", "b.tsx"), route("/orders-archive", "c.tsx"), route("/x", "d.tsx")]
    const approved = planExtract(input({ routes }, { stages: { brand: "none", ux: "approved" } }))
    expect(approved.drafts).toEqual([])
    expect(approved.skipped.map((s) => s.reason)).toEqual(Array(4).fill("screens are approved: unapprove them in the tab before adopting"))
    const pre = planExtract(input({ routes }, { options: { prefix: "/orders" } }))
    expect(pre.drafts.map((d) => d.key)).toEqual(["screen:web/orders", "screen:web/orders.id"])
    expect(pre.found.screens.items).toHaveLength(2)
    const lim = planExtract(input({ routes }, { options: { limit: 1 } }))
    expect(lim.drafts).toHaveLength(1)
    expect(lim.skipped.filter((s) => s.reason === "limit reached")).toHaveLength(3)
    expect(lim.found.screens.items).toHaveLength(4)
    const only = planExtract(input({ routes, components: [comp("Button", "b.tsx")] }, { options: { only: ["components"] } }))
    expect(only.drafts.map((d) => d.kind)).toEqual(["component"])
    expect(only.found.screens.items).toEqual([])
  })

  it("caps found at 200 with a more count", () => {
    const routes = Array.from({ length: 230 }, (_, i) => route(`/p${i}`, `p${i}.tsx`))
    const plan = planExtract(input({ routes }))
    expect(plan.found.screens.items).toHaveLength(200)
    expect(plan.found.screens.more).toBe(30)
    expect(plan.drafts).toHaveLength(230)
  })
})

describe("tokens", () => {
  it("maps names, types and themes exactly", () => {
    const plan = planExtract(input({
      tokens: [
        tok("--color-primary", { default: "#0034ff" }),
        tok("--color-background", { light: "#fff", dark: "#000" }),
        tok("--font-sans", { default: "Inter, sans-serif" }),
        tok("--radius", { default: "8px" }),
        tok("--radius-lg", { default: "12px" }),
        tok("--spacing", { default: "4px" }),
        tok("--space-4", { default: "16px" }),
        tok("--gutter", { default: "24px" }),
        tok("--text-xl", { default: "20px" }),
        tok("--font-size-sm", { default: "14px" }),
        tok("--shadow-md", { default: "0 1px 3px #0002" }),
        tok("--border", { default: "0 0% 100%" }),
        tok("--header-height", { default: "64px" }),
        tok("--text-xl--line-height", { default: "1.4" }),
        tok("theme.extend.colors.brand.500", { default: "#112233" }),
        tok("theme.extend.borderRadius.DEFAULT", { default: "4px" }),
        tok("theme.extend.fontFamily.mono", { default: "ui-monospace" }),
        tok("theme.extend.fontSize.huge", { default: "48px" }),
        tok("theme.extend.spacing.18", { default: "4.5rem" }),
        tok("theme.extend.screens.sm", { default: "640px" }),
      ],
    }))
    const brand = plan.drafts.find((d) => d.kind === "brand")!
    const t = byKey(brand.value.tokens as Record<string, unknown>[])
    expect(t["token:color.primary"]).toEqual({ key: "token:color.primary", type: "color", role: "accent", themes: { light: "#0034ff", dark: "#0034ff" }, note: STATIC_NOTE })
    expect(t["token:color.background"]).toEqual({ key: "token:color.background", type: "color", role: "background", themes: { light: "#ffffff", dark: "#000000" } })
    expect(t["token:font.sans"]).toEqual({ key: "token:font.sans", type: "font", value: "Inter, sans-serif" })
    // the plain --radius and the tailwind DEFAULT are the same key: the first by file wins
    expect(t["token:radius.base"]).toMatchObject({ type: "radius" })
    expect(t["token:radius.lg"]).toMatchObject({ type: "radius", value: "12px" })
    expect(t["token:space.base"]).toMatchObject({ type: "spacing", value: "4px" })
    expect(t["token:space.4"]).toMatchObject({ type: "spacing", value: "16px" })
    expect(t["token:space.gutter"]).toMatchObject({ type: "spacing", value: "24px" })
    expect(t["token:size.xl"]).toMatchObject({ type: "size", value: "20px" })
    expect(t["token:size.sm"]).toMatchObject({ type: "size", value: "14px" })
    expect(t["token:shadow.md"]).toMatchObject({ type: "shadow" })
    expect(t["token:color.border"]).toEqual({ key: "token:color.border", type: "color", role: "border", themes: { light: "#ffffff", dark: "#ffffff" }, note: STATIC_NOTE })
    expect(t["token:color.brand-500"]).toMatchObject({ type: "color", themes: { light: "#112233" } })
    expect(t["token:font.mono"]).toMatchObject({ type: "font", value: "ui-monospace" })
    expect(t["token:size.huge"]).toMatchObject({ type: "size", value: "48px" })
    expect(t["token:space.18"]).toMatchObject({ type: "spacing", value: "4.5rem" })
    expect(plan.unmapped.map((u) => u.name).sort()).toEqual(["--header-height", "--text-xl--line-height", "theme.extend.screens.sm"])
    expect(plan.skipped).toEqual([{ key: "token:radius.base", reason: "duplicate" }])
    expect(plan.stopAndAsk).toBeUndefined()
    allSerialize(plan)
    expect(brand.summary).toBe("Бренд из кода: 16 токенов; суть и тон не описаны")
    expect(brand.value).toMatchObject({ key: "brand", essence: "", tone: "", prohibitions: [], typeScale: [], radii: [], rules: [] })
  })

  it("gives each role to one token only, first by name", () => {
    const plan = planExtract(input({ tokens: [tok("--color-brand", { default: "#111111" }), tok("--color-primary", { default: "#222222" }), tok("--color-accent", { default: "#333333" })] }))
    expect(brandTokens(plan).map((x) => [x.key, x.role])).toEqual([
      ["token:color.accent", "accent"], ["token:color.brand", undefined], ["token:color.primary", undefined],
    ])
  })

  it("resolves var() chains through scanned tokens, and skips values that are not literal", () => {
    const plan = planExtract(input({
      tokens: [
        tok("--background", { default: "0 0% 100%", dark: "0 0% 0%" }),
        tok("--color-background", { default: "hsl(var(--background))" }),
        tok("--color-a", { default: "var(--b)" }),
        tok("--b", { default: "var(--c)" }),
        tok("--c", { default: "#abcdef" }),
        tok("--color-mix", { default: "color-mix(in srgb, red, blue)" }),
        tok("--color-cur", { default: "currentColor" }),
        tok("--color-missing", { default: "var(--nope)" }),
        tok("--color-fallback", { default: "var(--nope, #123456)" }),
        tok("--color-loop", { default: "var(--color-loop)" }),
      ],
    }))
    const t = byKey(brandTokens(plan))
    expect(t["token:color.background"]).toMatchObject({ themes: { light: "#ffffff", dark: "#000000" } })
    expect(t["token:color.background"]).not.toHaveProperty("note")
    expect(t["token:color.a"]).toMatchObject({ themes: { light: "#abcdef", dark: "#abcdef" } })
    expect(t["token:color.fallback"]).toMatchObject({ themes: { light: "#123456" } })
    expect(plan.skipped).toEqual(expect.arrayContaining([
      { key: "token:color.mix", reason: "value is not a literal colour: color-mix(in srgb, red, blue)" },
      { key: "token:color.cur", reason: "value is not a literal colour: currentColor" },
      { key: "token:color.missing", reason: "value is not a literal colour: var(--nope)" },
      { key: "token:color.loop", reason: "value is not a literal colour: var(--color-loop)" },
    ]))
    // --background and --c hold colours by value, so they are tokens too
    expect(t["token:color.c"]).toMatchObject({ themes: { light: "#abcdef" } })
    allSerialize(plan)
  })

  it("keeps alpha as hex8 and stops after 5 hops", () => {
    const plan = planExtract(input({
      tokens: [
        tok("--color-glass", { default: "rgb(0 0 0 / 50%)" }),
        tok("--color-h0", { default: "var(--h1)" }), tok("--h1", { default: "var(--h2)" }), tok("--h2", { default: "var(--h3)" }),
        tok("--h3", { default: "var(--h4)" }), tok("--h4", { default: "var(--h5)" }), tok("--h5", { default: "var(--h6)" }), tok("--h6", { default: "#010203" }),
      ],
    }))
    const t = byKey(brandTokens(plan))
    expect(t["token:color.glass"]).toMatchObject({ themes: { light: "#00000080" } })
    expect(t["token:color.h0"]).toBeUndefined()
    expect(plan.skipped.find((s) => s.key === "token:color.h0")?.reason).toBe("value is not a literal colour: var(--h1)")
  })

  it("dedupes by key, first by file then name", () => {
    const plan = planExtract(input({
      tokens: [tok("--color-primary", { default: "#222222" }, "z/b.css"), tok("--color-primary", { default: "#111111" }, "a/a.css"), tok("theme.extend.colors.primary", { default: "#333333" }, "tailwind.config.ts")],
    }))
    expect((brandTokens(plan) as { themes: { light: string } }[]).map((t) => t.themes.light)).toEqual(["#111111"])
    expect(plan.skipped.filter((s) => s.reason === "duplicate")).toHaveLength(2)
    expect(plan.found.tokens.items).toHaveLength(1)
  })

  it("stops and asks when no colour can be extracted and the design has no brand colours", () => {
    const plan = planExtract(input({ tokens: [tok("--radius", { default: "8px" }), tok("--color-x", { default: "var(--nope)" })] }))
    expect(plan.stopAndAsk?.reason).toBe("no brand colours can be extracted from the code")
    expect(plan.stopAndAsk?.question).toMatch(/Ask the owner/)
    expect(plan.stopAndAsk?.question).toMatch(/Do not invent/)
    expect(planExtract(input({})).stopAndAsk).toBeDefined()
    // not asked when tokens are out of scope
    expect(planExtract(input({}, { options: { only: ["screens"] } })).stopAndAsk).toBeUndefined()
  })

  it("does not stop and ask when the design already has brand colours", () => {
    const brand = brandFixture()
    const plan = planExtract(input({ tokens: [tok("--radius", { default: "8px" })] }, { model: { ...emptyModel(), brand: brand as never }, stages: { brand: "proposed", ux: "none" } }))
    expect(plan.stopAndAsk).toBeUndefined()
    expect((plan.drafts[0]!.value.tokens as unknown[]).length).toBe(brand.tokens.length + 1)
  })

  it("appends only new tokens to a proposed brand and leaves everything else alone", () => {
    const brand = { ...brandFixture(), essence: "Calm tool" }
    const model = { ...emptyModel(), brand: brand as never }
    const plan = planExtract(input({
      tokens: [tok("--color-accent", { default: "#ff0000" }), tok("--color-fresh", { default: "#00ff00" }), tok("--color-primary", { default: "#0000ff" })],
    }, { model, stages: { brand: "proposed", ux: "none" } }))
    expect(plan.skipped).toEqual([{ key: "token:color.accent", reason: "exists" }])
    expect(plan.drafts[0]!.value).toEqual({
      ...brand,
      tokens: [
        ...brand.tokens,
        { key: "token:color.fresh", type: "color", themes: { light: "#00ff00", dark: "#00ff00" }, note: STATIC_NOTE },
        // the accent role is already used by token:color.accent, so primary gets none
        { key: "token:color.primary", type: "color", themes: { light: "#0000ff", dark: "#0000ff" }, note: STATIC_NOTE },
      ],
    })
    allSerialize(plan)
    expect(planExtract(input({ tokens: [tok("--color-accent", { default: "#ff0000" })] }, { model, stages: { brand: "proposed", ux: "none" } })).drafts).toEqual([])
  })

  it("approved brand skips every token and every component", () => {
    const plan = planExtract(input({ tokens: colorTokens, components: [comp("Button", "b.tsx")] }, { model: { ...emptyModel(), brand: brandFixture() as never }, stages: { brand: "approved", ux: "none" } }))
    expect(plan.drafts).toEqual([])
    expect(plan.skipped).toEqual([
      { key: "token:color.background", reason: "brand is approved: unapprove it in the tab before adopting" },
      { key: "token:color.primary", reason: "brand is approved: unapprove it in the tab before adopting" },
      { key: "component:button", reason: "brand is approved (components are part of the brand stage)" },
    ])
    expect(plan.stopAndAsk).toBeUndefined()
  })

  it("a prefix that narrows the run never turns into a stop-and-ask while the code has colours", () => {
    const tokens = [tok("--color-accent", { default: "#0034ff" }), tok("--spacing-4", { default: "16px" })]
    const routes = [route("/settings/profile", "app/settings/profile/page.tsx")]
    // a route prefix: tokens are out of the run
    const byRoute = planExtract(input({ tokens, routes }, { options: { prefix: "/settings" } }))
    expect(byRoute.stopAndAsk).toBeUndefined()
    expect(byRoute.drafts.map((d) => d.kind)).toEqual(["screen"])
    // a token prefix that excludes every colour: the colours exist, so there is nothing to ask
    expect(planExtract(input({ tokens }, { options: { prefix: "space" } })).stopAndAsk).toBeUndefined()
    // and with no colour anywhere the question is still asked
    expect(planExtract(input({ tokens: [tok("--spacing-4", { default: "16px" })] })).stopAndAsk).toBeDefined()
  })

  it("filters by design key prefix", () => {
    const tokens = [tok("--color-brand-500", { default: "#111111" }), tok("--color-gray", { default: "#222222" }), tok("--radius", { default: "8px" })]
    for (const prefix of ["color", "token:color", "color.brand"]) {
      const plan = planExtract(input({ tokens }, { options: { prefix } }))
      const keys = brandTokens(plan).map((t) => t.key)
      expect(keys, prefix).toEqual(prefix === "color.brand" ? ["token:color.brand-500"] : ["token:color.brand-500", "token:color.gray"])
    }
  })

  it("respects the token limit", () => {
    const plan = planExtract(input({ tokens: colorTokens }, { options: { limit: 1 } }))
    expect(plan.drafts[0]!.value.tokens).toHaveLength(1)
    expect(plan.skipped).toHaveLength(1)
    expect(plan.skipped[0]!.reason).toBe("limit reached")
    expect(DESIGN_LIMITS.tokens).toBeGreaterThan(1)
  })
})

describe("components", () => {
  it("drafts components with variant values", () => {
    const plan = planExtract(input({
      tokens: colorTokens,
      components: [
        comp("OrderTable", "components/order-table.tsx"),
        comp("Button", "components/ui/button.tsx", { variants: ["variant:default", "variant:Outline", "size:sm", "size:default", "ghost"] }),
        comp("Button", "components/zother/button.tsx"),
      ],
    }))
    const comps = plan.drafts.filter((d) => d.kind === "component")
    expect(comps.map((d) => d.key)).toEqual(["component:order-table", "component:button"])
    expect(comps[1]!.value).toEqual({
      key: "component:button", name: "Button",
      purpose: "Найден в коде: components/ui/button.tsx. Черновик: опишите назначение компонента.",
      variants: ["default", "outline", "sm", "ghost"], states: [], source: { file: "components/ui/button.tsx" },
    })
    expect(comps[0]!.value).not.toHaveProperty("variants")
    expect(plan.skipped).toEqual([{ key: "component:button", reason: "duplicate name" }])
    allSerialize(plan)
  })

  it("skips existing components and filters by file or key prefix", () => {
    const model: DesignModel = { ...emptyModel(), components: [{ key: "component:button", purpose: "x", states: [] } as never] }
    const components = [comp("Button", "components/ui/button.tsx"), comp("Card", "components/ui/card.tsx"), comp("Nav", "app/nav.tsx")]
    const plan = planExtract(input({ components }, { model, options: { only: ["components"] } }))
    expect(plan.drafts.map((d) => d.key)).toEqual(["component:nav", "component:card"])
    expect(plan.skipped).toEqual([{ key: "component:button", reason: "exists" }])
    expect(plan.found.components.items.map((i) => [i.key, i.exists])).toEqual([["component:nav", false], ["component:button", true], ["component:card", false]])
    expect(planExtract(input({ components }, { options: { only: ["components"], prefix: "components/ui" } })).drafts).toHaveLength(2)
    expect(planExtract(input({ components }, { options: { only: ["components"], prefix: "component:na" } })).drafts.map((d) => d.key)).toEqual(["component:nav"])
  })
})

describe("applyAdoption", () => {
  const full = (): ExtractInput["facts"] => ({
    routes: [route("/orders", "app/orders/page.tsx")],
    tokens: colorTokens,
    components: [comp("Button", "components/button.tsx")],
    bindings: [bind("screen:web/orders", "endpoint:GET /api/orders")],
  })
  const read = (root: string, rel: string) => readFileSync(join(root, ".gora/design", rel), "utf8")
  const FILES = ["brand.json", "components/button.json", "screens/web/orders.json"]

  it("writes drafts once, then nothing: plan and apply twice", async () => {
    const root = tempRoot()
    const loaded0 = await readDesignModel(root)
    const plan = planExtract(input(full(), { model: loaded0 }))
    expect(plan.drafts.map((d) => d.key)).toEqual(["brand", "component:button", "screen:web/orders"])
    const r1 = await applyAdoption(root, plan, loaded0)
    expect(r1.skipped).toEqual([])
    expect(r1.written.map((w) => w.path)).toEqual([".gora/design/brand.json", ".gora/design/components/button.json", ".gora/design/screens/web/orders.json"])
    const files = FILES.map((f) => read(root, f))

    // the same stale plan again
    const loaded1 = await readDesignModel(root)
    expect(loaded1.gaps).toEqual([])
    expect(loaded1.screens).toHaveLength(1)
    expect(loaded1.components).toHaveLength(1)
    expect(loaded1.brand?.tokens).toHaveLength(2)
    const r2 = await applyAdoption(root, plan, loaded1)
    expect(r2.written).toEqual([])
    expect(r2.skipped).toEqual(plan.drafts.map((d) => ({ key: d.key, reason: "exists" })))

    // a fresh plan against the new model
    const plan2 = planExtract(input(full(), { model: loaded1 }))
    expect(plan2.drafts).toEqual([])
    expect(plan2.skipped.every((s) => s.reason === "exists")).toBe(true)
    const r3 = await applyAdoption(root, plan2, loaded1)
    expect(r3.written).toEqual([])
    expect(FILES.map((f) => read(root, f))).toEqual(files)
  })

  it("never overwrites an existing screen file with different content", async () => {
    const root = tempRoot()
    const first = await readDesignModel(root)
    const plan = planExtract(input(full(), { model: first, options: { only: ["screens"] } }))
    mkdirSync(join(root, ".gora/design/screens/web"), { recursive: true })
    const mine = JSON.stringify({ key: "screen:web/orders", route: "/orders", purpose: "Mine", regions: [], states: [], data: [], actions: [] }, null, 2)
    writeFileSync(join(root, ".gora/design/screens/web/orders.json"), mine)
    const r = await applyAdoption(root, plan, first) // stale loaded: the file appeared after the read
    expect(r.written).toEqual([])
    expect(r.skipped).toEqual([{ key: "screen:web/orders", reason: "exists" }])
    expect(read(root, "screens/web/orders.json")).toBe(mine)
  })

  it("refuses a draft that is not its own kind and a draft that fails serialization", async () => {
    const root = tempRoot()
    const loaded = await readDesignModel(root)
    const plan = planExtract(input({}))
    plan.drafts.push(
      { kind: "screen", key: "journey:evil", value: {}, summary: "" },
      { kind: "screen", key: "screen:web/bad", value: { key: "screen:web/bad", route: "no-slash", purpose: "", regions: [], states: [], data: [], actions: [] }, summary: "" },
    )
    const r = await applyAdoption(root, plan, loaded)
    expect(r.written).toEqual([])
    expect(r.skipped[0]).toEqual({ key: "journey:evil", reason: "not a draft this plan may write" })
    expect(r.skipped[1]!.key).toBe("screen:web/bad")
    expect(r.skipped[1]!.reason).toMatch(/route/)
  })

  it("appends tokens to an existing brand file and refuses a changed brand", async () => {
    const root = tempRoot()
    const seed = planExtract(input({ tokens: colorTokens }))
    await applyAdoption(root, seed, await readDesignModel(root))
    const loaded = await readDesignModel(root)
    const more = planExtract(input({ tokens: [...colorTokens, tok("--radius", { default: "8px" })] }, { model: loaded, stages: { brand: "proposed", ux: "none" } }))
    expect(more.drafts[0]!.summary).toBe("Бренд: добавлено токенов из кода: 1")
    const changed = { ...loaded, brand: { ...loaded.brand!, essence: "edited by the owner" } }
    const refused = await applyAdoption(root, more, changed)
    expect(refused.skipped).toEqual([{ key: "brand", reason: "brand changed since the plan" }])
    const ok = await applyAdoption(root, more, loaded)
    expect(ok.written).toHaveLength(1)
    expect((await readDesignModel(root)).brand?.tokens).toHaveLength(3)
  })
})
