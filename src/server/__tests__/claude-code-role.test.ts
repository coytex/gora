import { describe, expect, it } from "vitest"
import { DEVICE_PROCEDURE_AREAS } from "../../shared/device-role-map"

describe("«Claude Code на сервере» in the device role map", () => {
  it("lets any settings reader see the status and keeps every change with the owner", () => {
    expect(DEVICE_PROCEDURE_AREAS["claudeCode.status"]).toEqual({ area: "settings", access: "read" })
    for (const name of ["checkLatest", "update", "rollback"]) {
      expect(DEVICE_PROCEDURE_AREAS[`claudeCode.${name}`], name).toEqual({ area: "settings", access: "write", ownerOnly: true })
    }
  })
})
