/** `design.links`: the «Связи» layer as the tab reads it (role map, scopes, input, and the answer on a real design and structure). */
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, describe, expect, it, vi } from "vitest"
import { memoryKv } from "../../../structure/__tests__/memory-kv"
import { writeDesignFile } from "../../../design/store"
import { canon, screenFixture } from "../../../design/__tests__/helpers"

const kv = memoryKv()
const project = { id: "p1", path: "" }
vi.mock("../../../db", () => ({
  getSqlite: () => kv,
  getDatabase: () => ({ select: () => ({ from: () => ({ where: () => ({ get: () => project }) }) }) }),
  projects: { id: "id", path: "path" },
}))
vi.mock("drizzle-orm", async (orig) => ({ ...(await orig<typeof import("drizzle-orm")>()), eq: () => ({}) }))
vi.mock("../../../device-file-scope", () => ({ assertDevicePath: () => undefined }))
import { AGENT_SCOPES, isProcedureAllowedForScopes } from "../../../../../shared/agent-scopes"
import { DEVICE_PROCEDURE_AREAS } from "../../../../../shared/device-role-map"
import { applyPlanOps, saveSnapshot, setStructureEnabled } from "../../../structure/kv-store"
import { saveScan } from "../../../design/profile-store"
import { emptyDesignScan } from "../../../../../shared/design-scan"
import { designRouter } from "../design"

const owner = () => designRouter.createCaller({ identity: { kind: "local-renderer", windowId: 1 }, getWindow: () => null } as never)
const root = mkdtempSync(join(tmpdir(), "design-links-router-"))
project.path = root
afterAll(() => rmSync(root, { recursive: true, force: true }))

describe("design.links in the role map", () => {
  it("is a plain read of the projects area, like design.get, and outside every agent token scope", () => {
    expect(DEVICE_PROCEDURE_AREAS["design.links"]).toEqual(DEVICE_PROCEDURE_AREAS["design.get"])
    expect(isProcedureAllowedForScopes("design.links", Object.keys(AGENT_SCOPES))).toBe(false)
  })

  it("refuses an agent identity, and an input with a key it does not know", async () => {
    const agent = designRouter.createCaller({ identity: { kind: "agent", tokenId: "t", scopes: ["runs:start"] }, getWindow: () => null } as never)
    await expect(agent.links({ projectId: "p1" })).rejects.toMatchObject({ code: "FORBIDDEN" })
    await expect(owner().links({ projectId: "p1", extra: 1 } as never)).rejects.toMatchObject({ code: "BAD_REQUEST" })
    await expect(owner().links({ projectId: "" })).rejects.toMatchObject({ code: "BAD_REQUEST" })
  })
})

describe("design.links on a project", () => {
  it("is the empty layer when the project has neither a design nor a server structure, and works with the structure switch off", async () => {
    const wire = await owner().links({ projectId: "p1" })
    expect(wire).toMatchObject({ screens: [], requests: [], tables: [], edges: [], holes: [], scanPresent: false, serverRead: false, truncated: false })
  })

  it("joins the screens of the design files with the requests of the plan and the code, and the scan", async () => {
    setStructureEnabled("p1", true, kv)
    saveSnapshot("p1", {
      v: 1, source: "main", root: "/r", extractedAt: 1, durationMs: 1, filesScanned: 1, stacks: ["hono"], truncated: false, warnings: [],
      items: [
        { key: "endpoint:GET /api/orders", kind: "endpoint", name: "GET /api/orders", method: "GET", path: "/api/orders", evidence: [{ file: "a.ts", line: 1 }], confidence: "exact", origin: "extractor" },
        { key: "table:orders", kind: "table", name: "orders", evidence: [{ file: "a.ts", line: 2 }], confidence: "exact", origin: "extractor" },
        { key: "link:endpoint:GET /api/orders>reads>table:orders", kind: "link", name: "reads", evidence: [{ file: "a.ts", line: 1 }], confidence: "exact", origin: "extractor", details: { from: "endpoint:GET /api/orders", to: "table:orders", relation: "reads" } },
      ],
    }, kv)
    applyPlanOps("p1", { mode: "propose", nodes: [{ kind: "endpoint", name: "Cancel", method: "POST", path: "/api/orders/{id}/cancel" }] }, kv, 5)
    await writeDesignFile(root, "screens/web/orders.list.json", canon("screen", screenFixture("orders.list", {
      actions: [{ id: "cancel", kind: "mutate", calls: "endpoint:POST /api/orders/:id/cancel", planned: true, onSuccess: "refresh", onError: "message" }],
    })))
    let wire = await owner().links({ projectId: "p1" })
    expect(wire.serverRead).toBe(true)
    expect(wire.screens.map((s) => s.key)).toEqual(["screen:web/orders.list"])
    expect(wire.requests.map((r) => `${r.label} ${r.inCode ? "code" : "plan"}`)).toEqual(["GET /api/orders code", "POST /api/orders/{id}/cancel plan"])
    expect(wire.edges.map((e) => `${e.from}>${e.relation}>${e.to}${e.planned ? " planned" : ""}`).sort()).toEqual([
      "endpoint:GET /api/orders>reads>table:orders",
      "screen:web/orders.list>calls>endpoint:POST /api/orders/{}/cancel planned",
      "screen:web/orders.list>reads>endpoint:GET /api/orders",
    ])
    expect(wire.holes).toEqual([])
    expect(wire.scanPresent).toBe(false)
    // a scan that exists is joined in
    saveScan("p1", { ...emptyDesignScan(9), branch: "main", stacks: ["next-app"], bindings: [{ id: "b", screen: "screen:web/orders.list", endpoint: "endpoint:GET /api/orders", file: "app/page.tsx", line: 3, matched: 1, unmatched: 0 }] }, kv)
    wire = await owner().links({ projectId: "p1" })
    expect(wire.scanPresent).toBe(true)
    expect(wire.edges.find((e) => e.id === "screen:web/orders.list>reads>endpoint:GET /api/orders")!.confirmed).toBe(true)
  })
})
