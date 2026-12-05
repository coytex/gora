/**
 * The web build gate (run by `npm run build:web` / `dev:web` through scripts/web-route-table.mjs, and by `npm test`).
 * Needs Electron's Node (the routers load better-sqlite3): use scripts/test.mjs. With WEB_ROUTE_TABLE_OUT=<file> it also
 * writes the generated table as JSON.
 */
import { mkdirSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"
import { describe, expect, it } from "vitest"
import { createAppRouter } from "../main/lib/trpc/routers"
import { buildRouteManifest } from "../main/lib/trpc/route-manifest"
import { createRuntimeTargetRouter } from "../main/server-connection/runtime-router"
import { DEVICE_PROCEDURE_AREAS } from "../shared/device-role-map"
import { WEB_ROUTE_DECISIONS } from "./route-decisions"
import { buildWebRouteTable, findUnclassified, summarizeRouteTable } from "./route-table"

const manifest = buildRouteManifest(createAppRouter())
const runtimeTargetPaths = Object.keys((createRuntimeTargetRouter(null as never) as unknown as { _def: { procedures: Record<string, unknown> } })._def.procedures).map(
  (path) => `runtimeTarget.${path}`,
)
const table = buildWebRouteTable({ manifest, runtimeTargetPaths, areas: DEVICE_PROCEDURE_AREAS, decisions: WEB_ROUTE_DECISIONS })

describe("web route table", () => {
  it("classifies every procedure the server does not publish", () => {
    expect(findUnclassified(table)).toEqual([])
  })

  it("covers the whole app router plus runtimeTarget", () => {
    expect(table.entries.length).toBe(Object.keys(manifest).length + runtimeTargetPaths.length)
  })

  it("hides or substitutes only desktop-local, split-without-half and runtimeTarget procedures", () => {
    for (const entry of table.entries) {
      if (entry.web === "server") expect(entry.routeClass === "server" || entry.routeClass === "split").toBe(true)
      else expect(entry.routeClass).not.toBe("server")
    }
  })

  it("writes the table when asked", () => {
    const out = process.env.WEB_ROUTE_TABLE_OUT
    if (!out) return
    mkdirSync(dirname(out), { recursive: true })
    writeFileSync(out, JSON.stringify({ summary: summarizeRouteTable(table), missingArea: table.missingArea, entries: table.entries }, null, 1))
  })
})
