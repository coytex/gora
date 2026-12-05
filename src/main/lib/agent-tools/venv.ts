/** The managed venv, shared by the server and the Mac installer. Only this venv is ever written to by pip. */
import { constants } from "node:fs"
import { access } from "node:fs/promises"
import { join } from "node:path"
import { PYPI_INDEX_URL } from "./registry"
import { tail, type Runner } from "./runner"
import type { ToolPaths } from "./paths"
import { AgentToolError, type AgentToolSpec } from "./types"

const MINUTE = 60_000

export const venvPython = (paths: ToolPaths) => join(paths.bin, "python")

export async function ensureVenv(run: Runner, python: string, paths: ToolPaths): Promise<void> {
  if (await isExecutable(venvPython(paths))) return
  const result = await run(python, ["-m", "venv", paths.venv], { timeoutMs: 3 * MINUTE })
  if (result.code !== 0 || !(await isExecutable(venvPython(paths)))) throw new AgentToolError("venv-failed", tail(result.stderr || result.stdout))
}

/** `pip install name==version` for every pinned package, from PyPI only, into the managed venv. */
export async function installPackages(run: Runner, paths: ToolPaths, spec: AgentToolSpec, force: boolean): Promise<void> {
  const pins = spec.pypi.packages.map((pkg) => `${pkg.name}==${pkg.version}`)
  const args = [
    "-m", "pip", "--isolated", "--disable-pip-version-check", "install", "--no-input",
    "--index-url", PYPI_INDEX_URL,
    ...(force ? ["--upgrade", "--force-reinstall"] : ["--upgrade"]),
    ...pins,
  ]
  const result = await run(venvPython(paths), args, { timeoutMs: 10 * MINUTE })
  if (result.code !== 0) throw new AgentToolError("pip-failed", tail(result.stderr || result.stdout))
}

export async function installedVersion(run: Runner, paths: ToolPaths, name: string): Promise<string | null> {
  const code = "import importlib.metadata as m,sys\nprint(m.version(sys.argv[1]))"
  const result = await run(venvPython(paths), ["-I", "-c", code, name], { timeoutMs: 30_000 })
  const version = result.stdout.trim()
  return result.code === 0 && /^\d+(\.\d+)*/.test(version) ? version : null
}

/** What the venv holds against the pins: the first package's version, and whether every pin and command is in place. */
export async function probeVenv(run: Runner, paths: ToolPaths, spec: AgentToolSpec): Promise<{ version: string | null; current: boolean }> {
  let version: string | null = null
  let current = true
  for (const [index, pkg] of spec.pypi.packages.entries()) {
    const found = await installedVersion(run, paths, pkg.name)
    if (index === 0) version = found
    if (found !== pkg.version) current = false
  }
  for (const binary of spec.pypi.binaries) if (!(await isExecutable(join(paths.bin, binary)))) current = false
  return { version, current }
}

export async function isExecutable(path: string): Promise<boolean> {
  try {
    await access(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}
