import { describe, expect, it, vi } from "vitest"
import type { ModulesConfig } from "../../../shared/modules"
import { applyModulesPatch } from "./use-modules-config"

vi.mock("../../lib/trpc", () => ({ trpc: {} }))
// The real atoms module persists through localStorage at import time; the node environment has none.
vi.mock("./modules-state", async () => ({ modulesConfigAtom: (await import("jotai")).atom(null) }))

const base: ModulesConfig = { modules: { people: "off" }, rail: null, revision: 4, updatedAt: 1 }

describe("applyModulesPatch", () => {
  it("turns modules off and on like the server (on is the default and is not listed)", () => {
    expect(applyModulesPatch(base, { modules: { finance: "off", people: "on" } }).modules).toEqual({ finance: "off" })
  })
  it("replaces the rail, resets it with null and keeps it when the patch has none", () => {
    const rail = { groups: [["chat"]], hidden: [] }
    const withRail = applyModulesPatch(base, { rail })
    expect(withRail.rail).toEqual(rail)
    expect(applyModulesPatch(withRail, { modules: {} }).rail).toEqual(rail)
    expect(applyModulesPatch(withRail, { rail: null }).rail).toBeNull()
    expect(withRail.revision).toBe(4)
  })
})
