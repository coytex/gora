import { describe, expect, it } from "vitest"
import { buildImportGraph } from "../graph"
import { detectStates, stripComments } from "../states"
import type { ScanRoute } from "../../../../../shared/design-scan"
import type { ScanContext } from "../types"
import { expectGolden } from "./golden"
import { fixtureContext } from "./fixtures"

const route = (file: string, kind: ScanRoute["kind"], confidence: ScanRoute["confidence"] = "high"): ScanRoute => ({
  id: `route:${file}`, app: "app", route: "/" + file, file, kind, confidence,
})
const pagesOf = (ctx: ScanContext, re: RegExp, kind: ScanRoute["kind"]) => ctx.files.filter((f) => re.test(f.path)).map((f) => route(f.path, kind))
const run = (ctx: ScanContext, routes: ScanRoute[]) => detectStates(ctx, buildImportGraph(ctx), routes)
const byFile = (out: ReturnType<typeof run>) => Object.fromEntries(Object.entries(out).map(([k, v]) => [k.replace(/^route:/, ""), v]))

describe("state hints", () => {
  it("next-app", async () => {
    const ctx = await fixtureContext("next-app")
    const routes = pagesOf(ctx, /^app\/(?!_internal|@|api|feed).*page\.tsx$/, "next-app")
    const out = byFile(run(ctx, routes))
    expect(out["app/orders/page.tsx"]).toEqual({
      loading: { found: true, file: "app/orders/loading.tsx", line: 1 },
      empty: { found: true, file: "app/orders/page.tsx", line: 6 },
      error: { found: true, file: "app/orders/error.tsx", line: 1 },
    })
    for (const f of ["app/page.tsx", "app/(marketing)/pricing/page.tsx"]) {
      expect(out[f]).toEqual({ loading: { found: false }, empty: { found: false }, error: { found: false } })
    }
    expectGolden("states-next-app", out)
  })

  it("next-pages", async () => {
    const ctx = await fixtureContext("next-pages")
    const out = byFile(run(ctx, pagesOf(ctx, /^pages\/(?!_|404|api).*\.tsx$/, "next-pages")))
    expect(out["pages/index.tsx"]!.empty).toEqual({ found: true, file: "pages/index.tsx", line: 10 })
    expectGolden("states-next-pages", out)
  })

  it("vite-rr", async () => {
    const ctx = await fixtureContext("vite-rr")
    const out = byFile(run(ctx, pagesOf(ctx, /^src\/pages\/.*\.tsx$/, "react-router")))
    expect(out["src/pages/dashboard.tsx"]!.loading).toEqual({ found: true, file: "src/pages/dashboard.tsx", line: 7 })
    expectGolden("states-vite-rr", out)
  })

  describe("extra fixture", () => {
    it("ancestor loading file, hop depth, comments, type names, low confidence", async () => {
      const ctx = await fixtureContext("states-extra")
      const out = byFile(run(ctx, [
        route("app/dash/inner/page.tsx", "next-app"),
        route("app/plain/page.tsx", "next-app"),
        route("app/two/page.tsx", "next-app"),
        route("app/low/page.tsx", "next-app", "low"),
      ]))
      // loading.tsx of an ancestor directory applies to the nested route
      expect(out["app/dash/inner/page.tsx"]!.loading).toEqual({ found: true, file: "app/dash/loading.tsx", line: 1 })
      // a comment with isLoading/hasError/"No rows found" and a type named ErrorKind do not count
      expect(out["app/plain/page.tsx"]).toEqual({ loading: { found: false }, empty: { found: false }, error: { found: false } })
      // two hops away counts (the Spinner in hop2), three hops away does not (hop3's .length === 0)
      expect(out["app/two/page.tsx"]!.loading).toEqual({ found: true, file: "lib/hop2.ts", line: 4 })
      expect(out["app/two/page.tsx"]!.empty.found).toBe(false)
      // a low-confidence route is omitted
      expect(Object.keys(out)).not.toContain("app/low/page.tsx")
      expectGolden("states-extra", out)
    })
  })

  it("strips comments but keeps strings and line numbers", () => {
    const s = stripComments('a // x\n/* y\nz */ "http://u" `t`')
    expect(s.split("\n").length).toBe(3)
    expect(s).toContain('"http://u"')
    expect(s).not.toContain("x")
  })
})
