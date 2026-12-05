/**
 * One skills folder for every agent: `~/.agents/skills` in the home of the
 * process that runs agents. Codex and Kimi read it themselves; Claude reads
 * `~/.claude/skills` (linked into each run's CLAUDE_CONFIG_DIR), so Gora keeps
 * that pointing here. A missing `~/.claude/skills` becomes a link to the
 * shared folder; the skills of a real `~/.claude/skills` folder (an older
 * install) are linked into the shared folder one by one.
 *
 * A real file or folder is never deleted or replaced: the only changes are
 * the shared folder itself, links that are missing, and dropping links into
 * `~/.claude/skills` whose target is gone.
 */
import { lstat, mkdir, readdir, readlink, realpath, stat, symlink, unlink } from "node:fs/promises"
import { homedir } from "node:os"
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path"
import { claudeHomePath } from "../claude-home"
import { createLogger } from "../log"

const log = createLogger("agent-skills")
const DIR_LINK = process.platform === "win32" ? "junction" : "dir"

/** `~/.agents/skills` */
export function sharedSkillsDir(): string {
  return join(homedir(), ".agents", "skills")
}

/**
 * - linked: `~/.claude/skills` is the shared folder (a link to it);
 * - mirrored: it is a real folder whose skills are linked into the shared one;
 * - unavailable: the layout could not be ensured (the reason is logged).
 */
export type SharedSkillsLayoutKind = "linked" | "mirrored" | "unavailable"

export interface SharedSkillsLayout {
  layout: SharedSkillsLayoutKind
  sharedDir: string
  claudeDir: string
  /** Links made by this run. */
  linked: string[]
  /** Dangling links into `~/.claude/skills` removed by this run. */
  removed: string[]
}

let lastRun: Promise<unknown> = Promise.resolve()

/**
 * Ensure the shared layout. Safe to call at any time and from anywhere
 * (startup, the installer, Settings, after every skill change): runs one at a
 * time, a second run changes nothing, and it never throws (a failure is logged
 * and reported as "unavailable").
 */
export function ensureSharedSkillsLayout(): Promise<SharedSkillsLayout> {
  const run = lastRun.then(ensureLayout, ensureLayout)
  lastRun = run.catch(() => undefined)
  return run
}

async function ensureLayout(): Promise<SharedSkillsLayout> {
  const changes = { linked: [] as string[], removed: [] as string[] }
  let sharedDir = ""
  let claudeDir = ""
  try {
    sharedDir = sharedSkillsDir()
    claudeDir = claudeHomePath("skills")
    const layout = await arrange(sharedDir, claudeDir, changes)
    return { layout, sharedDir, claudeDir, ...changes }
  } catch (error) {
    log.warn("shared skills folder unavailable:", error)
    return { layout: "unavailable", sharedDir, claudeDir, ...changes }
  }
}

async function arrange(
  sharedDir: string,
  claudeDir: string,
  changes: { linked: string[]; removed: string[] },
): Promise<SharedSkillsLayoutKind> {
  await mkdir(sharedDir, { recursive: true })
  let layout: SharedSkillsLayoutKind
  if (!(await lstatIfExists(claudeDir)) && (await linkClaudeDir(sharedDir, claudeDir))) {
    changes.linked.push(claudeDir)
    layout = "linked"
  } else if (await sameFolder(claudeDir, sharedDir)) {
    layout = "linked"
  } else if ((await stat(claudeDir).catch(() => null))?.isDirectory()) {
    // An older real folder (or the owner's link to another folder) stays as it is.
    await linkSkills(claudeDir, sharedDir, changes.linked)
    layout = "mirrored"
  } else {
    log.warn(`${claudeDir} is neither a folder nor a link to one: Claude does not see the shared skills`)
    return "unavailable"
  }
  await dropDanglingLinks(sharedDir, claudeDir, changes.removed)
  return layout
}

/** Make `claudeDir` the link to the shared folder; false when something else made it first (another process). */
async function linkClaudeDir(sharedDir: string, claudeDir: string): Promise<boolean> {
  await mkdir(dirname(claudeDir), { recursive: true })
  try {
    await symlink(sharedDir, claudeDir, DIR_LINK)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false
    throw error
  }
}

/**
 * Link every skill folder of `from` into `into`, unless that name is taken
 * there. Hidden folders are skipped: the installer writes a skill into
 * `.<name>.installing-…` before renaming it into place.
 */
async function linkSkills(from: string, into: string, linked: string[]): Promise<void> {
  for (const name of (await readdir(from)).sort()) {
    if (name.startsWith(".")) continue
    const source = join(from, name)
    const target = join(into, name)
    try {
      if (!(await isFile(join(source, "SKILL.md"))) || (await lstatIfExists(target))) continue
      await symlink(source, target, DIR_LINK)
      linked.push(target)
    } catch (error) {
      log.warn(`could not link skill ${name}:`, error)
    }
  }
}

/** Drop the links of the shared folder that point into `claudeDir` at something that is gone. */
async function dropDanglingLinks(sharedDir: string, claudeDir: string, removed: string[]): Promise<void> {
  // Only tidying: the layout is in place even when the shared folder cannot be listed.
  const names = await readdir(sharedDir).catch((error) => {
    log.warn(`could not list ${sharedDir}:`, error)
    return [] as string[]
  })
  for (const name of names.sort()) {
    const link = join(sharedDir, name)
    try {
      if (!(await lstat(link)).isSymbolicLink()) continue
      if (!isInside(claudeDir, resolve(sharedDir, await readlink(link))) || (await targetExists(link))) continue
      await unlink(link)
      removed.push(link)
    } catch (error) {
      log.warn(`could not check link ${link}:`, error)
    }
  }
}

async function lstatIfExists(path: string) {
  try {
    return await lstat(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null
    throw error
  }
}

async function sameFolder(a: string, b: string): Promise<boolean> {
  try {
    return (await realpath(a)) === (await realpath(b))
  } catch {
    return false
  }
}

async function isFile(path: string): Promise<boolean> {
  return (await stat(path).catch(() => null))?.isFile() ?? false
}

/** False only when the target is gone: missing, or a link loop (an old per-skill link after the switch to "linked"). */
async function targetExists(link: string): Promise<boolean> {
  try {
    await stat(link)
    return true
  } catch (error) {
    return !["ENOENT", "ENOTDIR", "ELOOP"].includes((error as NodeJS.ErrnoException).code ?? "")
  }
}

/** `path` lies strictly inside `parent` (lexically). */
function isInside(parent: string, path: string): boolean {
  const rel = relative(parent, path)
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}
