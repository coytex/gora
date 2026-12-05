import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { findMacPython, createMacTarget } from "../mac-target"
import { macToolPaths } from "../paths"
import { CLI_ANYTHING } from "../registry"
import type { Runner } from "../runner"

const homes: string[] = []
afterEach(() => Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true }))))

const versions = (map: Record<string, string>, clt = false): Runner => async (file, args) => {
  if (file === "/usr/bin/xcode-select") return { code: clt ? 0 : 2, stdout: "", stderr: "" }
  if (args[0] === "--version" && map[file]) return { code: 0, stdout: `Python ${map[file]}\n`, stderr: "" }
  return { code: 1, stdout: "", stderr: "" }
}
const present = (...paths: string[]) => async (path: string) => paths.includes(path)

describe("the Mac installer", () => {
  it("lives in Application Support/Gora/agent-tools", () => {
    expect(macToolPaths("/Users/o").venv).toBe("/Users/o/Library/Application Support/Gora/agent-tools/venv")
    expect(macToolPaths("/Users/o").bin).toBe("/Users/o/Library/Application Support/Gora/agent-tools/venv/bin")
  })

  it("picks a Python 3.10+ and skips an older one", async () => {
    const run = versions({ "/opt/homebrew/bin/python3.9": "3.9.1", "/usr/local/bin/python3": "3.12.4" })
    expect(await findMacPython(run, CLI_ANYTHING, present("/opt/homebrew/bin/python3.9", "/usr/local/bin/python3"))).toBe("/usr/local/bin/python3")
  })

  it("says what to install when Python is missing or too old, and runs nothing else", async () => {
    await expect(findMacPython(versions({}), CLI_ANYTHING, present())).rejects.toMatchObject({ code: "python-missing" })
    await expect(findMacPython(versions({ "/usr/bin/python3": "3.9.6" }, true), CLI_ANYTHING, present("/usr/bin/python3"))).rejects.toMatchObject({ code: "python-old", detail: "3.9" })
    // The system stub is not consulted without the Command Line Tools (it would open an install dialog).
    await expect(findMacPython(versions({ "/usr/bin/python3": "3.11.0" }, false), CLI_ANYTHING, present("/usr/bin/python3"))).rejects.toMatchObject({ code: "python-missing" })
  })

  it("does not touch the disk when Python is missing", async () => {
    const home = await mkdtemp(join(tmpdir(), "gora-mac-"))
    homes.push(home)
    const calls: string[][] = []
    const run: Runner = async (file, args) => { calls.push([file, ...args]); return { code: 1, stdout: "", stderr: "" } }
    const adapter = createMacTarget({ home, run, isExecutable: async () => false })
    await expect(adapter.install(CLI_ANYTHING, { force: false })).rejects.toMatchObject({ code: "python-missing" })
    expect(calls.every((call) => call[0] === "/usr/bin/xcode-select")).toBe(true)
  })
})
