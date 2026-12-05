/**
 * Install an agent skill from a GitHub link.
 *
 * Accepted links: a repository (`https://github.com/o/r` or `o/r`), a folder
 * (`…/tree/<ref>/<path>`), a SKILL.md (`…/blob/<ref>/<path>/SKILL.md`) or its
 * raw.githubusercontent.com address. `<ref>` is a branch or tag (it may hold
 * slashes: the longest one the repository has wins) or a commit hash.
 *
 * Nothing big is downloaded before it is checked: one commit is fetched
 * without file contents (`--depth 1 --filter=blob:none`), the skills are found
 * in its file list, then only their SKILL.md files and, once one is chosen,
 * only that folder's files are fetched, each download stopped at its limit.
 * The skill is checked (YAML frontmatter with name and description, size,
 * file count, links) and copied without .git to `~/.claude/skills/<name>`
 * through a hidden temporary folder, so an installed skill is never half
 * written. That folder is the shared `~/.agents/skills` or is linked into it
 * (shared-skills.ts), so Claude, Codex and Kimi all read the skill. The source
 * is recorded in `.gora-source.json` as a plain GitHub link.
 *
 * Failures throw an Error with a Russian message for the owner; the Hub tool
 * and the router catch it.
 */
import { execFile } from "node:child_process"
import { randomBytes } from "node:crypto"
import { cp, lstat, mkdir, mkdtemp, readFile, readdir, readlink, realpath, rename, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { basename, extname, isAbsolute, join, relative, sep } from "node:path"
import { safeMatter as matter } from "../safe-matter"
import { claudeHomePath } from "../claude-home"
import { createLogger } from "../log"
import { ensureSharedSkillsLayout } from "./shared-skills"
import { tm } from "../i18n"

const log = createLogger("agent-skills")

const CLONE_TIMEOUT_MS = 120_000
const LIMIT_POLL_MS = 200
const GIT_OUTPUT_BYTES = 64 * 1024 * 1024
const SEARCH_DEPTH = 4
const MAX_SKILL_BYTES = 25 * 1024 * 1024
/** The commit and its folder list, without file contents. */
const MAX_TREE_BYTES = 64 * 1024 * 1024
const MAX_SKILL_FILES = 1000
const MAX_NAME_LENGTH = 64
const MAX_DESCRIPTION_LENGTH = 1024
const SOURCE_FILE = ".gora-source.json"
const SKIPPED_FOLDERS = new Set([".git", "node_modules"])
/** Git modes of the entries that are files: regular, executable, symlink. */
const FILE_MODES = new Set(["100644", "100755", "120000"])
const SCRIPT_EXTENSIONS = new Set([
  ".sh", ".bash", ".zsh", ".fish", ".py", ".js", ".mjs", ".cjs", ".ts", ".rb", ".pl", ".php", ".ps1", ".bat", ".cmd",
])

export interface SkillSource {
  /** `owner/repo` */
  repo: string
  cloneUrl: string
  /**
   * The link's parts after `tree`/`blob` (raw: after the repository): a branch,
   * tag or commit, then the folder. A branch may hold slashes, so where the ref
   * ends is known only from the repository's refs; [] is the default branch.
   */
  at: string[]
}

const OWNER = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/
const REPO = /^[A-Za-z0-9._-]{1,100}$/
const REF = /^[A-Za-z0-9_][A-Za-z0-9._+-]*$/
const FULL_COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i
const SHORT_COMMIT = /^[0-9a-f]{7,39}$/i

/** Read a GitHub skill link; anything else throws with a Russian message. */
export function parseSkillSource(link: string): SkillSource {
  const text = link.trim().replace(/\/+$/, "")
  const short = /^([^/\s:@]+)\/([^/\s:]+)$/.exec(text)
  if (short) return skillSource(text, short[1], short[2])
  let url: URL
  let parts: string[]
  try {
    url = new URL(/^(www\.)?github\.com\//i.test(text) ? `https://${text}` : text)
    parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent)
  } catch {
    throw unsupportedLink(text)
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw unsupportedLink(text)
  if (url.hostname === "github.com" || url.hostname === "www.github.com") {
    const [owner, repo, kind, ref, ...path] = parts
    if (kind === undefined) return skillSource(text, owner, repo)
    if (kind === "tree" && ref) return skillSource(text, owner, repo, [ref, ...path])
    if (kind === "blob" && ref) return skillSource(text, owner, repo, [ref, ...skillMdFolder(text, path)])
  } else if (url.hostname === "raw.githubusercontent.com") {
    // Raw links name the branch directly or as refs/heads/<branch> (refs/tags/<tag>).
    const [owner, repo, ...rest] = parts
    const at = rest[0] === "refs" && (rest[1] === "heads" || rest[1] === "tags") ? 2 : 0
    if (rest[at]) return skillSource(text, owner, repo, [rest[at], ...skillMdFolder(text, rest.slice(at + 1))])
  }
  throw unsupportedLink(text)
}

function skillSource(text: string, owner?: string, repo?: string, at: string[] = []): SkillSource {
  const name = repo?.replace(/\.git$/i, "")
  if (!owner || !name || !OWNER.test(owner) || !REPO.test(name) || /^\.+$/.test(name)) throw unsupportedLink(text)
  if (at.length && !REF.test(at[0])) throw unsupportedLink(text)
  // Parts arrive decoded: none may climb out of the checkout.
  if (at.some((part) => part === "." || part === ".." || /[\\/\0]/.test(part))) throw unsupportedLink(text)
  return { repo: `${owner}/${name}`, cloneUrl: `https://github.com/${owner}/${name}.git`, at }
}

/** The folder of a linked SKILL.md; a link to any other file is refused. */
function skillMdFolder(text: string, path: string[]): string[] {
  if (path.at(-1)?.toLowerCase() === "skill.md") return path.slice(0, -1)
  throw new Error(tm("srvFiles.skill.notSkillMdLink", { link: shownLink(text) }))
}

function unsupportedLink(text: string): Error {
  return new Error(tm("srvFiles.skill.unsupportedLink", { link: shownLink(text).slice(0, 200) }))
}

/** A link as it may be shown or stored: without a login, a token or a query. */
function shownLink(text: string): string {
  return text.replace(/^([a-z][a-z0-9+.-]*:\/\/)?[^/\s@]*@/i, "$1").replace(/[?#].*$/s, "")
}

/** A skill folder name: lowercase latin letters, digits and dashes, at most 64 characters ("" when nothing is left). */
export function sanitizeSkillName(name: string): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+/, "")
  return slug.slice(0, MAX_NAME_LENGTH).replace(/-+$/, "")
}

/**
 * `name` and `description` of a SKILL.md, read as plain YAML only: gray-matter
 * evaluates `---js` frontmatter with eval, so a SKILL.md whose opening `---`
 * names a language is not parsed at all (null).
 */
export function readSkillFrontmatter(raw: string): { name?: string; description?: string } | null {
  const text = raw.replace(/^﻿/, "")
  if (!/^---[ \t]*\r?\n/.test(text)) return null
  try {
    // Passing options also keeps gray-matter from caching every parsed text.
    const { data } = matter(text, { language: "yaml" })
    return { name: textValue(data.name), description: textValue(data.description) }
  } catch {
    return null
  }
}

function textValue(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined
}

export interface InstallSkillInput {
  url: string
  /** Picks one skill when the link holds several. */
  name?: string
  /** Replace an installed skill of the same name. */
  replace?: boolean
}

export interface SkillCandidate {
  name: string
  description: string
  /** The skill's folder inside the repository ("" is its root). */
  path: string
}

export type InstallSkillResult =
  | { status: "installed"; name: string; description: string; path: string; files: number; scripts: string[] }
  | { status: "choose"; candidates: SkillCandidate[] }
  | { status: "exists"; name: string; path: string }

export interface RemoteRef {
  /** `refs/heads/<branch>` or `refs/tags/<tag>` */
  name: string
  /** The commit it points at (a tag's commit, not the tag object). */
  commit: string
}

export interface RepoFile {
  /** `/`-separated, from the repository root. */
  path: string
  /** Git mode: 100644, 100755, 120000 (a link); 160000 is a submodule. */
  mode: string
}

export interface RepoSnapshot {
  commit: string | null
  /** Every entry of the commit; nothing of their contents is downloaded yet. */
  files: RepoFile[]
  /** Download these files and write them into the checkout folder; over `maxBytes` throws DownloadLimitError. */
  checkout: (paths: string[], maxBytes: number) => Promise<void>
}

export interface GitRemote {
  /** The branches and tags of a repository. */
  refs: (url: string) => Promise<RemoteRef[]>
  /**
   * Fetch one commit (a full ref name, a commit hash, or none for the default
   * branch) without file contents into `dir`, which does not exist yet; over
   * `maxBytes` throws DownloadLimitError.
   */
  fetch: (input: { url: string; ref?: string; dir: string; maxBytes: number }) => Promise<RepoSnapshot>
}

/** A download went over its limit; git was stopped. */
export class DownloadLimitError extends Error {
  constructor() {
    super("download limit exceeded")
    this.name = "DownloadLimitError"
  }
}

export interface InstallSkillDeps {
  git: GitRemote
  now: () => Date
  /** Where the temporary checkout goes. */
  tmpRoot: string
  /** `~/.claude/skills`: the shared folder, or a real folder linked into it. */
  skillsDir: string
  ensureLayout: () => Promise<unknown>
}

function defaultDeps(): InstallSkillDeps {
  return {
    git: gitRemote,
    now: () => new Date(),
    tmpRoot: tmpdir(),
    skillsDir: claudeHomePath("skills"),
    ensureLayout: ensureSharedSkillsLayout,
  }
}

/** Git through execFile: no shell, no prompts (a private or missing repository fails instead of asking for a password). */
export const gitRemote: GitRemote = {
  async refs(url) {
    const refs = new Map<string, string>()
    for (const line of (await runGit(["ls-remote", "--heads", "--tags", url])).split("\n")) {
      const [commit, name] = line.trim().split("\t")
      if (!commit || !name) continue
      // An annotated tag is listed twice: the tag object, then `^{}` with its commit.
      if (name.endsWith("^{}")) refs.set(name.slice(0, -3), commit)
      else if (!refs.has(name)) refs.set(name, commit)
    }
    return [...refs].map(([name, commit]) => ({ name, commit }))
  },

  async fetch({ url, ref, dir, maxBytes }) {
    const objects = join(dir, ".git", "objects")
    await runGit(["init", "-q", dir], { timeout: 10_000 })
    await runGit(["-C", dir, "remote", "add", "origin", url], { timeout: 10_000 })
    await runGit(["-C", dir, "fetch", "-q", "--depth", "1", "--filter=blob:none", "--no-tags", "origin", ref ?? "HEAD"], {
      limit: { folder: objects, bytes: maxBytes },
    })
    const commit = (await runGit(["-C", dir, "rev-parse", "--verify", "FETCH_HEAD^{commit}"], { timeout: 10_000 })).trim()
    const blobs = new Map<string, string>()
    const files: RepoFile[] = []
    for (const entry of (await runGit(["-C", dir, "ls-tree", "-r", "-z", "--full-tree", commit])).split("\0")) {
      const tab = entry.indexOf("\t")
      if (tab < 0) continue
      const [mode, , oid] = entry.slice(0, tab).split(" ")
      const path = entry.slice(tab + 1)
      files.push({ path, mode })
      if (FILE_MODES.has(mode)) blobs.set(path, oid)
    }
    return {
      commit,
      files,
      async checkout(paths, limit) {
        const oids = [...new Set(paths.map((path) => blobs.get(path)).filter((oid): oid is string => !!oid))]
        if (!oids.length) return
        // What a partial clone runs for a missing object, for all of them at once and under the limit.
        await runGit(
          ["-C", dir, "-c", "fetch.negotiationAlgorithm=noop", "fetch", "-q", "--no-tags", "--no-write-fetch-head",
            "--recurse-submodules=no", "--filter=blob:none", "origin", ...oids],
          { limit: { folder: objects, bytes: limit } },
        )
        await runGit(["-C", dir, "-c", "core.symlinks=true", "checkout", "-q", commit, "--", ...paths])
      },
    }
  },
}

/** Run git; with `limit`, stop it once `limit.folder` has grown by more than `limit.bytes`. */
async function runGit(
  args: string[],
  { timeout = CLONE_TIMEOUT_MS, limit }: { timeout?: number; limit?: { folder: string; bytes: number } } = {},
): Promise<string> {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_LITERAL_PATHSPECS: "1", LC_ALL: "C" }
  const start = limit ? await folderBytes(limit.folder) : 0
  const tooBig = async () => !!limit && (await folderBytes(limit.folder)) - start > limit.bytes
  let over = false
  const stdout = await new Promise<string>((resolve, reject) => {
    const child = execFile("git", args, { timeout, env, maxBuffer: GIT_OUTPUT_BYTES }, (error, out, err) => {
      if (watch) clearInterval(watch)
      if (over) reject(new DownloadLimitError())
      else if (error) reject(Object.assign(error, { stderr: err }))
      else resolve(out)
    })
    const watch = limit
      ? setInterval(() => {
          void tooBig().then((big) => {
            if (big && !over) {
              over = true
              child.kill()
            }
          })
        }, LIMIT_POLL_MS)
      : undefined
    watch?.unref()
  })
  if (await tooBig()) throw new DownloadLimitError()
  return stdout
}

/** Bytes of the files under `dir`; files that vanish while it is read (git's temporary packs) count as 0. */
async function folderBytes(dir: string): Promise<number> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
  let bytes = 0
  for (const entry of entries) {
    const path = join(dir, entry.name)
    bytes += entry.isDirectory() ? await folderBytes(path) : ((await lstat(path).catch(() => null))?.size ?? 0)
  }
  return bytes
}

