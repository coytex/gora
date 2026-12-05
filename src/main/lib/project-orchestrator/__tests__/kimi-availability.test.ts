import { describe, expect, it, vi } from "vitest"

vi.mock("electron", () => ({
  safeStorage: {
    isEncryptionAvailable: () => false,
  },
}))

import { installRuntime } from "../../../runtime"
import { createTestRuntime } from "../../../runtime/testing"
import { buildProviderAvailability } from "../../provider-availability"

installRuntime(createTestRuntime({ profileRoot: "/tmp", isPackaged: true }))

describe("Kimi CLI availability", () => {
  it("is unavailable as a missing runtime when the CLI is missing", () => {
    const snapshot = buildProviderAvailability({ kimiCli: { installed: false, loggedIn: false } })
    expect(snapshot.providers.kimi).toMatchObject({
      available: false,
      reason: "runtime-missing",
    })
    expect(snapshot.providers.kimi.detail).toContain("not installed")
  })

  it("asks for sign-in when installed but not logged in", () => {
    const snapshot = buildProviderAvailability({ kimiCli: { installed: true, loggedIn: false } })
    expect(snapshot.providers.kimi).toMatchObject({ available: false, reason: "not-configured" })
    expect(snapshot.providers.kimi.detail).toContain("Not signed in")
  })

  it("is available once installed and logged in", () => {
    const snapshot = buildProviderAvailability({ kimiCli: { installed: true, loggedIn: true } })
    expect(snapshot.providers.kimi.available).toBe(true)
    expect(snapshot.availableProviderIds).toContain("kimi")
  })
})
