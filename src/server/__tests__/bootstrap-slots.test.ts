import { mkdtempSync, existsSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { BootstrapCodeIssuer } from "../bootstrap"

const context = { memberId: "m1", inviteId: "i1", deviceLimit: 2 }
const make = () => new BootstrapCodeIssuer({ file: join(mkdtempSync(join(tmpdir(), "gora-slots-")), "bootstrap-code"), log: () => {} })

describe("bootstrap code slots", () => {
  it("an invite code does not replace a waiting owner code, and the reverse", () => {
    const issuer = make()
    const owner = issuer.issueInBand()
    const invited = issuer.issueInBand(context)
    expect(existsSync(issuer.file) && readFileSync(issuer.file, "utf8").trim()).toBe(owner.code)
    const owner2 = issuer.issueInBand()
    expect(issuer.redeem(invited.code)).toBe("ok")
    expect(issuer.takeContext()).toEqual(context)
    expect(issuer.redeem(owner2.code)).toBe("ok")
    expect(issuer.takeContext()).toBeNull()
    expect(issuer.redeem(owner.code)).toBe("none")
  })

  it("an invite code is single use and expires on its own", () => {
    let now = 1_000
    const issuer = new BootstrapCodeIssuer({ file: join(mkdtempSync(join(tmpdir(), "gora-slots-")), "bootstrap-code"), now: () => now, ttlMs: 100, log: () => {} })
    const a = issuer.issueInBand(context)
    expect(issuer.redeem(a.code)).toBe("ok")
    expect(issuer.redeem(a.code)).toBe("none")
    const b = issuer.issueInBand(context)
    now += 101
    expect(issuer.redeem(b.code)).toBe("none")
  })
})