// Writes to the skills folder run one at a time: two installs of one skill must not interleave.
let lastWrite: Promise<unknown> = Promise.resolve()
function oneAtATime<T>(task: () => Promise<T>): Promise<T> {
  const run = lastWrite.then(task)
  lastWrite = run.catch(() => undefined)
  return run
}

/** Where a link points once its ref is known. */
interface SkillTarget {
  /** What to fetch: a full ref name or a commit hash; none is the default branch. */
  ref?: string
  /** The ref as the link and the record name it: a branch, a tag or a commit. */
  shownRef?: string
  /** Folder inside the repository, `/`-separated; "" is its root. */
  path: string
}

/**
 * Install the skill a link points at. Several skills and no `name` give
 * `choose` (nothing is installed); an installed skill of the same name gives
 * `exists` unless `replace` is set.
 */
export async function installSkillFromSource(
  input: InstallSkillInput,
  dependencies: Partial<InstallSkillDeps> = {},
): Promise<InstallSkillResult> {
  const deps = { ...defaultDeps(), ...dependencies }
  const source = parseSkillSource(input.url)
  const tmp = await mkdtemp(join(deps.tmpRoot, "gora-skill-"))
  try {
    const target = await resolveTarget(deps, source)
    const where = target.path ? `${source.repo}/${target.path}` : source.repo
    const checkout = join(tmp, "repo")
    const repo = await fetchSource(deps, source, target, checkout)
    if (target.path && !repo.files.some((file) => isWithin(target.path, file.path))) {
      throw new Error(tm("srvFiles.skill.noFolderInRepo", { repo: source.repo, path: target.path }))
    }
    const folders = skillFolders(repo.files, target.path)
    if (folders.length > MAX_SKILL_FILES) throw new Error(tm("srvFiles.skill.tooManySkills", { where, max: String(MAX_SKILL_FILES) }))
    await download(source, repo, folders.map((folder) => repoPath(folder, "SKILL.md")), tm("srvFiles.skill.skillMdTooBig", { where, mb: String(MAX_SKILL_BYTES / 1024 / 1024) }))
    const root = await realpath(checkout)
    const found = await Promise.all(folders.map((folder) => readFoundSkill(root, folder, source.repo)))
    const valid = found.filter((skill) => !skill.problem)
    if (!valid.length) {
      throw new Error(found[0]?.problem ?? tm("srvFiles.skill.noSkillMd", { where, depth: String(SEARCH_DEPTH) }))
    }
    const skill = pickSkill(valid, input.name, where)
    if (!skill) return { status: "choose", candidates: valid.map(({ name, description, path }) => ({ name, description, path })) }

    const files = repo.files.filter(
      (file) => file.mode !== "160000" && isWithin(skill.path, file.path) && file.path !== repoPath(skill.path, SOURCE_FILE),
    )
    if (files.length > MAX_SKILL_FILES) throw new Error(tm("srvFiles.skill.tooManyFiles", { name: skill.name, max: String(MAX_SKILL_FILES) }))
    // First, so that a missing ~/.claude/skills becomes the link to the shared folder (and shows its skills) before
    // the name is checked; then nothing is downloaded for a skill that is already installed.
    await deps.ensureLayout()
    const installed = await existingSkill(deps, skill.name)
    if (installed && !input.replace) return installed
    await download(source, repo, files.map((file) => file.path), tm("srvFiles.skill.skillTooBig", { name: skill.name, mb: String(MAX_SKILL_BYTES / 1024 / 1024) }))
    const record = { repo: source.repo, ref: target.shownRef ?? null, path: skill.path, commit: repo.commit }
    return await oneAtATime(() => copySkill(deps, input, skill, record))
  } finally {
    await rm(tmp, { recursive: true, force: true }).catch((error) => log.warn(`could not remove ${tmp}:`, error))
  }
}

