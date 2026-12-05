/**
 * The Mac target: a venv in `~/Library/Application Support/Gora/agent-tools`
 * with cli-hub, so agent commands that run on this Mac (through the Mac
 * terminal tool) can call it. Skills are not installed here: agents read them
 * on the server.
 *
 * This is an owner-level setup step of the desktop app, not an agent grant: it
 * runs fixed argv built from the registry (no shell, no agent input), only
 * when Mac access is paired and the owner has not switched it off.
 */
import { mkdir, rm } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"
import { macToolPaths } from "./paths"
import { assertSpecSafe } from "./registry"
import { createRunner, isAtLeast, parsePythonVersion, type Runner } from "./runner"
import { AgentToolError, type AgentToolAdapter, type AgentToolSpec } from "./types"
import { ensureVenv, installPackages, isExecutable, probeVenv } from "./venv"

/** Where a python.org / Homebrew Python lives. /usr/bin/python3 is added only when the Command Line Tools exist (the stub otherwise opens an install dialog). */
const PYTHON_DIRS = ["/opt/homebrew/bin", "/usr/local/bin", "/Library/Frameworks/Python.framework/Versions/Current/bin"]
const PYTHON_NAMES = ["python3.13", "python3.12", "python3.11", "python3.10", "python3"]

export interface MacTargetOptions {
  home?: string
  run?: Runner
  /** Default: the candidates above, then /usr/bin/python3 when the Command Line Tools are installed. */
  isExecutable?: (path: string) => Promise<boolean>
}

export function createMacTarget(options: MacTargetOptions = {}): AgentToolAdapter {
  const home = options.home ?? homedir()
  const paths = macToolPaths(home)
  const run = options.run ?? createRunner(home)
  const executable = options.isExecutable ?? isExecutable

  return {
    target: "mac",

    probe: (spec) => probeVenv(run, paths, spec),

    async install(spec, { force }) {
      assertSpecSafe(spec)
      const python = await findMacPython(run, spec, executable)
      await mkdir(paths.root, { recursive: true })
      await ensureVenv(run, python, paths)
      const venv = await probeVenv(run, paths, spec)
      if (force || !venv.current) await installPackages(run, paths, spec, force)
    },

    async remove() {
      // The managed folder only; it holds nothing but the venv.
      await rm(paths.root, { recursive: true, force: true })
    },
  }
}

/** The first Python >= the tool's minimum; the owner-facing errors say what to install. */
export async function findMacPython(run: Runner, spec: AgentToolSpec, executable: (path: string) => Promise<boolean>): Promise<string> {
  const candidates: string[] = []
  for (const dir of PYTHON_DIRS) for (const name of PYTHON_NAMES) candidates.push(join(dir, name))
  if ((await run("/usr/bin/xcode-select", ["-p"], { timeoutMs: 10_000 })).code === 0) candidates.push("/usr/bin/python3")
  let oldest: [number, number] | null = null
  for (const candidate of candidates) {
    if (!(await executable(candidate))) continue
    const result = await run(candidate, ["--version"], { timeoutMs: 15_000 })
    const version = result.code === 0 ? parsePythonVersion(result.stdout || result.stderr) : null
    if (!version) continue
    if (isAtLeast(version, spec.python.min)) return candidate
    oldest = version
  }
  throw oldest ? new AgentToolError("python-old", oldest.join(".")) : new AgentToolError("python-missing")
}
