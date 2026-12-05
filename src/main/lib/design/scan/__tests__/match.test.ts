import { describe, expect, it } from "vitest"
import type { ScanRoute } from "../../../../../shared/design-scan"
import type { DesignScreen } from "../../../../../shared/design"
import { screenFixture } from "../../__tests__/helpers"
import { appOfScreenKey, matchRoutesToScreens } from "../match"

const route = (id: string, over: Partial<ScanRoute> = {}): ScanRoute => ({ id, app: "web", route: "/orders", file: "app/orders/page.tsx", kind: "next-app", confidence: "high", ...over })
const screen = (slug: string, over: Record<string, unknown> = {}) => screenFixture(slug, over) as unknown as DesignScreen

describe("matchRoutesToScreens", () => {
  it("reads the app of a screen key", () => {
    expect(appOfScreenKey("screen:web/orders.list")).toBe("web")
    expect(appOfScreenKey("nope")).toBe("")
  })

  it("matches by file, tolerating ./, backslashes and a missing app dir", () => {
    const m = matchRoutesToScreens([route("r1", { file: "apps/web/app/orders/page.tsx", route: "/other" })], [screen("a", { source: { file: ".\\app\\orders\\page.tsx" } })])
    expect(m.get("r1")).toBe("screen:web/a")
  })

  it("does not match a file that only ends with the same characters", () => {
    const m = matchRoutesToScreens([route("r1", { file: "app/xorders/page.tsx", route: "/zzz" })], [screen("a", { source: { file: "orders/page.tsx" }, route: "/q" })])
    expect(m.size).toBe(0)
  })

  it("matches by app and route shape, parameter names erased", () => {
    const m = matchRoutesToScreens([route("r1", { route: "/orders/:orderId" }), route("r2", { app: "admin", route: "/orders/:id" })], [screen("a", { route: "/orders/:id" })])
    expect(m.get("r1")).toBe("screen:web/a")
    expect(m.has("r2")).toBe(false)
  })

  it("a monorepo with the same relative file in two apps keeps each screen with its own app", () => {
    const routes = [route("a1", { app: "web", file: "apps/web/app/page.tsx", route: "/" }), route("b1", { app: "admin", file: "apps/admin/app/page.tsx", route: "/" })]
    const screens = [screen("home", { source: { file: "app/page.tsx" }, route: "/" }), { ...screen("home", { source: { file: "app/page.tsx" }, route: "/" }), key: "screen:admin/home" }]
    const m = matchRoutesToScreens(routes, screens as never)
    expect(m.get("a1")).toBe("screen:web/home")
    expect(m.get("b1")).toBe("screen:admin/home")
  })

  it("a design that names its app differently still matches by file as the last resort", () => {
    const m = matchRoutesToScreens([route("r1", { app: "shop-web", file: "app/orders/page.tsx", route: "/zzz" })], [screen("a", { source: { file: "app/orders/page.tsx" }, route: "/q" })])
    expect(m.get("r1")).toBe("screen:web/a")
  })

  it("is one to one, file matches win, ties go to the lower route id", () => {
    const s = [screen("a", { route: "/orders", source: { file: "app/orders/page.tsx" } })]
    const m = matchRoutesToScreens([route("r1", { file: "x/page.tsx" }), route("r2")], s)
    expect(m.get("r2")).toBe("screen:web/a")
    expect(m.has("r1")).toBe(false)
    const tie = matchRoutesToScreens([route("r9", { file: "a.tsx" }), route("r3", { file: "b.tsx" })], [screen("a")])
    expect([...tie.keys()]).toEqual(["r3"])
  })
})