interface FoundSkill extends SkillCandidate {
  dir: string
  /** Why this SKILL.md cannot be installed. */
  problem?: string
}

/** Split the link's parts into the ref and the folder: the longest branch or tag wins; a commit is a hash. */
async function resolveTarget(deps: InstallSkillDeps, source: SkillSource): Promise<SkillTarget> {
  const { at } = source
  if (!at.length) return { path: "" }
  if (FULL_COMMIT.test(at[0])) return { ref: at[0].toLowerCase(), shownRef: at[0].toLowerCase(), path: at.slice(1).join("/") }
  let refs: RemoteRef[]
  try {
    refs = await deps.git.refs(source.cloneUrl)
  } catch (error) {
    throw new Error(tm("srvFiles.skill.downloadFailed", { repo: source.repo, reason: cloneFailure(error) }))
  }
  for (let length = at.length; length > 0; length--) {
    const name = at.slice(0, length).join("/")
    const ref = refs.find((r) => r.name === `refs/heads/${name}`) ?? refs.find((r) => r.name === `refs/tags/${name}`)
    if (ref) return { ref: ref.name, shownRef: name, path: at.slice(length).join("/") }
  }
  if (SHORT_COMMIT.test(at[0])) {
    // Only a full hash can be fetched; a short one is found among the branch and tag tips.
    const commits = new Set(refs.map((r) => r.commit.toLowerCase()).filter((commit) => commit.startsWith(at[0].toLowerCase())))
    if (commits.size === 1) {
      const [commit] = commits
      return { ref: commit, shownRef: commit, path: at.slice(1).join("/") }
    }
    throw new Error(tm("srvFiles.skill.commitNotFound", { repo: source.repo, commit: at[0] }))
  }
  throw new Error(tm("srvFiles.skill.refNotFound", { repo: source.repo, ref: at[0] }))
}

