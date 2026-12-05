/**
 * The server target: a pinned checkout, a managed venv with cli-hub, the skills
 * in the shared skills folder, and a PATH line for login shells.
 *
 * Skills are copied as real folders (never links), so the private-execution
 * attestation, which refuses directory links outside its allowed roots, passes
 * them. A skill folder carries a marker file; only a folder with the marker is
 * ever replaced or deleted.
 */
import { lstat, mkdir, readdir, readFile, rename, rm, writeFile, copyFile } from "node:fs/promises"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { randomBytes } from "node:crypto"
import { ensureSharedSkillsLayout, sharedSkillsDir } from "../agent-skills/shared-skills"
import { createLogger } from "../log"
import { checkoutDir, serverToolPaths, type ToolPaths } from "./paths"
import { assertSpecSafe } from "./registry"
import { createRunner, isAtLeast, parsePythonVersion, tail, type Runner } from "./runner"
import { AgentToolError, type AgentToolAdapter, type AgentToolSkill, type AgentToolSpec } from "./types"
import { ensureVenv, installPackages, probeVenv } from "./venv"

const log = createLogger("agent-tools")
const MINUTE = 60_000
export const SKILL_MARKER = ".gora-tool.json"
const PROFILE_BEGIN = "# >>> gora agent tools >>>"
const PROFILE_END = "# <<< gora agent tools <<<"

export interface ServerTargetOptions {
  home?: string
  run?: Runner
  /** Default: refuse to run as root. */
  isRoot?: () => boolean
  /** Default: the shared skills folder of this process (`~/.agents/skills`), after making sure the Claude link exists. */
  skillsDir?: () => Promise<string>
}

interface Marker {
  tool: string
  commit: string
}

export function createServerTarget(options: ServerTargetOptions = {}): AgentToolAdapter {
  const home = options.home ?? homedir()
  const paths = serverToolPaths(home)
  const run = options.run ?? createRunner(home)
  const isRoot = options.isRoot ?? (() => typeof process.getuid === "function" && process.getuid() === 0)
  const skillsDir =
    options.skillsDir ??
    (async () => {
      await ensureSharedSkillsLayout()
      return sharedSkillsDir()
    })

  return {
    target: "server",

    async probe(spec) {
      const venv = await probeVenv(run, paths, spec)
      let current = venv.current
      if (current && spec.skills?.length && spec.git) {
        const dir = await skillsDir().catch(() => null)
        for (const skill of spec.skills) {
          const marker = dir ? await readMarker(join(dir, skill.name)) : null
          if (!marker || marker.tool !== spec.id || marker.commit !== spec.git.commit) current = false
        }
      }
      return { version: venv.version, current }
    },

    async install(spec, { force }) {
      assertSpecSafe(spec)
      if (isRoot()) throw new AgentToolError("root-refused", "pip is never run as root")
      const python = await findPython(run, spec)
      await mkdir(paths.root, { recursive: true })
      await ensureVenv(run, python, paths)
      const venv = await probeVenv(run, paths, spec)
      if (force || !venv.current) await installPackages(run, paths, spec, force)
      if (spec.git && spec.skills?.length) {
        const checkout = await ensureCheckout(run, paths, spec)
        await installSkills(spec, checkout, await skillsDir().catch((error) => {
          throw new AgentToolError("skills-failed", error instanceof Error ? error.message : String(error))
        }))
        await pruneCheckouts(paths, spec)
      }
      await writeProfilePath(home, paths).catch((error) => log.warn("agent tools: could not update ~/.profile:", error))
    },

    async remove(spec) {
      const dir = await skillsDir().catch(() => null)
      if (dir) for (const skill of spec.skills ?? []) await removeSkill(dir, skill, spec.id)
      // Managed paths only: the tool's checkouts and the venv, then the root when nothing else is in it.
      await rm(join(paths.root, spec.id), { recursive: true, force: true })
      await rm(paths.venv, { recursive: true, force: true })
      if ((await readdir(paths.root).catch(() => ["?"])).length === 0) {
        await rm(paths.root, { recursive: true, force: true })
        await removeProfilePath(home).catch((error) => log.warn("agent tools: could not update ~/.profile:", error))
      }
    },
  }
}

