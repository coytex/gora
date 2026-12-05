import { describe, it, expect } from "vitest"
import { extractNextRoutes, routeName } from "../routes-next"
import { fixtureContext } from "./fixtures"
import { expectGolden } from "./golden"

const routesOf = (r: ReturnType<typeof extractNextRoutes>) => r.routes.map((x) => x.route)

describe("extractNextRoutes golden", () => {
  it("next-app", async () => {
    const r = extractNextRoutes(await fixtureContext("next-app"))
    expect(routesOf(r)).toEqual(["/", "/dashboard", "/docs/:slug+", "/orders", "/orders/:id", "/orders/:id/edit", "/pricing", "/shop/:category*"])
    expect(r.ignored).toEqual({ parallel: 1, intercepting: 2, layouts: 3, handlers: 1 })
    expect(r.routes.some((x) => x.file.includes("_internal"))).toBe(false)
    expectGolden("routes-next-next-app", r)
  })
  it("next-pages", async () => {
    const r = extractNextRoutes(await fixtureContext("next-pages"))
    expect(routesOf(r)).toEqual(["/", "/about", "/blog", "/blog/:slug", "/docs/:parts+", "/store/:path*"])
    expect(r.ignored.handlers).toBe(1)
    expectGolden("routes-next-next-pages", r)
  })
  it("monorepo: only the Next app", async () => {
    const r = extractNextRoutes(await fixtureContext("monorepo"))
    expect(routesOf(r)).toEqual(["/", "/billing", "/billing/:invoiceId"])
    expect(r.routes.every((x) => x.app === "web" && x.file.startsWith("apps/web/src/app/"))).toBe(true)
    expectGolden("routes-next-monorepo", r)
  })
})

describe("extractNextRoutes extra fixture", () => {
  it("handles groups, nested params, mdx, src dirs and both routers", async () => {
    const r = extractNextRoutes(await fixtureContext("routes-next-extra"))
    const by = (route: string) => r.routes.filter((x) => x.route === route)
    expect(routesOf(r)).toEqual([
      "/", "/cart", "/cart", "/guide", "/legacy", "/legacy/old", "/teams/:teamId/members/:memberId", "/user-settings",
    ])
    expect(by("/guide")[0].file).toBe("src/app/guide/page.mdx")
    expect(by("/legacy")[0].kind).toBe("next-pages")
    expect(by("/").every((x) => x.confidence === "high")).toBe(true)
    // the same URL through two route groups: both emitted, medium
    expect(by("/cart")).toHaveLength(2)
    expect(by("/cart").every((x) => x.confidence === "medium")).toBe(true)
    expect(r.ignored).toEqual({ parallel: 1, intercepting: 0, layouts: 0, handlers: 1 })
    expect(r.routes.some((x) => x.file.includes("_lib") || x.file.includes("stories") || x.file.includes("_app"))).toBe(false)
    expect(r.routes.every((x) => x.screenKey === undefined && x.files === undefined)).toBe(true)
  })
  it("names routes from the last static segment", () => {
    expect(routeName("/")).toBe("Home")
    expect(routeName("/orders")).toBe("Orders")
    expect(routeName("/orders/:id")).toBe("Orders :id")
    expect(routeName("/user-settings")).toBe("User Settings")
    expect(routeName("/:id")).toBe(":id")
  })
  it("sorts and gives stable ids", async () => {
    const a = extractNextRoutes(await fixtureContext("next-app"))
    const b = extractNextRoutes(await fixtureContext("next-app"))
    expect(a.routes.map((x) => x.id)).toEqual(b.routes.map((x) => x.id))
    expect(new Set(a.routes.map((x) => x.id)).size).toBe(a.routes.length)
  })
})