async function fetchSource(deps: InstallSkillDeps, source: SkillSource, target: SkillTarget, dir: string): Promise<RepoSnapshot> {
  try {
    return await deps.git.fetch({ url: source.cloneUrl, ref: target.ref, dir, maxBytes: MAX_TREE_BYTES })
  } catch (error) {
    if (error instanceof DownloadLimitError) {
      throw new Error(tm("srvFiles.skill.repoTooBig", { repo: source.repo, mb: String(MAX_TREE_BYTES / 1024 / 1024) }))
    }
    throw new Error(target.shownRef
      ? tm("srvFiles.skill.downloadFailedRef", { repo: source.repo, ref: target.shownRef, reason: cloneFailure(error) })
      : tm("srvFiles.skill.downloadFailed", { repo: source.repo, reason: cloneFailure(error) }))
  }
}

/** Download files of the fetched commit, at most MAX_SKILL_BYTES; `tooBig` is the (translated) size error. */
async function download(source: SkillSource, repo: RepoSnapshot, paths: string[], tooBig: string): Promise<void> {
  try {
    await repo.checkout(paths, MAX_SKILL_BYTES)
  } catch (error) {
    if (error instanceof DownloadLimitError) throw new Error(tooBig)
    throw new Error(tm("srvFiles.skill.downloadFailed", { repo: source.repo, reason: cloneFailure(error) }))
  }
}

