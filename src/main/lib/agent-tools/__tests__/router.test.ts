import { describe, expect, it } from "vitest"
import { createAgentToolsRouter } from "../../trpc/routers/agent-tools"
import { createAgentToolsController } from "../controller"
import { DEVICE_PROCEDURE_AREAS } from "../../../../shared/device-role-map"
import { createHeadlessContext, router } from "../../trpc"
import type { AgentToolAdapter } from "../types"

const adapter: AgentToolAdapter = { target: "server", probe: async () => ({ version: null, current: false }), install: async () => {}, remove: async () => {} }

describe("the agentTools router", () => {
  const controller = createAgentToolsController({ adapter, store: { read: async () => ({}), write: async () => {} } })
  const caller = router({ agentTools: createAgentToolsRouter(() => controller) }).createCaller(createHeadlessContext("test")).agentTools

  it("lists the tools with their status", async () => {
    const [tool] = await caller.status()
    expect(tool).toMatchObject({ id: "cli-anything", name: "CLI-Anything", status: { target: "server", state: "absent", pinnedVersion: "0.4.1", auto: true } })
  })

  it("turns an unknown tool into a plain bad request", async () => {
    await expect(caller.update({ id: "nope" })).rejects.toMatchObject({ code: "BAD_REQUEST" })
    await expect(caller.setAuto({ id: "cli-anything", auto: "yes" as never })).rejects.toBeDefined()
  })

  it("reads are settings reads, and every write is settings, owner-only", () => {
    expect(DEVICE_PROCEDURE_AREAS["agentTools.status"]).toEqual({ area: "settings", access: "read" })
    for (const name of ["setAuto", "update", "remove"]) expect(DEVICE_PROCEDURE_AREAS[`agentTools.${name}`], name).toEqual({ area: "settings", access: "write", ownerOnly: true })
  })
})
