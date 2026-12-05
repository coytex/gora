import { describe, expect, it, vi } from "vitest"
import { RejectionCode, type CommandEnvelope } from "../../../../shared/executor-protocol"
import type { EffectiveScope } from "../delegation"
import { MacPermissions, type PermissionsOptions } from "../capabilities/permissions"

const targets = [{ bundleId: "com.example.Editor" }]
const uiScope: EffectiveScope = { scopes: ["ui.app"], uiTargets: targets }
function command(op = "ui.click", args: unknown = { x: 1, y: 2, bundleId: "com.example.Editor" }, scope = "ui.app"): CommandEnvelope {
  return { op, args, scope } as CommandEnvelope
}
function options(overrides: PermissionsOptions = {}): PermissionsOptions {
  return {
    systemPreferences: {
      isTrustedAccessibilityClient: () => true,
      getMediaAccessStatus: () => "granted",
    },
    probeAutomation: () => "granted",
    probeFullDiskAccess: () => "granted",
    ...overrides,
  }
}

describe("MacPermissions non-prompting admission", () => {
  it("checks Accessibility with false and returns the exact missing descriptor", () => {
    const accessibility = vi.fn(() => false)
    const permissions = new MacPermissions(options({ systemPreferences: { isTrustedAccessibilityClient: accessibility, getMediaAccessStatus: () => "granted" } }))
    expect(permissions.inspect(command(), uiScope)).toEqual({ ok: false, code: RejectionCode.PERMISSION_MISSING, permission: "accessibility", settings: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility" })
    expect(accessibility).toHaveBeenCalledWith(false)
  })

  it("permits native CGEvent clicks without an Automation grant", () => {
    const probeAutomation = vi.fn(() => "denied")
    const permissions = new MacPermissions(options({ probeAutomation }))
    expect(permissions.check(command(), uiScope)).toBe(true)
    expect(probeAutomation).not.toHaveBeenCalled()
  })

  it.each(["denied", "restricted", "not-determined", "unknown", undefined, true, Promise.resolve("granted")])("blocks screenshots for Screen Recording status %s", status => {
    const screen = vi.fn(() => status)
    const permissions = new MacPermissions(options({ systemPreferences: { isTrustedAccessibilityClient: () => true, getMediaAccessStatus: screen } }))
    expect(permissions.inspect(command("ui.screenshot", { bundleId: targets[0].bundleId }), uiScope)).toEqual({ ok: false, code: RejectionCode.PERMISSION_MISSING, permission: "screen-recording", settings: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture" })
    expect(screen).toHaveBeenCalledWith("screen")
  })

  it.each(["ui.screenshot", "ui.stream.start"])("permits %s only when Screen Recording is granted", op => {
    expect(new MacPermissions(options()).check(command(op, { bundleId: targets[0].bundleId }), uiScope)).toBe(true)
  })

  it("checks only an approved Automation target with a benign non-prompting name query", () => {
    const probeAutomation = vi.fn(() => ({ errorNumber: -1743 }))
    const permissions = new MacPermissions(options({ probeAutomation, requiresAutomation: () => true }))
    expect(permissions.inspect(command(), uiScope)).toEqual({ ok: false, code: RejectionCode.PERMISSION_MISSING, permission: "automation", bundleId: "com.example.Editor", settings: "x-apple.systempreferences:com.apple.preference.security?Privacy_Automation" })
    expect(probeAutomation).toHaveBeenCalledWith("com.example.Editor", { query: "name", askUserIfNeeded: false })
  })

  it("maps thrown Automation -1743 to PERMISSION_MISSING", () => {
    const permissions = new MacPermissions(options({ requiresAutomation: () => true, probeAutomation: () => { throw { errorNumber: -1743 } } }))
    expect(permissions.inspect(command(), uiScope)).toMatchObject({ ok: false, code: RejectionCode.PERMISSION_MISSING, permission: "automation", bundleId: "com.example.Editor" })
  })

  it("does not send an Automation probe to a bundle outside effective targets", () => {
    const probeAutomation = vi.fn(() => "granted")
    const permissions = new MacPermissions(options({ requiresAutomation: () => true, probeAutomation }))
    expect(permissions.check(command("ui.click", { x: 1, y: 2, bundleId: "com.foreign.App" }), uiScope)).toBe(false)
    expect(probeAutomation).not.toHaveBeenCalled()
  })

  it("retains narrowed targets for computer.full", () => {
    const probeAutomation = vi.fn(() => "granted")
    const permissions = new MacPermissions(options({ requiresAutomation: () => true, probeAutomation }))
    expect(permissions.check(command("ui.click", { x: 1, y: 2, bundleId: "com.foreign.App" }, "computer.full"), { ...uiScope, scopes: ["computer.full"] })).toBe(false)
    expect(probeAutomation).not.toHaveBeenCalled()
  })

  it("allows a valid target under unrestricted computer.full", () => {
    const permissions = new MacPermissions(options({ requiresAutomation: () => true }))
    expect(permissions.check(command("ui.click", { x: 1, y: 2, bundleId: "com.example.Editor" }, "computer.full"), { scopes: ["computer.full"] })).toBe(true)
  })

  it.each(["denied", "unknown", undefined, true, Promise.resolve("granted")])("fails closed when a required Full Disk Access probe is %s", status => {
    const permissions = new MacPermissions(options({ requiresFullDiskAccess: () => true, probeFullDiskAccess: () => status }))
    expect(permissions.inspect(command("files.read", { path: "/Users/owner/Mail/message", offset: 0, length: 1 }, "files.rw"), { scopes: ["files.rw"] })).toEqual({ ok: false, code: RejectionCode.PERMISSION_MISSING, permission: "full-disk-access", settings: "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles" })
  })

  it("permits a locally required Full Disk Access operation only after a granted probe", () => {
    const permissions = new MacPermissions(options({ requiresFullDiskAccess: () => true }))
    expect(permissions.check(command("files.stat", { path: "/Users/owner/Mail" }, "files.rw"), { scopes: ["files.rw"] })).toBe(true)
  })

  it.each(["requiresAutomation", "requiresFullDiskAccess"] as const)("fails closed if the local %s policy throws or returns a Promise", key => {
    for (const policy of [() => { throw new Error("unavailable") }, () => Promise.resolve(false)]) {
      const permissions = new MacPermissions(options({ [key]: policy }))
      expect(permissions.check(command(), uiScope)).toBe(false)
    }
  })

  it("has no default real OS probes", () => {
    const permissions = new MacPermissions()
    expect(permissions.check(command(), uiScope)).toBe(false)
    expect(permissions.check(command("ui.screenshot", { bundleId: targets[0].bundleId }), uiScope)).toBe(false)
    expect(permissions.probeAll(targets).every(result => result.status === "unknown")).toBe(true)
  })

  it.each([
    ["terminal.spawn", { argv: ["/usr/bin/true"] }, "terminal"],
    ["install.run", {}, "install.typed"],
    ["files.stat", { path: "/Users/owner/file" }, "files.rw"],
    ["browser.navigate", { url: "https://example.com" }, "ui.browser"],
    ["preview.exec", { action: "snapshot", chatId: "chat-1" }, "ui.preview"],
    ["ui.stream.stop", { bundleId: "com.example.Editor", streamId: "stream-1" }, "ui.app"],
  ])("does not require unrelated TCC permissions for %s", (op, args, scope) => {
    expect(new MacPermissions().check(command(op, args, scope), { scopes: [scope] } as EffectiveScope)).toBe(true)
  })

  it("does not mistake async Accessibility for granted permission", () => {
    const permissions = new MacPermissions(options({ systemPreferences: { isTrustedAccessibilityClient: () => Promise.resolve(true), getMediaAccessStatus: () => "granted" } }))
    expect(permissions.check(command(), uiScope)).toBe(false)
  })

  it("fails closed when a system probe throws", () => {
    const permissions = new MacPermissions(options({ systemPreferences: { isTrustedAccessibilityClient: () => { throw new Error("TCC unavailable") }, getMediaAccessStatus: () => "granted" } }))
    expect(permissions.check(command(), uiScope)).toBe(false)
  })

  it("fails closed if runtime target validation encounters a throwing property", () => {
    const permissions = new MacPermissions(options({ requiresAutomation: () => true }))
    const args = Object.defineProperty({}, "bundleId", { get() { throw new Error("unreadable target") } })
    expect(permissions.check(command("ui.click", args), uiScope)).toBe(false)
    expect(permissions.inspect(command("ui.click", args), uiScope)).toMatchObject({ ok: false, code: RejectionCode.PERMISSION_MISSING })
  })

  it("never accepts an async Automation or Full Disk Access observation", () => {
    const permissions = new MacPermissions(options({ requiresAutomation: () => true, probeAutomation: () => Promise.resolve("granted") }))
    expect(permissions.check(command(), uiScope)).toBe(false)
    const fullDisk = new MacPermissions(options({ requiresFullDiskAccess: () => true, probeFullDiskAccess: () => { throw new Error("unavailable") } }))
    expect(fullDisk.check(command("files.stat", { path: "/Users/owner/file" }, "files.rw"), { scopes: ["files.rw"] })).toBe(false)
  })
})

describe("MacPermissions owner setup", () => {
  it("reports all four permission families and exact fixed Settings links without opening them", () => {
    const openExternal = vi.fn(async () => {})
    const permissions = new MacPermissions(options({ systemPreferences: { isTrustedAccessibilityClient: () => false, getMediaAccessStatus: () => "denied" }, probeAutomation: () => "denied", probeFullDiskAccess: () => "denied", shell: { openExternal } }))
    expect(permissions.probeAll(targets)).toEqual([
      { permission: "accessibility", status: "denied", settings: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility" },
      { permission: "screen-recording", status: "denied", settings: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture" },
      { permission: "automation", bundleId: "com.example.Editor", status: "denied", settings: "x-apple.systempreferences:com.apple.preference.security?Privacy_Automation" },
      { permission: "full-disk-access", status: "denied", settings: "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles" },
    ])
    expect(openExternal).not.toHaveBeenCalled()
  })

  it("never probes malformed setup bundle IDs", () => {
    const probeAutomation = vi.fn(() => "granted")
    const permissions = new MacPermissions(options({ probeAutomation }))
    const observations = permissions.probeAll([{ bundleId: 'com.example.App" & do shell script "bad' }])
    expect(observations.find(result => result.permission === "automation")?.status).toBe("unknown")
    expect(probeAutomation).not.toHaveBeenCalled()
  })

  it("opens only an exact whitelisted deep link from an explicit local owner action", async () => {
    const openExternal = vi.fn(async () => {})
    const permissions = new MacPermissions(options({ shell: { openExternal } }))
    expect(await permissions.openSettingsFromOwner("accessibility", { ownerInitiated: true })).toEqual({ ok: true })
    expect(openExternal).toHaveBeenCalledExactlyOnceWith("x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility")
    expect(await permissions.openSettingsFromOwner("https://evil.example" as "accessibility", { ownerInitiated: true })).toEqual({ ok: false })
    expect(await permissions.openSettingsFromOwner("automation", { ownerInitiated: false } as unknown as { ownerInitiated: true })).toEqual({ ok: false })
    expect(openExternal).toHaveBeenCalledTimes(1)
  })

  it("fails closed if the owner Settings opener is absent or rejects", async () => {
    expect(await new MacPermissions().openSettingsFromOwner("screen-recording", { ownerInitiated: true })).toEqual({ ok: false })
    const permissions = new MacPermissions(options({ shell: { openExternal: async () => { throw new Error("cannot open") } } }))
    expect(await permissions.openSettingsFromOwner("full-disk-access", { ownerInitiated: true })).toEqual({ ok: false })
  })
})