/** A short reason for a failed git command. */
function cloneFailure(error: unknown): string {
  const { code, killed, stderr } = (error ?? {}) as { code?: unknown; killed?: boolean; stderr?: unknown }
  const output = typeof stderr === "string" ? stderr : ""
  if (code === "ENOENT") return tm("srvFiles.skill.gitMissing")
  if (killed) return tm("srvFiles.skill.timedOut", { seconds: String(CLONE_TIMEOUT_MS / 1000) })
  if (/repository not found|could not read username|authentication failed|terminal prompts disabled/i.test(output)) {
    return tm("srvFiles.skill.repoNotFoundOrPrivate")
  }
  if (/remote branch .+ not found|couldn't find remote ref/i.test(output)) return tm("srvFiles.skill.noSuchRef")
  return output.trim().split("\n").pop() || (error instanceof Error ? error.message : String(error))
}

/** `path` is `folder` or lies inside it ("" is the repository root). */
function isWithin(folder: string, path: string): boolean {
  return folder === "" || path === folder || path.startsWith(`${folder}/`)
}

function repoPath(folder: string, name: string): string {
  return folder ? `${folder}/${name}` : name
}

/** Folders with a SKILL.md file under `base`, at most SEARCH_DEPTH levels down; a skill's own subfolders belong to it. */
function skillFolders(files: RepoFile[], base: string): string[] {
  const baseDepth = base ? base.split("/").length : 0
  const folders = new Set<string>()
  for (const { path, mode } of files) {
    if (mode === "120000" || !FILE_MODES.has(mode) || !isWithin(base, path) || path === base) continue
    const parts = path.split("/")
    const below = parts.slice(baseDepth, -1)
    if (parts.at(-1) !== "SKILL.md" || below.length > SEARCH_DEPTH || below.some((part) => SKIPPED_FOLDERS.has(part))) continue
    folders.add(parts.slice(0, -1).join("/"))
  }
  return [...folders].filter((folder) => ![...folders].some((other) => other !== folder && isWithin(other, folder))).sort()
}

async function readFoundSkill(root: string, path: string, repo: string): Promise<FoundSkill> {
  const dir = join(root, ...path.split("/").filter(Boolean))
  const file = join(dir, "SKILL.md")
  const shown = `${repo}/${repoPath(path, "SKILL.md")}`
  const meta = (await stat(file)).size <= MAX_SKILL_BYTES ? readSkillFrontmatter(await readFile(file, "utf8")) : null
  const name = sanitizeSkillName(meta?.name ?? "")
  const description = meta?.description ?? ""
  let problem: string | undefined
  // The limits Claude itself puts on a skill.
  if (!meta?.name || !description) problem = tm("srvFiles.skill.noFrontmatter", { shown })
  else if (meta.name.length > MAX_NAME_LENGTH) problem = tm("srvFiles.skill.nameTooLong", { shown, max: String(MAX_NAME_LENGTH) })
  else if (description.length > MAX_DESCRIPTION_LENGTH) problem = tm("srvFiles.skill.descriptionTooLong", { shown, max: String(MAX_DESCRIPTION_LENGTH) })
  else if (!name) problem = tm("srvFiles.skill.nameNeedsLatin", { name: meta.name, shown })
  return { dir, path, name, description, problem }
}

function pickSkill(valid: FoundSkill[], name: string | undefined, where: string): FoundSkill | null {
  const wanted = name?.trim()
  if (!wanted) return valid.length === 1 ? valid[0] : null
  const skill = valid.find((candidate) => candidate.name === sanitizeSkillName(wanted))
  if (!skill) throw new Error(tm("srvFiles.skill.noSuchSkill", { where, wanted, names: valid.map((c) => c.name).join(", ") }))
  return skill
}

async function existingSkill(deps: InstallSkillDeps, name: string): Promise<InstallSkillResult | null> {
  const dest = join(deps.skillsDir, name)
  return (await lstat(dest).catch(() => null)) ? { status: "exists", name, path: dest } : null
}

/** The installed skill's address: the repository, or its folder at the ref (HEAD for the default branch). */
function skillLink(repo: string, ref: string | null, path: string): string {
  const base = `https://github.com/${repo}`
  if (!ref && !path) return base
  const parts = [...(ref ?? "HEAD").split("/"), ...path.split("/")].filter(Boolean)
  return `${base}/tree/${parts.map(encodeURIComponent).join("/")}`
}

/**
 * Copy the checked skill into a hidden folder next to its place and rename it
 * there; a replaced skill is renamed aside first and removed only once the new
 * one is in place, so a failure leaves the installed skill as it was.
 */
async function copySkill(
  deps: InstallSkillDeps,
  input: InstallSkillInput,
  skill: FoundSkill,
  record: { repo: string; ref: string | null; path: string; commit: string | null },
): Promise<InstallSkillResult> {
  const dest = join(deps.skillsDir, skill.name)
  const existing = await lstat(dest).catch(() => null)
  if (existing && !input.replace) return { status: "exists", name: skill.name, path: dest }
  const { files, scripts } = await inspectSkill(skill.dir, skill.name)
  await mkdir(deps.skillsDir, { recursive: true })
  const tag = randomBytes(6).toString("hex")
  const staging = join(deps.skillsDir, `.${skill.name}.installing-${tag}`)
  const aside = join(deps.skillsDir, `.${skill.name}.replaced-${tag}`)
  try {
    const ownRecord = join(skill.dir, SOURCE_FILE)
    await cp(skill.dir, staging, {
      recursive: true,
      verbatimSymlinks: true,
      filter: (path) => basename(path) !== ".git" && path !== ownRecord,
    })
    const stored = { source: skillLink(record.repo, record.ref, record.path), ...record, installedAt: deps.now().toISOString() }
    await writeFile(join(staging, SOURCE_FILE), `${JSON.stringify(stored, null, 2)}\n`)
    if (existing) await rename(dest, aside)
    try {
      await rename(staging, dest)
    } catch (error) {
      if (existing) await rename(aside, dest).catch((undo) => log.warn(`could not put ${dest} back:`, undo))
      throw error
    }
  } catch (error) {
    throw new Error(tm("srvFiles.skill.writeFailed", { name: skill.name, dir: deps.skillsDir, reason: error instanceof Error ? error.message : String(error) }))
  } finally {
    await rm(staging, { recursive: true, force: true }).catch((error) => log.warn(`could not remove ${staging}:`, error))
  }
  if (existing) await rm(aside, { recursive: true, force: true }).catch((error) => log.warn(`could not remove ${aside}:`, error))
  // Again, so that a real ~/.claude/skills folder gets the new skill linked into the shared one.
  await deps.ensureLayout()
  return { status: "installed", name: skill.name, description: skill.description, path: dest, files, scripts }
}

/** Check a skill folder (without .git) against the limits and its links; list its scripts. */
async function inspectSkill(root: string, name: string): Promise<{ files: number; scripts: string[] }> {
  let files = 0
  let bytes = 0
  const scripts: string[] = []
  const visit = async (dir: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.name === ".git") continue
      const path = join(dir, entry.name)
      if (entry.isDirectory()) {
        await visit(path)
        continue
      }
      if (++files > MAX_SKILL_FILES) throw new Error(tm("srvFiles.skill.tooManyFiles", { name, max: String(MAX_SKILL_FILES) }))
      const rel = relative(root, path).split(sep).join("/")
      if (entry.isSymbolicLink()) {
        if (await linksToOwnFile(root, dir, path)) continue
        throw new Error(tm("srvFiles.skill.linkOutsideFolder", { name, rel }))
      }
      const info = await lstat(path)
      bytes += info.size
      if (bytes > MAX_SKILL_BYTES) throw new Error(tm("srvFiles.skill.skillTooBig", { name, mb: String(MAX_SKILL_BYTES / 1024 / 1024) }))
      if (SCRIPT_EXTENSIONS.has(extname(entry.name).toLowerCase()) || (info.mode & 0o111) !== 0) scripts.push(rel)
    }
  }
  await visit(root)
  return { files, scripts: scripts.sort() }
}

