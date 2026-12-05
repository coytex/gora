import { describe, expect, it } from "vitest"
import { extractReactRouterRoutes } from "../routes-rr"
import { expectGolden } from "./golden"
import { fixtureContext } from "./fixtures"

const brief = (r: { route: string; file: string; confidence: string }) => `${r.route} ${r.file} ${r.confidence}`

describe("react-router routes", () => {
  it("vite-rr fixture", async () => {
    const ctx = await fixtureContext("vite-rr")
    const { routes } = extractReactRouterRoutes(ctx)
    expect(routes.map((r) => r.route)).toEqual(["/", "/*", "/help", "/help/faq", "/legacy", "/login", "/products", "/products/:productId", "/reports", "/settings", "/settings/profile"])
    expectGolden("routes-rr-vite", routes)
  })

  it("monorepo admin app (v7 routes.ts)", async () => {
    const ctx = await fixtureContext("monorepo")
    const { routes } = extractReactRouterRoutes(ctx)
    expect(routes.every((r) => r.app === "admin" && r.file.startsWith("apps/admin/app/routes/"))).toBe(true)
    expect(routes.map((r) => r.route).sort()).toEqual(["/", "/reports", "/reports/:reportId", "/settings/billing", "/settings/profile", "/users", "/users/:userId"])
    expectGolden("routes-rr-admin", routes)
  })

  describe("extra fixture", () => {
    it("reads elements, imported arrays, namespaces, lazy bodies, unresolved components, cycles", async () => {
      const ctx = await fixtureContext("routes-rr-extra")
      const { routes } = extractReactRouterRoutes(ctx)
      const main = routes.filter((r) => r.app === "rr-extra-main").map(brief)
      expect(main).toEqual([
        "/ apps/main/src/pages/home.tsx high",
        "/app apps/main/src/pages/all.tsx high",
        "/app/ext apps/main/src/routes/table.tsx low",
        "/app/ghost apps/main/src/routes/table.tsx low",
        "/app/inline apps/main/src/routes/table.tsx low",
        "/app/lazy apps/main/src/pages/lazy-page.tsx high",
        "/app/loop/a/b apps/main/src/routes/cycle-b.ts low",
        "/contact-us apps/main/src/pages/contact.tsx high",
      ])
      expect(routes.find((r) => r.route === "/app/lazy")!.name).toBe("Lazy")
      expect(routes.every((r) => r.kind === "react-router" && r.screenKey === undefined && r.files === undefined)).toBe(true)
    })

    it("warns once for flatRoutes and emits nothing for it", async () => {
      const ctx = await fixtureContext("routes-rr-extra")
      const { routes } = extractReactRouterRoutes(ctx)
      expect(routes.some((r) => r.app === "rr-extra-flat")).toBe(false)
      expect(ctx.coverage.reasons.filter((m) => /flatRoutes/.test(m))).toHaveLength(1)
    })
  })

  it("returns nothing and warns once without TypeScript", async () => {
    const ctx = await fixtureContext("vite-rr")
    const warnings: string[] = []
    const res = extractReactRouterRoutes({ ...ctx, ts: null, ast: null, warn: (m) => warnings.push(m) })
    expect(res.routes).toEqual([])
    expect(warnings).toHaveLength(1)
  })

  it("ignores apps without react-router", async () => {
    expect(extractReactRouterRoutes(await fixtureContext("next-app")).routes).toEqual([])
  })

  it("does not turn resource routes (no component) or redirect-only routes into screens, and counts them", async () => {
    const res = extractReactRouterRoutes(await fixtureContext("routes-rr-resource"))
    // api.ping has only a loader, logout only an action: endpoints, not screens; named.tsx exports Component: a screen
    expect(res.routes.map((r) => r.route).sort()).toEqual(["/", "/about", "/components-only"])
    // <Navigate /> routes in the JSX tree only redirect
    expect(res.ignored).toEqual({ handlers: 2, redirects: 2 })
    expect(res.routes.every((r) => r.confidence === "high")).toBe(true)
  })

  describe("review fixes", () => {
    it("follows barrel re-exports to the defining file, falls back to the barrel at medium confidence", async () => {
      const { routes } = extractReactRouterRoutes(await fixtureContext("routes-rr-fix-barrel"))
      expect(routes.map(brief)).toEqual([
        "/ src/pages/Dashboard.tsx high",
        "/ghost src/broken.ts medium",
        "/settings src/pages/Settings.tsx high",
        "/star src/pages/more.tsx high",
      ])
    })

    it("looks through project wrapper components to the innermost screen", async () => {
      const { routes } = extractReactRouterRoutes(await fixtureContext("routes-rr-fix-wrapper"))
      expect(routes.map(brief)).toEqual([
        "/admin src/pages/Admin.tsx high",
        "/guard-only src/RequireAuth.tsx high",
        "/plain src/pages/Profile.tsx high",
        "/profile src/pages/Profile.tsx high",
      ])
    })

    it("puts a nested <Routes> under its splat parent and drops the splat leaf", async () => {
      const { routes } = extractReactRouterRoutes(await fixtureContext("routes-rr-fix-nested"))
      expect(routes.map(brief)).toEqual([
        "/ src/pages/Home.tsx high",
        "/area/one src/pages/Stats.tsx high",
        "/area/two src/pages/Stats.tsx high",
        "/dashboard/stats src/pages/Stats.tsx high",
      ])
    })
  })
})