async function findPython(run: Runner, spec: AgentToolSpec): Promise<string> {
  const result = await run("python3", ["--version"], { timeoutMs: 15_000 })
  const version = result.code === 0 ? parsePythonVersion(result.stdout || result.stderr) : null
  if (!version) throw new AgentToolError("python-missing")
  if (!isAtLeast(version, spec.python.min)) throw new AgentToolError("python-old", `${version.join(".")}`)
  return "python3"
}

/** The pinned commit in `~/.gora-tools/<tool>/<commit>`, fetched by hash and verified. */
async function ensureCheckout(run: Runner, paths: ToolPaths, spec: AgentToolSpec): Promise<string> {
  const git = spec.git!
  const dir = checkoutDir(paths, spec.id, git.commit)
  const head = await run("git", ["-C", dir, "rev-parse", "HEAD"], { timeoutMs: 15_000 })
  if (head.code === 0 && head.stdout.trim() === git.commit) return dir
  await rm(dir, { recursive: true, force: true })
  await mkdir(dir, { recursive: true })
  const steps: string[][] = [
    ["init", "-q"],
    ["remote", "add", "origin", git.repo],
    ["-c", "protocol.allow=never", "-c", "protocol.https.allow=always", "fetch", "-q", "--depth", "1", "origin", git.commit],
    ["-c", "advice.detachedHead=false", "checkout", "-q", "FETCH_HEAD"],
  ]
  for (const args of steps) {
    const result = await run("git", ["-C", dir, ...args], { timeoutMs: 5 * MINUTE })
    if (result.code !== 0) {
      await rm(dir, { recursive: true, force: true })
      throw new AgentToolError("git-failed", tail(result.stderr || result.stdout))
    }
  }
  const verified = await run("git", ["-C", dir, "rev-parse", "HEAD"], { timeoutMs: 15_000 })
  if (verified.code !== 0 || verified.stdout.trim() !== git.commit) {
    await rm(dir, { recursive: true, force: true })
    throw new AgentToolError("git-failed", "the fetched commit is not the pinned one")
  }
  return dir
}

/** Old pinned checkouts of this tool go once the new one is in place (only 40-hex folders under the tool's own folder). */
async function pruneCheckouts(paths: ToolPaths, spec: AgentToolSpec): Promise<void> {
  const parent = join(paths.root, spec.id)
  for (const name of await readdir(parent).catch(() => [] as string[])) {
    if (/^[0-9a-f]{40}$/.test(name) && name !== spec.git!.commit) await rm(join(parent, name), { recursive: true, force: true })
  }
}

async function readMarker(skillDir: string): Promise<Marker | null> {
  try {
    const parsed = JSON.parse(await readFile(join(skillDir, SKILL_MARKER), "utf8")) as Partial<Marker>
    return typeof parsed.tool === "string" && typeof parsed.commit === "string" ? { tool: parsed.tool, commit: parsed.commit } : null
  } catch {
    return null
  }
}