/**
 * A link that may be copied: a relative target that never climbs above the
 * skill folder and ends at a file. When every link ends at a file, no link
 * stands in for a folder on the way, so the target text alone decides where
 * a link leads, in the checkout and after the copy.
 */
async function linksToOwnFile(root: string, dir: string, link: string): Promise<boolean> {
  const target = await readlink(link)
  if (isAbsolute(target)) return false
  let depth = relative(root, dir).split(sep).filter(Boolean).length
  for (const part of target.split(/[\\/]+/)) {
    if (part === "..") depth -= 1
    else if (part && part !== ".") depth += 1
    if (depth < 0) return false
  }
  return (await stat(link).catch(() => null))?.isFile() ?? false
}

export interface InstalledSkill {
  /** The folder name: what `removeSkill` takes. */
  name: string
  description: string
  path: string
  /** The link the skill was installed from (`.gora-source.json`); null for a skill made by hand. */
  source: string | null
}

/** The skills of the skills folder (`~/.claude/skills`), by folder name. */
export async function listSharedSkills(dependencies: Partial<Pick<InstallSkillDeps, "skillsDir">> = {}): Promise<InstalledSkill[]> {
  const { skillsDir } = { ...defaultDeps(), ...dependencies }
  const skills: InstalledSkill[] = []
  for (const name of (await readdir(skillsDir).catch(() => [] as string[])).sort()) {
    if (name.startsWith(".")) continue
    const path = join(skillsDir, name)
    const raw = await readFile(join(path, "SKILL.md"), "utf8").catch(() => null)
    if (raw === null) continue
    skills.push({ name, description: readSkillFrontmatter(raw)?.description ?? "", path, source: await readSource(path) })
  }
  return skills
}

