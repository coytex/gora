import { cpSync, mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { extractStructure } from "../extract"
import { copyFixture, extractMem } from "./helpers"
import { FLOW_SCHEMA } from "./helpers"

async function shop() {
  const root = copyFixture()
  const result = await extractStructure({ root })
  return { root, result }
}

describe("clients: the shop web app", () => {
  it("detects the app with its framework and matches calls to endpoints", async () => {
    const { result } = await shop()
    const { apps, clientCalls } = result.logic
    expect(apps).toHaveLength(1)
    expect(apps[0]).toMatchObject({ key: "app:web", name: "@shop/web", dir: "apps/web", framework: "react" })
    const by = (endpoint: string | null) => clientCalls.filter((c) => c.endpoint === endpoint).map((c) => `${c.method} ${c.pathShape}`)
    // exact (absolute url on a host that is not local still matches exactly), suffix (no /api/v1), axios baseURL, hc chain
    expect(by("endpoint:POST /api/v1/orders")).toEqual(["POST /api/v1/orders"])
    expect(by("endpoint:GET /api/v1/orders/{}")).toEqual(["GET /orders/{}"])
    expect(by("endpoint:GET /api/v1/products")).toEqual(["GET /api/v1/products"])
    expect(by("endpoint:GET /api/v1/me")).toEqual(["GET /api/v1/me"])
  })

  it("an unmatched call is counted with a null endpoint; an external host is ignored", async () => {
    const { result } = await shop()
    const unmatched = result.logic.clientCalls.filter((c) => c.endpoint === null)
    expect(unmatched.map((c) => c.pathShape)).toEqual(["/api/v1/ghosts"])
    expect(result.logic.clientCalls.some((c) => /today/.test(c.pathShape))).toBe(false)
  })

  it("the map has app -> endpoint requests edges", async () => {
    const { result } = await shop()
    const requests = result.logic.edges.filter((e) => e.relation === "requests" && e.from === "app:web")
    expect(requests.map((e) => e.to).sort()).toEqual(["endpoint:GET /api/v1/me", "endpoint:GET /api/v1/orders/{}", "endpoint:GET /api/v1/products", "endpoint:POST /api/v1/orders"])
    expect(result.logic.modules.find((m) => m.key === "app:web")).toMatchObject({ kind: "app", label: "@shop/web" })
  })

  it("the API package itself is never an app; the shop base fixture without web has none", async () => {
    const root = copyFixture()
    const { rmSync } = await import("node:fs")
    rmSync(join(root, "apps/web"), { recursive: true })
    const result = await extractStructure({ root })
    expect(result.logic.apps).toEqual([])
    expect(result.logic.clientCalls).toEqual([])
    const copy = mkdtempSync(join(tmpdir(), "structure-web-"))
    cpSync(root, copy, { recursive: true })
  })
})

describe("clients: matching rules", () => {
  const api = {
    "apps/api/package.json": JSON.stringify({ name: "api" }),
    "apps/api/src/schema.ts": FLOW_SCHEMA,
    "apps/api/src/routes.ts": "import { Hono } from 'hono'\nexport const r = new Hono()\nr.get('/api/v1/a/items', (c) => c.json({}))\nr.get('/api/v1/b/items', (c) => c.json({}))\nr.get('/api/v1/solo', (c) => c.json({}))",
  }
  it("an ambiguous suffix match is unmatched, never a guess", async () => {
    const result = await extractMem({
      ...api,
      "apps/app/package.json": JSON.stringify({ name: "app", dependencies: { vue: "3" } }),
      "apps/app/src/a.ts": "export const a = () => fetch('/items')\nexport const b = () => fetch('/solo')",
    })
    const calls = result.logic.clientCalls
    expect(calls.find((c) => c.pathShape === "/items")?.endpoint).toBeNull()
    expect(calls.find((c) => c.pathShape === "/solo")?.endpoint).toBe("endpoint:GET /api/v1/solo")
    expect(result.logic.apps[0]).toMatchObject({ key: "app:app", framework: "vue" })
  })

  it("two apps give two apps", async () => {
    const result = await extractMem({
      ...api,
      "apps/one/package.json": JSON.stringify({ name: "one" }),
      "apps/one/src/a.ts": "export const a = () => fetch('/api/v1/solo')",
      "apps/two/package.json": JSON.stringify({ name: "two", dependencies: { svelte: "4" } }),
      "apps/two/src/a.ts": "export const a = () => fetch('/api/v1/solo')",
    })
    expect(result.logic.apps.map((a) => a.key).sort()).toEqual(["app:one", "app:two"])
  })
})
