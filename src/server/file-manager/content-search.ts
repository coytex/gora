/**
 * Search inside files («Искать в содержимом»).
 *
 * ripgrep when the server image has it, otherwise GNU grep — both started
 * with an argument vector (never a shell), as fixed strings, skipping binary
 * files, symbolic links (grep -r and rg never follow them), dependency caches
 * and reserved names. The run is bounded: a time limit, a cap on matching
 * files and on output bytes; it is killed when a bound is reached and the
 * answer says `truncated`. Paths outside the ordinary share are dropped from
 * the answer even if the tool printed them.
 */
import { spawn } from "node:child_process"
import { stat } from "node:fs/promises"
import { isAbsolute, relative, sep } from "node:path"
import { isOrdinarySharedPath } from "../finder/shared-files"
import { FileManagerError, type FileManager } from "./core"
import { tm } from "../../main/lib/i18n"

export interface ContentMatch { line: number; text: string }
export interface ContentHit { path: string; name: string; matches: ContentMatch[] }
export interface ContentSearchResult { files: ContentHit[]; truncated: boolean; tool: "rg" | "grep" }

const RESERVED_DIRS = ["vault", "vault-staging", "backup", "backups", "secret", "secrets", "profile", "data", "runtime", ".ssh", ".gnupg", ".gora", ".gora-*"]
const RESERVED_FILES = ["*.db", "*.db-*", "*.sqlite", "*.sqlite3", "*.sqlite-*", "*.sqlite3-*", "*.sock", "*.key", "*.pem", "*.p12", "*.pfx", ".env", ".env.*", ".gora-write-*"]

let detected: Promise<{ tool: "rg" | "grep"; bin: string } | null> | null = null
async function findTool(candidates: Array<{ tool: "rg" | "grep"; bin: string }>) {
  for (const candidate of candidates) {
    if (await stat(candidate.bin).then((info) => info.isFile(), () => false)) return candidate
  }
  return null
}

