import { describe, expect, it, vi } from "vitest"
import { finishSelfTest, selfTestFileFrom, selfTestHandshake } from "../self-test"

describe("self-test (app side)", () => {
  it("only accepts the one fixed absolute file name", () => {
    expect(selfTestFileFrom({})).toBeNull()
    expect(selfTestFileFrom({ GORA_UPDATE_SELFTEST: "selftest.handshake" })).toBeNull()
    expect(selfTestFileFrom({ GORA_UPDATE_SELFTEST: "/home/u/.config/Gora/anything" })).toBeNull()
    expect(selfTestFileFrom({ GORA_UPDATE_SELFTEST: "/u/updates/selftest.handshake" })).toBe("/u/updates/selftest.handshake")
  })
  it("writes the handshake and exits 0, or exits 1 when it cannot write", () => {
    const write = vi.fn()
    const exit = vi.fn()
    finishSelfTest({ file: "/f", version: "0.0.114", build: 7, write, exit })
    expect(write).toHaveBeenCalledWith("/f", "gora-selftest ok 0.0.114+7")
    expect(exit).toHaveBeenCalledWith(0)
    expect(selfTestHandshake("1.2.3", 9)).toBe("gora-selftest ok 1.2.3+9")
    const exit2 = vi.fn()
    finishSelfTest({ file: "/f", version: "0.0.114", build: 7, write: () => { throw new Error("EACCES") }, exit: exit2 })
    expect(exit2).toHaveBeenCalledWith(1)
  })
})
