import { describe, expect, it } from "vitest"
import { DEVICE_PROCEDURE_AREAS } from "../device-role-map"

const entries = Object.entries(DEVICE_PROCEDURE_AREAS).filter(([path]) => path.startsWith("localModels."))
const READS = ["installing", "list", "recommended", "removalPlan", "repo", "resources", "search", "targets"]
const WRITES = ["cancel", "checkTools", "install", "remove", "removeConnection", "retry", "start", "stop", "updateSettings"]

describe("local models in the device role map", () => {
  it("classifies every procedure under Settings", () => {
    expect(entries.map(([path]) => path.slice("localModels.".length)).sort()).toEqual([...READS, ...WRITES].sort())
    for (const [, spec] of entries) expect(spec.area).toBe("settings")
  })

  it("keeps installing, removing and the rest with the owner", () => {
    for (const name of WRITES) expect(DEVICE_PROCEDURE_AREAS[`localModels.${name}`]).toEqual({ area: "settings", access: "write", ownerOnly: true })
    for (const name of READS) expect(DEVICE_PROCEDURE_AREAS[`localModels.${name}`]).toEqual({ area: "settings", access: "read" })
  })
})
