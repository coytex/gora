import { describe, expect, it } from "vitest"
import { HOME_WAIT_TIMEOUT_MS, decideHomeGate, homeRoleOf, type HomeGateInput } from "../home-gate"

const input = (patch: Partial<HomeGateInput> = {}): HomeGateInput => ({
  role: "owner", hasValidProject: false, visibleCount: 0, projectsLoading: false, ensure: "idle", timedOut: false, ...patch,
})

describe("homeRoleOf", () => {
  it("reads the owner flag of access.me", () => {
    expect(homeRoleOf({ data: { isOwner: true }, isError: false })).toBe("owner")
    expect(homeRoleOf({ data: { isOwner: false, role: { preset: "projects" } }, isError: false })).toBe("member")
  })
  it("waits for the answer, and a local profile (no server to ask, the call fails) is the owner's own", () => {
    expect(homeRoleOf({ isError: false })).toBe("loading")
    expect(homeRoleOf({ isError: true })).toBe("owner")
  })
})

describe("decideHomeGate", () => {
  it("draws the app whenever a visible project is selected, whatever the role", () => {
    expect(decideHomeGate(input({ hasValidProject: true, role: "member" }))).toBe("app")
    expect(decideHomeGate(input({ hasValidProject: true, role: "loading" }))).toBe("app")
  })

  it("never waits for Home on a member role: shared projects are picked, else the limited state", () => {
    expect(decideHomeGate(input({ role: "member", visibleCount: 2 }))).toBe("pick-visible")
    expect(decideHomeGate(input({ role: "member", visibleCount: 0 }))).toBe("limited")
    expect(decideHomeGate(input({ role: "member", projectsLoading: true }))).toBe("wait")
    expect(decideHomeGate(input({ role: "member", projectsLoading: true, timedOut: true }))).toBe("timeout")
  })

  it("an owner waits for Home to be created, then errors", () => {
    expect(decideHomeGate(input({ ensure: "idle" }))).toBe("wait")
    expect(decideHomeGate(input({ ensure: "pending" }))).toBe("wait")
    expect(decideHomeGate(input({ ensure: "error" }))).toBe("error")
  })

  it("an owner whose Home was created but is not visible gets a state, not a spinner", () => {
    expect(decideHomeGate(input({ ensure: "success", projectsLoading: true }))).toBe("wait")
    expect(decideHomeGate(input({ ensure: "success" }))).toBe("home-hidden")
  })

  it("an unknown role waits, and no wait outlasts the timeout", () => {
    expect(decideHomeGate(input({ role: "loading" }))).toBe("wait")
    expect(decideHomeGate(input({ role: "loading", timedOut: true }))).toBe("timeout")
    expect(decideHomeGate(input({ ensure: "pending", timedOut: true }))).toBe("timeout")
    expect(HOME_WAIT_TIMEOUT_MS).toBeGreaterThan(10_000)
  })
})