export function createContentSearch(fm: FileManager, options: {
  ignoredDirectoryNames?: string[]
  timeoutMs?: number
  /** Binaries to try, in order (tests). */
  tools?: Array<{ tool: "rg" | "grep"; bin: string }>
} = {}) {
  const ignored = options.ignoredDirectoryNames ?? []
  const timeoutMs = options.timeoutMs ?? 20_000
  const tools = options.tools ?? [
    { tool: "rg", bin: "/usr/bin/rg" }, { tool: "rg", bin: "/usr/local/bin/rg" },
    { tool: "grep", bin: "/usr/bin/grep" }, { tool: "grep", bin: "/bin/grep" },
  ]
  const tool = () => (options.tools ? findTool(tools) : (detected ??= findTool(tools)))

  return async function searchContent(input: { query: string; path?: string; limit?: number; caseSensitive?: boolean; showHidden?: boolean }): Promise<ContentSearchResult> {
    const query = input.query.trim()
    if ([...query].length < 2) throw new FileManagerError("INVALID_NAME", tm("srvFiles.search.tooShort"))
    if (/[\r\n\0]/.test(query)) throw new FileManagerError("INVALID_NAME", tm("srvFiles.search.oneLine"))
    const found = await tool()
    if (!found) throw new FileManagerError("NOT_FOUND", tm("srvFiles.search.unavailable"))
    const limit = Math.min(Math.max(1, input.limit ?? 100), 500)
    const roots = await fm.rootPaths()
    const starts = input.path ? [await fm.locate(input.path)] : roots.map((root) => ({ abs: root.abs, kind: "dir" as const }))
    for (const start of starts) if (start.kind !== "dir") throw new FileManagerError("NOT_A_DIRECTORY", tm("srvFiles.notFolder"))

    const excludedDirs = [...new Set([...ignored, ...RESERVED_DIRS])]
    const args = found.tool === "rg"
      ? ["--json", "--fixed-strings", "--no-follow", "--max-count", "5", "--max-filesize", "20M", "--max-columns", "400", "--no-config",
        ...(input.caseSensitive ? ["--case-sensitive"] : ["--ignore-case"]), ...(input.showHidden ? ["--hidden"] : []),
        "--no-ignore", ...excludedDirs.map((name) => ["--glob", `!${name}`]).flat(), ...RESERVED_FILES.map((name) => ["--glob", `!${name}`]).flat(),
        "--regexp", query, "--", ...starts.map((start) => start.abs)]
      : ["-r", "-I", "-n", "-F", "-Z", "--max-count=5", "--binary-files=without-match",
        ...(input.caseSensitive ? [] : ["-i"]),
        ...excludedDirs.map((name) => `--exclude-dir=${name}`), ...RESERVED_FILES.map((name) => `--exclude=${name}`),
        ...(input.showHidden ? [] : ["--exclude-dir=.*", "--exclude=.*"]),
        "-e", query, "--", ...starts.map((start) => start.abs)]

    const toPath = (abs: string): { path: string; name: string } | null => {
      for (const root of roots) {
        const rel = relative(root.abs, abs)
        if (!rel || isAbsolute(rel) || rel.startsWith("..")) continue
        const parts = rel.split(sep)
        if (!isOrdinarySharedPath(parts.join("/")) || parts.some((part) => !fm.isVisibleName(part, Boolean(input.showHidden)))) return null
        return { path: `${root.id}/${parts.join("/")}`, name: parts[parts.length - 1]! }
      }
      return null
    }

    const files = new Map<string, ContentHit>()
    let truncated = false
    await new Promise<void>((resolve, reject) => {
      const child = spawn(found.bin, args, { stdio: ["ignore", "pipe", "ignore"], env: { PATH: "/usr/bin:/bin", LC_ALL: "C.UTF-8" } })
      let buffered = Buffer.alloc(0), outputBytes = 0, settled = false
      const stop = (cut: boolean) => { if (cut) truncated = true; if (child.exitCode === null) child.kill("SIGKILL") }
      const timer = setTimeout(() => stop(true), timeoutMs)
      const add = (abs: string, line: number, text: string) => {
        const where = toPath(abs)
        if (!where) return
        let hit = files.get(where.path)
        if (!hit) {
          if (files.size >= limit) { stop(true); return }
          hit = { ...where, matches: [] }
          files.set(where.path, hit)
        }
        if (hit.matches.length < 5) hit.matches.push({ line, text: text.replace(/\s+$/, "").slice(0, 300) })
      }
      const consume = (record: Buffer) => {
        if (found.tool === "rg") {
          try {
            const event = JSON.parse(record.toString("utf8")) as { type?: string; data?: { path?: { text?: string }; lines?: { text?: string }; line_number?: number } }
            if (event.type === "match" && event.data?.path?.text) add(event.data.path.text, event.data.line_number ?? 0, event.data.lines?.text ?? "")
          } catch { /* partial or non-UTF-8 record */ }
          return
        }
        // grep -Z: "<file>\0<line>:<text>"
        const zero = record.indexOf(0)
        if (zero < 0) return
        const rest = record.subarray(zero + 1).toString("utf8")
        const colon = rest.indexOf(":")
        if (colon < 0) return
        add(record.subarray(0, zero).toString("utf8"), Number(rest.slice(0, colon)) || 0, rest.slice(colon + 1))
      }
      child.stdout.on("data", (chunk: Buffer) => {
        outputBytes += chunk.length
        if (outputBytes > 8 * 1024 * 1024) { stop(true); return }
        buffered = Buffer.concat([buffered, chunk])
        for (let newline = buffered.indexOf(10); newline >= 0; newline = buffered.indexOf(10)) {
          consume(buffered.subarray(0, newline))
          buffered = buffered.subarray(newline + 1)
        }
      })
      child.once("error", (error) => { clearTimeout(timer); if (!settled) { settled = true; reject(error) } })
      child.once("close", () => {
        clearTimeout(timer)
        if (buffered.length) consume(buffered)
        if (!settled) { settled = true; resolve() }
      })
    })
    return { files: [...files.values()], truncated, tool: found.tool }
  }
}

export type ContentSearch = ReturnType<typeof createContentSearch>
