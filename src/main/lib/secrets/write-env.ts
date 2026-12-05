/**
 * `secrets write_env`: NAME=value lines into a project-relative .env-style file, gitignored.
 * Plaintext values are produced here and written to disk; they are never returned.
 */
import { execFileSync } from "node:child_process"
import { chmodSync, closeSync, existsSync, lstatSync, openSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync, appendFileSync } from "node:fs"
import { randomBytes } from "node:crypto"
import { basename, dirname, isAbsolute, join, posix, relative, sep } from "node:path"

const ENV_BASENAME = /^(?:\.env(?:\.[A-Za-z0-9_-]+)?|[A-Za-z0-9_-]+\.env)$/

export class WriteEnvError extends Error {}

function git(cwd: string, args: string[]): { ok: boolean; out: string } {
  try {
    const out = execFileSync("git", args, { cwd, stdio: ["ignore", "pipe", "ignore"], timeout: 5_000 }).toString()
    return { ok: true, out }
  } catch {
    return { ok: false, out: "" }
  }
}

export function quoteEnvValue(value: string): string {
  if (/^[A-Za-z0-9_@%+=:,./-]*$/.test(value)) return value
  if (!/['\n\r]/.test(value)) return `'${value}'`
  return `"${value.replace(/[\\"$`]/g, "\\$&").replace(/\r/g, "\\r").replace(/\n/g, "\\n")}"`
}

/** The target path relative to `base`, validated purely by its text. */
export function validateRelativeTarget(path: string): string {
  if (!path || isAbsolute(path) || path.includes("\0")) throw new WriteEnvError("path must be relative to the project folder")
  const parts = path.split(/[\\/]+/).filter(p => p !== "" && p !== ".")
  if (parts.length === 0 || parts.includes("..")) throw new WriteEnvError("path must stay inside the project folder (no ..)")
  if (parts.some(p => p === ".git" || p === "node_modules")) throw new WriteEnvError("refusing to write under .git or node_modules")
  if (!ENV_BASENAME.test(parts[parts.length - 1]!)) throw new WriteEnvError("the file name must look like .env, .env.<name> or <name>.env")
  return parts.join("/")
}

export interface WriteEnvInput {
  base: string
  path: string
  values: { name: string; value: string }[]
  mode: "merge" | "replace"
}

export interface WriteEnvResult {
  path: string
  written: string[]
  gitignored: boolean
}

export function writeEnvFile(input: WriteEnvInput): WriteEnvResult {
  const rel = validateRelativeTarget(input.path)
  const baseReal = realpathSync(input.base)
  // Walk the components: every existing one must be a real directory/file, never a symlink.
  const segments = rel.split("/")
  let cur = baseReal
  for (let i = 0; i < segments.length; i++) {
    cur = join(cur, segments[i]!)
    let st
    try { st = lstatSync(cur) } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") {
        if (i < segments.length - 1) throw new WriteEnvError(`folder ${segments.slice(0, i + 1).join("/")} does not exist`)
        break
      }
      throw e
    }
    if (st.isSymbolicLink()) throw new WriteEnvError("refusing to write through a symlink")
    if (i < segments.length - 1 && !st.isDirectory()) throw new WriteEnvError("a path component is not a folder")
    if (i === segments.length - 1 && !st.isFile()) throw new WriteEnvError("the target is not a regular file")
  }
  const target = join(baseReal, ...segments)
  const relCheck = relative(baseReal, target)
  if (relCheck.startsWith("..") || isAbsolute(relCheck)) throw new WriteEnvError("path escapes the project folder")
  if (git(baseReal, ["ls-files", "--error-unmatch", "--", rel]).ok) {
    throw new WriteEnvError(`${rel} is tracked by git; refusing to put secrets into a tracked file`)
  }

  const lines = input.values.map(v => `${v.name}=${quoteEnvValue(v.value)}`)
  let content: string
  if (input.mode === "replace" || !existsSync(target)) {
    content = lines.join("\n") + "\n"
  } else {
    const names = new Set(input.values.map(v => v.name))
    const kept = readFileSync(target, "utf8").split(/\r?\n/).filter(l => {
      const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(l)
      return !(m && names.has(m[1]!))
    })
    while (kept.length && kept[kept.length - 1] === "") kept.pop()
    content = [...kept, ...lines].join("\n") + "\n"
  }

  const tmp = join(dirname(target), `.${basename(target)}.tmp-${randomBytes(4).toString("hex")}`)
  try {
    const fd = openSync(tmp, "wx", 0o600)
    try { writeFileSync(fd, content) } finally { closeSync(fd) }
    chmodSync(tmp, 0o600)
    renameSync(tmp, target)
  } catch (e) {
    try { unlinkSync(tmp) } catch { /* nothing to clean */ }
    throw e
  }
  return { path: rel, written: input.values.map(v => v.name), gitignored: ensureGitignored(baseReal, rel) }
}

/** Appends `/<rel>` to the root .gitignore unless git (or the file) already ignores it. Never a broad `.env*` rule. */
export function ensureGitignored(base: string, rel: string): boolean {
  const isRepo = git(base, ["rev-parse", "--is-inside-work-tree"]).ok
  const ignored = (): boolean => {
    if (isRepo) return git(base, ["check-ignore", "-q", "--", rel]).ok
    const gi = join(base, ".gitignore")
    return existsSync(gi) && readFileSync(gi, "utf8").split(/\r?\n/).some(l => l.trim() === `/${rel}` || l.trim() === rel)
  }
  if (ignored()) return true
  const gi = join(base, ".gitignore")
  try {
    if (lstatSync(gi).isSymbolicLink()) return false
  } catch { /* no .gitignore yet: created below */ }
  const rule = `/${posix.normalize(rel.split(sep).join("/"))}`
  let prefix = ""
  if (existsSync(gi)) {
    const text = readFileSync(gi, "utf8")
    if (text.length && !text.endsWith("\n")) prefix = "\n"
  }
  appendFileSync(gi, `${prefix}${rule}\n`)
  return ignored()
}
