import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { createServerTarget, SKILL_MARKER } from "../server-target"
import { CLI_ANYTHING } from "../registry"
import { serverToolPaths } from "../paths"
import type { Runner, RunResult } from "../runner"
import { AgentToolError } from "../types"

let home = ""
let skills = ""
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "gora-tools-"))
  skills = join(home, ".agents", "skills")
})
afterEach(() => rm(home, { recursive: true, force: true }))

const COMMIT = CLI_ANYTHING.git!.commit
const ok = (stdout = ""): RunResult => ({ code: 0, stdout, stderr: "" })

/** python3, git and the venv's pip replaced by a script that lays the same files down; every argv is recorded. */
function fakeRun(options: { python?: string; pipFails?: boolean } = {}) {
  const calls: string[][] = []
  const paths = serverToolPaths(home)
  let installed: string | null = null
  const run: Runner = async (file, args) => {
    calls.push([file, ...args])
    if (file === "python3" && args[0] === "--version") return options.python === "none" ? { code: null, stdout: "", stderr: "ENOENT" } : ok(options.python ?? "Python 3.11.2")
    if (file === "python3" && args[0] === "-m" && args[1] === "venv") {
      await mkdir(paths.bin, { recursive: true })
      await writeFile(join(paths.bin, "python"), "")
      await chmod(join(paths.bin, "python"), 0o755)
      return ok()
    }
    if (file === join(paths.bin, "python") && args[0] === "-m" && args[1] === "pip") {
      if (options.pipFails) return { code: 1, stdout: "", stderr: "ERROR: no matching distribution" }
      installed = "0.4.1"
      await writeFile(join(paths.bin, "cli-hub"), "#!/bin/sh\n")
      await chmod(join(paths.bin, "cli-hub"), 0o755)
      return ok()
    }
    if (file === join(paths.bin, "python") && args[0] === "-I") return installed ? ok(`${installed}\n`) : { code: 1, stdout: "", stderr: "not found" }
    if (file === "git") {
      const dir = args[1]!
      const sub = args.filter((arg) => !arg.startsWith("-c") && !arg.startsWith("protocol.") && !arg.startsWith("advice."))
      if (sub.includes("rev-parse")) return (await lstat(join(dir, ".fake-head")).catch(() => null)) ? ok(`${COMMIT}\n`) : { code: 128, stdout: "", stderr: "not a repo" }
      if (sub.includes("checkout")) {
        const w = async (rel: string, text: string) => { await mkdir(join(dir, rel, ".."), { recursive: true }); await writeFile(join(dir, rel), text) }
        await w("cli-hub-meta-skill/SKILL.md", "---\nname: cli-hub-meta-skill\n---\n")
        await w("codex-skill/SKILL.md", "---\nname: cli-anything\n---\n")
        await w("codex-skill/agents/openai.yaml", "interface: {}\n")
        await w("cli-anything-plugin/HARNESS.md", "# harness\n")
        await w("cli-anything-plugin/commands/refine.md", "refine")
        await w("cli-anything-plugin/commands/notes.txt", "skip me")
        await w("cli-anything-plugin/guides/g.md", "guide")
        await w("docs/PREVIEW_PROTOCOL.md", "protocol")
        for (const f of ["repl_skin.py", "preview_bundle.py", "skill_generator.py"]) await w(`cli-anything-plugin/${f}`, "#")
        await w("cli-anything-plugin/templates/SKILL.md.template", "tpl")
        await w(".fake-head", "x")
      }
      return ok()
    }
    return { code: 1, stdout: "", stderr: `unexpected ${file}` }
  }
  return { run, calls }
}

async function walk(dir: string): Promise<string[]> {
  const out: string[] = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    out.push(path)
    if (entry.isDirectory()) out.push(...(await walk(path)))
  }
  return out
}

const target = (run: Runner, extra: { isRoot?: () => boolean } = {}) => createServerTarget({ home, run, skillsDir: async () => { await mkdir(skills, { recursive: true }); return skills }, isRoot: extra.isRoot ?? (() => false) })

