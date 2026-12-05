import { describe, expect, it } from "vitest"
import { macAppFromExecPath, parseCodesignField, parseDesignatedRequirement, verifyMacBundle, type Exec } from "../mac-verify"

const dv = (id: string, team: string) => `Executable=/x\nIdentifier=${id}\nFormat=app bundle\nTeamIdentifier=${team}\n`
const dr = (req: string) => `# designated => ${req}\ndesignated => ${req}\n`

function fakeExec(apps: Record<string, { id: string; team: string; req: string; verifyFails?: boolean }>): Exec {
  return async (_file, args) => {
    const app = args[args.length - 1]!
    const a = apps[app]
    if (!a) throw new Error("no such app")
    if (args.includes("--verify")) { if (a.verifyFails) throw new Error("a sealed resource is missing or invalid\nextra"); return { stdout: "", stderr: "" } }
    if (args.includes("-r-")) return { stdout: "", stderr: dr(a.req) }
    return { stdout: "", stderr: dv(a.id, a.team) }
  }
}

const REQ = 'identifier "home.gora.app" and certificate root = H"59d6"'

describe("macOS bundle checks", () => {
  it("parses codesign output", () => {
    expect(parseDesignatedRequirement(dr(REQ))).toBe(REQ)
    expect(parseCodesignField(dv("home.gora.app", "not set"), "TeamIdentifier")).toBe("")
    expect(parseCodesignField(dv("home.gora.app", "ABCDE12345"), "TeamIdentifier")).toBe("ABCDE12345")
    expect(macAppFromExecPath("/Applications/Gora.app/Contents/MacOS/Gora")).toBe("/Applications/Gora.app")
    expect(macAppFromExecPath("/usr/local/bin/node")).toBeNull()
  })
  it("accepts a bundle with the same identity", async () => {
    const exec = fakeExec({ "/run.app": { id: "home.gora.app", team: "not set", req: REQ }, "/new.app": { id: "home.gora.app", team: "not set", req: REQ } })
    expect(await verifyMacBundle(exec, "/run.app", "/new.app")).toEqual({ ok: true })
  })
  it("refuses a broken seal, another identifier, another team, another requirement", async () => {
    const run = { id: "home.gora.app", team: "not set", req: REQ }
    expect(await verifyMacBundle(fakeExec({ "/run.app": run, "/new.app": { ...run, verifyFails: true } }), "/run.app", "/new.app")).toMatchObject({ ok: false, reason: expect.stringContaining("verify failed") })
    expect(await verifyMacBundle(fakeExec({ "/run.app": run, "/new.app": { ...run, id: "evil.app" } }), "/run.app", "/new.app")).toMatchObject({ ok: false, reason: expect.stringContaining("identifier") })
    expect(await verifyMacBundle(fakeExec({ "/run.app": run, "/new.app": { ...run, team: "ABCDE12345" } }), "/run.app", "/new.app")).toMatchObject({ ok: false, reason: expect.stringContaining("Team ID") })
    expect(await verifyMacBundle(fakeExec({ "/run.app": run, "/new.app": { ...run, req: 'identifier "home.gora.app" and certificate root = H"other"' } }), "/run.app", "/new.app")).toMatchObject({ ok: false, reason: expect.stringContaining("designated requirement") })
  })
})
