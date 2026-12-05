import { describe, expect, it } from "vitest"
import { MOBILE_ERROR_HINTS, MOBILE_SETUP_CODES } from "../../../../shared/mobile-preview"
import { NOT_INSTALLED_HINT } from "../../../../shared/mobile-emulator"
import { DEVICE_PROCEDURE_AREAS } from "../../../../shared/device-role-map"
import { settingsRouteId } from "../../../../renderer/features/settings/settings-model"
import { MobileError } from "../service"
import { createMobileToolExecutor } from "../tools"

describe("emulator install wiring", () => {
  it("every installer call is guarded: reads for Settings viewers, install/cancel/remove owner-only", () => {
    const map = DEVICE_PROCEDURE_AREAS as unknown as Record<string, { access: string; ownerOnly?: boolean }>
    for (const name of ["status", "license", "check", "iphone"]) expect(map[`mobileEmulator.${name}`]).toMatchObject({ access: "read" })
    for (const name of ["install", "cancel", "remove"]) expect(map[`mobileEmulator.${name}`]).toMatchObject({ access: "write", ownerOnly: true })
  })

  it("NOT_INSTALLED is not a server step for the owner: it points to Settings", () => {
    expect(MOBILE_SETUP_CODES).not.toContain("NOT_INSTALLED")
    expect(MOBILE_ERROR_HINTS.NOT_INSTALLED).toBe(NOT_INSTALLED_HINT)
    expect(NOT_INSTALLED_HINT).toMatch(/Settings/)
    expect(NOT_INSTALLED_HINT).toMatch(/one click/)
  })

  it("mobile_preview_start answers NOT_INSTALLED with that hint, not a raw error", async () => {
    const run = createMobileToolExecutor({
      service: { start: async () => { throw new MobileError("NOT_INSTALLED") } } as never,
      targetOf: () => ({ key: "p", root: "/r" }), saveShot: async () => "/x.png",
    })
    const result = await run("mobile_preview_start", {}, { parent: { chatId: "c" } })
    expect(result).toMatchObject({ ok: false, code: "NOT_INSTALLED" })
    expect((result as { error: string }).error).toContain("Settings")
    expect((result as { error: string }).error).not.toMatch(/docker|ENOENT|No such image/i)
  })

  it("the settings deep link target exists as a page", () => {
    expect(settingsRouteId({ group: "ai", section: "phone-emulator" })).toBe("ai:phone-emulator")
  })
})