/** Build the skill in a hidden staging folder, then swap it in. A folder without our marker is never touched. */
async function installSkills(spec: AgentToolSpec, checkout: string, skillsDir: string): Promise<void> {
  await mkdir(skillsDir, { recursive: true })
  for (const skill of spec.skills ?? []) {
    const target = join(skillsDir, skill.name)
    const existing = await lstat(target).catch(() => null)
    if (existing) {
      const marker = existing.isDirectory() ? await readMarker(target) : null
      if (marker?.tool !== spec.id) throw new AgentToolError("skills-failed", `${skill.name} already exists and is not managed by Gora`)
    }
    const staging = join(skillsDir, `.${skill.name}.installing-${randomBytes(4).toString("hex")}`)
    try {
      await buildSkill(skill, checkout, staging)
      const marker: Marker = { tool: spec.id, commit: spec.git!.commit }
      await writeFile(join(staging, SKILL_MARKER), JSON.stringify(marker))
      if (existing) await rm(target, { recursive: true, force: true })
      await rename(staging, target)
    } catch (error) {
      await rm(staging, { recursive: true, force: true }).catch(() => undefined)
      throw error instanceof AgentToolError ? error : new AgentToolError("skills-failed", error instanceof Error ? error.message : String(error))
    }
  }
}

async function buildSkill(skill: AgentToolSkill, checkout: string, staging: string): Promise<void> {
  await mkdir(staging, { recursive: true })
  for (const rule of skill.copy) {
    const from = join(checkout, rule.from)
    const info = await lstat(from).catch(() => null)
    if (!info) throw new AgentToolError("skills-failed", `${rule.from} is missing in the pinned checkout`)
    if (info.isSymbolicLink()) throw new AgentToolError("skills-failed", `${rule.from} is a link`)
    if (info.isDirectory()) {
      await mkdir(join(staging, rule.to), { recursive: true })
      for (const entry of await readdir(from, { withFileTypes: true })) {
        // Regular files only: a link in the checkout is never copied.
        if (!entry.isFile() || (rule.ext !== undefined && !entry.name.endsWith(rule.ext))) continue
        await copyFile(join(from, entry.name), join(staging, rule.to, entry.name))
      }
    } else if (info.isFile()) {
      await mkdir(dirname(join(staging, rule.to)), { recursive: true })
      await copyFile(from, join(staging, rule.to))
    }
  }
  if (!(await lstat(join(staging, "SKILL.md")).catch(() => null))?.isFile()) throw new AgentToolError("skills-failed", `${skill.name} has no SKILL.md`)
}

async function removeSkill(skillsDir: string, skill: AgentToolSkill, toolId: string): Promise<void> {
  const target = join(skillsDir, skill.name)
  const info = await lstat(target).catch(() => null)
  if (!info?.isDirectory()) return
  if ((await readMarker(target))?.tool === toolId) await rm(target, { recursive: true, force: true })
}

/**
 * Login shells (`bash -lc`) rebuild PATH from /etc/profile and drop the one the
 * server passes in; a marked block in ~/.profile puts the managed bin folder
 * back. Only that block is ever written or removed.
 */
export function profileBlock(bin: string): string {
  return `${PROFILE_BEGIN}\ncase ":$PATH:" in *":${bin}:"*) ;; *) [ -d "${bin}" ] && PATH="$PATH:${bin}" ;; esac\nexport PATH\n${PROFILE_END}\n`
}

export function replaceProfileBlock(current: string, block: string | null): string {
  const start = current.indexOf(PROFILE_BEGIN)
  const end = current.indexOf(PROFILE_END)
  let rest = current
  if (start !== -1 && end > start) rest = current.slice(0, start) + current.slice(end + PROFILE_END.length).replace(/^\n/, "")
  if (block === null) return rest
  return `${rest}${rest && !rest.endsWith("\n") ? "\n" : ""}${block}`
}

async function writeProfilePath(home: string, paths: ToolPaths): Promise<void> {
  const file = join(home, ".profile")
  const current = await readFile(file, "utf8").catch(() => "")
  const next = replaceProfileBlock(current, profileBlock(paths.bin))
  if (next !== current) await writeFile(file, next)
}

async function removeProfilePath(home: string): Promise<void> {
  const file = join(home, ".profile")
  const current = await readFile(file, "utf8").catch(() => null)
  if (current === null) return
  const next = replaceProfileBlock(current, null)
  if (next === current) return
  if (next.trim() === "") await rm(file, { force: true })
  else await writeFile(file, next)
}
