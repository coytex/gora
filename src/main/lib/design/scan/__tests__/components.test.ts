import { describe, expect, it } from "vitest"
import { extractComponents } from "../components"
import { buildImportGraph } from "../graph"
import { fixtureContext } from "./fixtures"
import { expectGolden } from "./golden"

const run = async (name: string) => {
  const ctx = await fixtureContext(name)
  return { ctx, ...extractComponents(ctx, buildImportGraph(ctx)) }
}
const byName = <C extends { name: string }>(list: C[], name: string): C | undefined => list.find((c) => c.name === name)

describe("extractComponents", () => {
  it("next-app: cva variants, props, no hooks or constants", async () => {
    const { components } = await run("next-app")
    expectGolden("components-next-app", components)
    expect(components.map((c) => c.name)).toEqual(["Button", "Card", "CardHeader", "OrderTable"])
    expect(byName(components, "Button")!.variants).toEqual(["variant:default", "variant:destructive", "variant:outline", "size:sm", "size:md", "size:lg"])
    expect(byName(components, "Button")!.props).toContain("asChild")
    expect(byName(components, "OrderTable")!.props).toEqual(["orders", "onSelect"])
    // Button: order-table, orders/[id]/page, (marketing)/pricing/page
    expect(byName(components, "Button")!.usedBy).toBe(3)
    expect(byName(components, "OrderTable")!.usedBy).toBe(1)
    expect(byName(components, "Card")!.usedBy).toBe(0)
  })

  it("next-pages: memo(forwardRef) default export with union props", async () => {
    const { components } = await run("next-pages")
    expectGolden("components-next-pages", components)
    const card = byName(components, "Card")!
    expect(card.props).toEqual(["title", "tone", "compact"])
    expect(card.variants).toEqual(["tone:plain", "tone:brand", "tone:danger"])
    expect(card.usedBy).toBe(1)
  })

  it("vite-rr: cva badge and a plain component", async () => {
    const { components } = await run("vite-rr")
    expectGolden("components-vite-rr", components)
    expect(byName(components, "Badge")!.variants).toEqual(["tone:neutral", "tone:success", "tone:danger"])
    expect(byName(components, "Sidebar")!.usedBy).toBe(1)
  })

  it("monorepo: ui package, usedBy through the barrel", async () => {
    const { components } = await run("monorepo")
    expectGolden("components-monorepo", components)
    expect(components.map((c) => c.name)).toEqual(["Button", "Tag"])
    // usedBy is per file: the index.ts barrel is plumbing, its three importers (web page, web billing page, admin users) count for both
    expect(byName(components, "Button")!.usedBy).toBe(3)
    expect(byName(components, "Tag")!.usedBy).toBe(3)
    expect(byName(components, "Button")!.variants).toEqual(["variant:solid", "variant:ghost"])
  })

  it("returns nothing without TypeScript", async () => {
    const ctx = await fixtureContext("next-app")
    expect(extractComponents({ ...ctx, ts: null, ast: null }, buildImportGraph(ctx)).components).toEqual([])
  })
})
