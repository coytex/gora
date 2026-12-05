/** «Автоматизации» start agent runs by themselves: every write is the owner's alone, on every path in. */
import { describe, expect, it } from "vitest"
import { AGENT_SCOPES, isProcedureAllowedForScopes } from "../../shared/agent-scopes"
import { DEVICE_PROCEDURE_AREAS } from "../../shared/device-role-map"
import { automationsRouter } from "../../main/lib/trpc/routers/automations"

const paths = Object.keys(automationsRouter._def.procedures).map((name) => `automations.${name}`)
const READS = ["automations.finishedSince", "automations.get", "automations.list", "automations.runs"]

describe("automations in the role map", () => {
  it("has an entry for every procedure", () => {
    expect(paths.filter((path) => !DEVICE_PROCEDURE_AREAS[path])).toEqual([])
    expect(paths.length).toBe(11)
  })

  it("keeps every write, «Запустить сейчас» and the webhook address with the owner", () => {
    for (const path of paths) {
      const spec = DEVICE_PROCEDURE_AREAS[path]!
      if (READS.includes(path)) expect(spec, path).toEqual({ area: "chats", access: "read" })
      else expect(spec, path).toEqual({ area: "chats", access: "write", ownerOnly: true })
    }
  })

  it("is outside every agent token scope", () => {
    const everyScope = Object.keys(AGENT_SCOPES)
    expect(paths.filter((path) => isProcedureAllowedForScopes(path, everyScope))).toEqual([])
  })

  it("refuses an agent identity in the router itself", async () => {
    const agent = automationsRouter.createCaller({ identity: { kind: "agent", tokenId: "t", scopes: [] }, getWindow: () => null } as never)
    await expect(agent.create({ name: "x", prompt: "y", target: { kind: "hub" }, trigger: { kind: "webhook" } })).rejects.toMatchObject({ code: "FORBIDDEN" })
    await expect(agent.runNow({ id: "x" })).rejects.toMatchObject({ code: "FORBIDDEN" })
    await expect(agent.rotateWebhook({ id: "x" })).rejects.toMatchObject({ code: "FORBIDDEN" })
  })
})
