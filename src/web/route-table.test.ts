import { describe, expect, it } from "vitest"
import type { RouteManifest } from "../shared/route-manifest"
import type { WebDecision } from "./route-decisions"
import { buildWebRouteTable, findUnclassified, summarizeRouteTable } from "./route-table"

const manifest: RouteManifest = {
  "chats.list": "server",
  "external.openInFinder": "desktop-local",
  "projects.locateAndAddProject": "split", // one of SPLIT_SERVER_HALVES: the server publishes it
  "fileManager.pickUploads": "split", // no server half
}
const areas = {
  "chats.list": { area: "chats", access: "read" },
  "projects.locateAndAddProject": { area: "projects", access: "write" },
  "runtime.team.overview": { area: "team", access: "read" },
} as const

describe("buildWebRouteTable", () => {
  const decisions: Record<string, WebDecision> = {
    "external.openInFinder": { kind: "hide", reason: "Finder", phase: null },
    "fileManager.pickUploads": { kind: "hide", reason: "native picker", phase: 3 },
    "runtimeTarget.team.overview": { kind: "alias", to: "runtime.team.overview" },
  }

  it("passes when every non-published procedure has a decision", () => {
    const table = buildWebRouteTable({ manifest, runtimeTargetPaths: ["runtimeTarget.team.overview"], areas, decisions })
    expect(findUnclassified(table)).toEqual([])
    expect(summarizeRouteTable(table)).toEqual({ total: 5, server: 2, hide: 2, alias: 1 })
    expect(table.entries.find((e) => e.path === "runtimeTarget.team.overview")).toMatchObject({ web: "alias", target: "runtime.team.overview", area: "team" })
  })

  it("fails on an unclassified procedure", () => {
    const table = buildWebRouteTable({ manifest: { ...manifest, "finder.driveOpen": "desktop-local" }, runtimeTargetPaths: ["runtimeTarget.team.overview"], areas, decisions })
    expect(findUnclassified(table)).toEqual(["unclassified: finder.driveOpen"])
  })

  it("fails on a procedure of the runtimeTarget namespace with no decision", () => {
    const table = buildWebRouteTable({ manifest, runtimeTargetPaths: ["runtimeTarget.team.overview", "runtimeTarget.newThing"], areas, decisions })
    expect(findUnclassified(table)).toEqual(["unclassified: runtimeTarget.newThing"])
  })

  it("fails on a stale decision and on a decision that would shadow a published procedure", () => {
    const table = buildWebRouteTable({
      manifest,
      runtimeTargetPaths: ["runtimeTarget.team.overview"],
      areas,
      decisions: { ...decisions, "removed.procedure": { kind: "hide", reason: "x", phase: null }, "chats.list": { kind: "hide", reason: "x", phase: null } },
    })
    expect(findUnclassified(table).sort()).toEqual(["stale decision: chats.list", "stale decision: removed.procedure"])
  })

  it("fails on an alias to a path the server does not publish", () => {
    const table = buildWebRouteTable({ manifest, runtimeTargetPaths: ["runtimeTarget.team.overview"], areas, decisions: { ...decisions, "runtimeTarget.team.overview": { kind: "alias", to: "runtime.nope" } } })
    expect(findUnclassified(table)).toEqual(["broken alias: runtimeTarget.team.overview -> runtime.nope"])
  })
})
