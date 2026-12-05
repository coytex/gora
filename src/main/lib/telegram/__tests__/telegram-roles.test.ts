/**
 * The `telegram.*` procedures are the owner's alone. (src/server/__tests__/device-role-map.test.ts also fails when any
 * of them is unmapped or when a restricted role reaches one; this pins their classes and the agent-token wall.)
 */
import { TRPCError } from "@trpc/server"
import { describe, expect, it } from "vitest"
import { createHeadlessContext } from "../../trpc"
import { DEVICE_PROCEDURE_AREAS } from "../../../../shared/device-role-map"
import { AGENT_SCOPES, DEFAULT_AGENT_SCOPES, isProcedureAllowedForScopes } from "../../../../shared/agent-scopes"
import { OWNER_ONLY_WRITE_AREAS } from "../../../../shared/device-roles"
import { telegramRouter } from "../../trpc/routers/telegram"

const procedures = Object.keys((telegramRouter as unknown as { _def: { procedures: Record<string, unknown> } })._def.procedures).map((name) => `telegram.${name}`).sort()

describe("telegram.* in the device role map", () => {
  it("maps every procedure: reads in devices (or settings for the status), every write in the owner-only devices area", () => {
    expect(procedures.length).toBeGreaterThanOrEqual(15)
    for (const path of procedures) {
      const spec = DEVICE_PROCEDURE_AREAS[path]
      expect(spec, path).toBeDefined()
      if (spec!.access === "write") { expect(spec!.area, path).toBe("devices"); expect(OWNER_ONLY_WRITE_AREAS.has("devices")).toBe(true) }
      else expect(["devices", "settings"], path).toContain(spec!.area)
    }
    expect(Object.keys(DEVICE_PROCEDURE_AREAS).filter((path) => path.startsWith("telegram.")).sort()).toEqual(procedures)
  })

  it("an agent token reaches none of it: no scope grants telegram.*", () => {
    const everything = Object.keys(AGENT_SCOPES)
    for (const path of procedures) {
      expect(isProcedureAllowedForScopes(path, everything), path).toBe(false)
      expect(isProcedureAllowedForScopes(path, DEFAULT_AGENT_SCOPES), path).toBe(false)
    }
  })

  it("even where the transport lets an agent identity through, the router refuses it", async () => {
    const caller = telegramRouter.createCaller({ ...createHeadlessContext("test"), identity: { kind: "agent", tokenId: "t", scopes: ["runs:start"] } as never })
    for (const call of [() => caller.status(), () => caller.issuePairing({ role: "owner" }), () => caller.setToken({ token: "123456789:abcdefghijklmnopqrstuvwxyz" }), () => caller.users()]) {
      await expect(call()).rejects.toSatisfy((error) => error instanceof TRPCError && error.code === "FORBIDDEN")
    }
  })
})
