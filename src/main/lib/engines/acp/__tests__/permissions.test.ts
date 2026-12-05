/** The permission policy: what plan mode refuses, and that agent mode refuses nothing by itself. */
import { describe, expect, it } from "vitest"
import { decideToolPermission, deniedKinds, permissionPolicyFor } from "../permissions"
import { getAcpAgentSpec } from "../../../acp-agents/specs"

describe("permission policy", () => {
  it("no policy (an engine Gora's modes do not touch) allows everything", () => {
    expect(decideToolPermission(null, "edit")).toEqual({ allow: true, reason: null })
    expect(decideToolPermission(undefined, "execute").allow).toBe(true)
  })

  it("plan mode refuses the tools that change files; commands too when the agent has no read-only mode of its own", () => {
    const own = permissionPolicyFor(null, "plan", true)
    expect([...deniedKinds(own)].sort()).toEqual(["delete", "edit", "move"])
    expect(decideToolPermission(own, "edit")).toEqual({ allow: false, reason: "edit is not allowed in plan mode" })
    expect(decideToolPermission(own, "execute").allow).toBe(true)
    expect(decideToolPermission(own, "read").allow).toBe(true)
    const none = permissionPolicyFor(null, "plan", false)
    expect(decideToolPermission(none, "execute").allow).toBe(false)
    expect(decideToolPermission(none, "move").allow).toBe(false)
    expect(decideToolPermission(none, "search").allow).toBe(true)
    expect(decideToolPermission(none, "fetch").allow).toBe(true)
  })

  it("agent mode allows what the agent asks for; a kind the spec forbids stays forbidden in every mode", () => {
    const agent = permissionPolicyFor(null, "agent", false)
    expect(decideToolPermission(agent, "edit").allow).toBe(true)
    expect(decideToolPermission(agent, "execute").allow).toBe(true)
    const strict = permissionPolicyFor({ ...getAcpAgentSpec("grok")!, denyKinds: ["fetch"] }, "agent", false)
    expect(decideToolPermission(strict, "fetch")).toEqual({ allow: false, reason: "fetch is not allowed for this agent" })
    expect(decideToolPermission(strict, "edit").allow).toBe(true)
  })

  it("an unknown or missing kind counts as `other`, and case does not matter", () => {
    const plan = permissionPolicyFor(null, "plan", false)
    expect(decideToolPermission(plan, undefined).allow).toBe(true)
    expect(decideToolPermission(plan, "EDIT").allow).toBe(false)
  })

  it("an undefined mode is agent mode", () => {
    expect(permissionPolicyFor(null, undefined, false).mode).toBe("agent")
  })
})
