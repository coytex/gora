import { afterEach, describe, expect, it, vi } from "vitest"
import { clearSettingsDrafts, hasSettingsDrafts, reportSettingsDirty, requestSettingsExit, setSettingsExitConfirmation, rememberSettingsOrigin, restoreSettingsOrigin } from "./settings-editing"
afterEach(() => { clearSettingsDrafts(); setSettingsExitConfirmation(null); vi.unstubAllGlobals() })
describe("settings exit guard", () => {
  it("retains dirty forms across navigation until save/cancel and allows clean exits", () => {
    const confirm = vi.fn(() => false)
    setSettingsExitConfirmation(confirm)
    reportSettingsDirty("provider:p1", true)
    expect(hasSettingsDrafts()).toBe(true)
    expect(requestSettingsExit()).toBe(false)
    expect(hasSettingsDrafts()).toBe(true)
    reportSettingsDirty("provider:p1", false)
    expect(requestSettingsExit()).toBe(true)
    expect(confirm).toHaveBeenCalledTimes(1)
  })
  it("clears only after the owner accepts discarding unsaved forms", () => {
    setSettingsExitConfirmation(() => true)
    reportSettingsDirty("mcp:project:server", true)
    expect(requestSettingsExit()).toBe(true)
    expect(hasSettingsDrafts()).toBe(false)
  })
  it("returns focus to the live opening control when settings closes", () => {
    const focus = vi.fn()
    vi.stubGlobal("document", { activeElement: { isConnected: true, focus }, querySelector: () => null })
    vi.stubGlobal("requestAnimationFrame", (callback: () => void) => { callback(); return 1 })
    rememberSettingsOrigin()
    restoreSettingsOrigin()
    expect(focus).toHaveBeenCalledWith({ preventScroll: true })
    vi.unstubAllGlobals()
  })
})