describe("the server installer", () => {
  it("installs the pinned package into a venv, the pinned commit as a checkout, and both skills as real folders", async () => {
    const fake = fakeRun()
    const adapter = target(fake.run)
    expect(await adapter.probe(CLI_ANYTHING)).toEqual({ version: null, current: false })
    await adapter.install(CLI_ANYTHING, { force: false })
    expect(await adapter.probe(CLI_ANYTHING)).toEqual({ version: "0.4.1", current: true })

    const pip = fake.calls.find((call) => call[1] === "-m" && call[2] === "pip")!
    expect(pip).toContain("cli-anything-hub==0.4.1")
    expect(pip.slice(pip.indexOf("--index-url"), pip.indexOf("--index-url") + 2)).toEqual(["--index-url", "https://pypi.org/simple"])
    expect(pip).toContain("--isolated")
    const fetch = fake.calls.find((call) => call.includes("fetch"))!
    expect(fetch.slice(-2)).toEqual(["origin", COMMIT])
    expect(fake.calls.some((call) => call.join(" ").includes("https://github.com/HKUDS/CLI-Anything"))).toBe(true)

    expect((await readdir(skills)).sort()).toEqual(["cli-anything", "cli-hub-meta-skill"])
    for (const path of await walk(skills)) expect((await lstat(path)).isSymbolicLink(), path).toBe(false)
    expect(JSON.parse(await readFile(join(skills, "cli-anything", SKILL_MARKER), "utf8"))).toEqual({ tool: "cli-anything", commit: COMMIT })
    expect((await readdir(join(skills, "cli-anything", "references", "commands")))).toEqual(["refine.md"])
    expect(await readFile(join(skills, "cli-anything", "scripts", "templates", "SKILL.md.template"), "utf8")).toBe("tpl")
    expect(await readFile(join(home, ".profile"), "utf8")).toContain(serverToolPaths(home).bin)
  })

  it("is idempotent: a second install runs no pip and no fetch", async () => {
    const fake = fakeRun()
    const adapter = target(fake.run)
    await adapter.install(CLI_ANYTHING, { force: false })
    const before = fake.calls.length
    await adapter.install(CLI_ANYTHING, { force: false })
    const second = fake.calls.slice(before)
    expect(second.some((call) => call.includes("pip"))).toBe(false)
    expect(second.some((call) => call.includes("fetch"))).toBe(false)
  })

  it("explains a missing or old python, and refuses to run as root", async () => {
    await expect(target(fakeRun({ python: "none" }).run).install(CLI_ANYTHING, { force: false })).rejects.toMatchObject({ code: "python-missing" })
    await expect(target(fakeRun({ python: "Python 3.9.6" }).run).install(CLI_ANYTHING, { force: false })).rejects.toMatchObject({ code: "python-old", detail: "3.9" })
    const fake = fakeRun()
    await expect(target(fake.run, { isRoot: () => true }).install(CLI_ANYTHING, { force: false })).rejects.toBeInstanceOf(AgentToolError)
    expect(fake.calls).toEqual([])
  })

  it("reports a pip failure with its output and leaves the skills alone", async () => {
    await expect(target(fakeRun({ pipFails: true }).run).install(CLI_ANYTHING, { force: false })).rejects.toMatchObject({ code: "pip-failed", detail: expect.stringContaining("no matching distribution") })
    expect(await readdir(skills).catch(() => [])).toEqual([])
  })

  it("never replaces a skill folder it did not install", async () => {
    await mkdir(join(skills, "cli-anything"), { recursive: true })
    await writeFile(join(skills, "cli-anything", "SKILL.md"), "owner's own skill")
    await expect(target(fakeRun().run).install(CLI_ANYTHING, { force: false })).rejects.toMatchObject({ code: "skills-failed" })
    expect(await readFile(join(skills, "cli-anything", "SKILL.md"), "utf8")).toBe("owner's own skill")
  })

  it("removes only what it installed", async () => {
    const adapter = target(fakeRun().run)
    await adapter.install(CLI_ANYTHING, { force: false })
    await mkdir(join(skills, "unslop"), { recursive: true })
    await writeFile(join(skills, "unslop", "SKILL.md"), "keep")
    await writeFile(join(home, ".profile"), `export KEEP=1\n${await readFile(join(home, ".profile"), "utf8")}`)
    await adapter.remove(CLI_ANYTHING)
    expect((await readdir(skills)).sort()).toEqual(["unslop"])
    expect(await readdir(home).then((names) => names.includes(".gora-tools"))).toBe(false)
    expect(await readFile(join(home, ".profile"), "utf8")).toBe("export KEEP=1\n")
  })

  it("keeps a link inside the checkout out of the skill", async () => {
    const fake = fakeRun()
    const inner: Runner = async (file, args, options) => {
      const result = await fake.run(file, args, options)
      if (file === "git" && args.includes("checkout")) {
        const dir = args[1]!
        await symlink("/etc/passwd", join(dir, "cli-anything-plugin", "commands", "evil.md"))
      }
      return result
    }
    await target(inner).install(CLI_ANYTHING, { force: false })
    expect(await readdir(join(skills, "cli-anything", "references", "commands"))).toEqual(["refine.md"])
  })
})
