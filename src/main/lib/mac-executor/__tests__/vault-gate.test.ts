import { describe, expect, it } from "vitest"
import {
  DefaultVaultGate,
  isVaultQuiescent,
  type VaultGate,
  type VaultState,
} from "../vault-gate"

describe("Mac executor vault gate", () => {
  it("blocks admission until a real vault service supplies its state", () => {
    const gate: VaultGate = new DefaultVaultGate()
    expect(gate.state()).toEqual({ state: "unknown" })
    expect(isVaultQuiescent(gate.state())).toBe(false)
  })

  it("does not preserve mutations of the unavailable service state", () => {
    const gate = new DefaultVaultGate()
    const first = gate.state()
    Object.assign(first, {
      state: "locked",
      privateVolume: { mounted: false, pendingWrites: 0, openHandles: 0 },
    })
    expect(isVaultQuiescent(gate.state())).toBe(false)
  })

  it.each([
    ["locked", false, 0, 0, true],
    ["locked", false, 0, 1, false],
    ["locked", false, 1, 0, false],
    ["locked", false, 1, 1, false],
    ["locked", true, 0, 0, false],
    ["locked", true, 0, 1, false],
    ["locked", true, 1, 0, false],
    ["locked", true, 1, 1, false],
    ["unlocked", false, 0, 0, false],
    ["unlocked", false, 0, 1, false],
    ["unlocked", false, 1, 0, false],
    ["unlocked", false, 1, 1, false],
    ["unlocked", true, 0, 0, false],
    ["unlocked", true, 0, 1, false],
    ["unlocked", true, 1, 0, false],
    ["unlocked", true, 1, 1, false],
  ] as const)(
    "checks state=%s, mounted=%s, pendingWrites=%i, openHandles=%i",
    (state, mounted, pendingWrites, openHandles, expected) => {
      expect(isVaultQuiescent({
        state,
        privateVolume: { mounted, pendingWrites, openHandles },
      })).toBe(expected)
    },
  )

  it("fails closed for an unknown vault state", () => {
    expect(isVaultQuiescent({ state: "unknown" })).toBe(false)
  })

  it.each([
    ["missing state", undefined],
    ["null state", null],
    ["primitive state", "locked"],
    ["array state", []],
    ["missing discriminator", {}],
    ["unknown discriminator", { state: "ready" }],
    ["missing private volume", { state: "locked" }],
    ["null private volume", { state: "locked", privateVolume: null }],
    ["primitive private volume", { state: "locked", privateVolume: false }],
    ["empty private volume", { state: "locked", privateVolume: {} }],
    ["unknown state with a quiet volume", {
      state: "unknown",
      privateVolume: { mounted: false, pendingWrites: 0, openHandles: 0 },
    }],
    ["array posing as state", Object.assign([], {
      state: "locked",
      privateVolume: { mounted: false, pendingWrites: 0, openHandles: 0 },
    })],
    ["array posing as private volume", {
      state: "locked",
      privateVolume: Object.assign([], { mounted: false, pendingWrites: 0, openHandles: 0 }),
    }],
  ])("fails closed for %s", (_name, state) => {
    expect(isVaultQuiescent(state as VaultState)).toBe(false)
  })

  it.each([
    ["mounted", undefined],
    ["mounted", null],
    ["mounted", 0],
    ["mounted", "false"],
    ["pendingWrites", undefined],
    ["pendingWrites", null],
    ["pendingWrites", "0"],
    ["pendingWrites", false],
    ["pendingWrites", -1],
    ["pendingWrites", 0.5],
    ["pendingWrites", Number.NaN],
    ["pendingWrites", Number.POSITIVE_INFINITY],
    ["openHandles", undefined],
    ["openHandles", null],
    ["openHandles", "0"],
    ["openHandles", false],
    ["openHandles", -1],
    ["openHandles", 0.5],
    ["openHandles", Number.NaN],
    ["openHandles", Number.POSITIVE_INFINITY],
  ])("fails closed for malformed %s=%s", (field, value) => {
    const state = {
      state: "locked",
      privateVolume: { mounted: false, pendingWrites: 0, openHandles: 0, [field]: value },
    }
    expect(isVaultQuiescent(state as VaultState)).toBe(false)
  })

  it("fails closed when runtime state access throws", () => {
    const state = Object.defineProperty({}, "state", {
      get() { throw new Error("Vault state unavailable") },
    })
    expect(isVaultQuiescent(state as VaultState)).toBe(false)
  })
})
