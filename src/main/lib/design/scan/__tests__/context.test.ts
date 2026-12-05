import { describe, expect, it } from "vitest"
import { join } from "node:path"
import { createScanContext } from "../context"

const fixture = (name: string) => join(__dirname, "..", "__fixtures__", name)

describe("scan context and app detection", () => {
  it("detects a Next app router app with Tailwind 4", async () => {
    const ctx = await createScanContext(fixture("next-app"))
    expect(ctx.apps.map((a) => ({ id: a.id, dir: a.dir, stacks: a.stacks }))).toEqual([{ id: "shop-web", dir: "", stacks: ["next-app", "tailwind4"] }])
    expect(ctx.apps[0]!.next.appDirs).toEqual(["app"])
    expect(ctx.files.some((f) => f.path === "app/orders/[id]/page.tsx")).toBe(true)
    expect(ctx.files.some((f) => f.path.startsWith("node_modules/"))).toBe(false)
    expect(ctx.coverage.truncated).toBe(false)
    expect(ctx.sourceFile("app/page.tsx")).toBeTruthy()
    expect(ctx.resolveImport("app/orders/page.tsx", "@/lib/api")).toBe("lib/api.ts")
  })

  it("detects Next pages, Vite + react-router and a monorepo's apps (the API package is not an app)", async () => {
    expect((await createScanContext(fixture("next-pages"))).apps[0]!.stacks).toEqual(["next-pages"])
    expect((await createScanContext(fixture("vite-rr"))).apps[0]!.stacks).toEqual(["react-router", "tailwind4"])
    const mono = await createScanContext(fixture("monorepo"))
    expect(mono.apps.map((a) => [a.id, a.dir, a.stacks])).toEqual([
      ["admin", "apps/admin", ["react-router", "tailwind4"]],
      ["web", "apps/web", ["next-app", "tailwind4"]],
    ])
    expect(mono.resolveImport("apps/web/src/app/page.tsx", "@acme/ui")).toBe("packages/ui/src/index.ts")
  })

  it("takes the app id from the manifest by dir", async () => {
    const ctx = await createScanContext(fixture("monorepo"), { manifestApps: [{ id: "storefront", dir: "apps/web" }] })
    expect(ctx.apps.find((a) => a.dir === "apps/web")!.id).toBe("storefront")
  })

  it("reports a file budget cut honestly", async () => {
    const ctx = await createScanContext(fixture("next-app"), { budget: { maxFiles: 5 } })
    expect(ctx.coverage.truncated).toBe(true)
    expect(ctx.coverage.filesSkipped).toBeGreaterThan(0)
    expect(ctx.coverage.reasons.join(" ")).toMatch(/not read/)
  })
})