async function readSource(path: string): Promise<string | null> {
  try {
    const record = JSON.parse(await readFile(join(path, SOURCE_FILE), "utf8")) as { source?: unknown }
    // An older record may hold the link as it was typed.
    return typeof record.source === "string" ? shownLink(record.source) : null
  } catch {
    return null
  }
}

/** Remove a skill by its folder name: only a folder (or a link) right inside the skills folder. */
export async function removeSkill(
  name: string,
  dependencies: Partial<Pick<InstallSkillDeps, "skillsDir" | "ensureLayout">> = {},
): Promise<{ name: string; path: string }> {
  const deps = { ...defaultDeps(), ...dependencies }
  const folder = name.trim()
  if (!folder || folder.startsWith(".") || /[\\/\0]/.test(folder)) throw new Error(tm("srvFiles.skill.badName", { name }))
  const path = join(deps.skillsDir, folder)
  return oneAtATime(async () => {
    const info = await lstat(path).catch(() => null)
    if (!info || !(info.isDirectory() || info.isSymbolicLink())) throw new Error(tm("srvFiles.skill.notFound", { folder }))
    // A link is removed as a link; its target stays.
    await rm(path, { recursive: true, force: true })
    // With a real ~/.claude/skills folder this drops the skill's link from the shared folder.
    await deps.ensureLayout()
    return { name: folder, path }
  })
}
