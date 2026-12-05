/**
 * The project checks an integration runs (`pnpm run typecheck`, ...): a failed
 * check always says why. On Nov 8 every check on the server came back
 * `ok: false` with an empty output, because the package manager was not
 * installed and a missing binary has no stderr.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { describeCheckFailure, runProjectCheck } from "../git"

let project: string

beforeAll(() => {
  project = mkdtempSync(join(tmpdir(), "gora-checks-"))
  writeFileSync(join(project, "silent-fail.js"), "process.exit(3)\n")
  writeFileSync(join(project, "loud-fail.js"), "console.log('compiled 12 files'); console.error('TS2322: wrong type'); process.exit(2)\n")
  writeFileSync(join(project, "pass.js"), "console.log('all good')\n")
})

afterAll(() => {
  rmSync(project, { recursive: true, force: true })
})

describe("integration project checks", () => {
  it("names a package manager that is not installed", async () => {
    const result = await runProjectCheck(project, "gora-no-such-package-manager run typecheck")
    expect(result.ok).toBe(false)
    expect(result.output).toContain("command not found: gora-no-such-package-manager")
  })

  it("says the project folder is gone instead of blaming the command", async () => {
    const result = await runProjectCheck(join(project, "missing"), `${process.execPath} pass.js`)
    expect(result.ok).toBe(false)
    expect(result.output).toContain("project folder not found")
  })

  it("reports a command that failed without printing anything", async () => {
    const result = await runProjectCheck(project, `${process.execPath} silent-fail.js`)
    expect(result.ok).toBe(false)
    expect(result.output).toContain("Command failed")
  })

  it("keeps the command's own output when it has one", async () => {
    const result = await runProjectCheck(project, `${process.execPath} loud-fail.js`)
    expect(result).toMatchObject({ ok: false })
    expect(result.output).toContain("compiled 12 files")
    expect(result.output).toContain("TS2322: wrong type")
    expect(result.output).not.toContain("Command failed")
  })

  it("passes a check that exits cleanly", async () => {
    expect(await runProjectCheck(project, `${process.execPath} pass.js`)).toEqual({
      command: `${process.execPath} pass.js`,
      ok: true,
      output: "all good",
    })
  })

  it("falls back to the error message when stderr is an empty string", () => {
    expect(describeCheckFailure(project, "npm run test", { stdout: "", stderr: "", message: "Command failed: npm run test" })).toBe("Command failed: npm run test")
  })
})
