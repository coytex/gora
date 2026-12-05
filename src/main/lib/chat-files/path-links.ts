/**
 * Final-text pass (CONTRACT C2): after a run, an absolute server path to an
 * existing file inside the chat's folders in the assistant's text becomes a
 * `[name](gora-asset://id)` link the clients can open. The original path stays
 * in `part.goraOriginalPaths`. Source code, config, secrets, the profile,
 * `.git` and `node_modules` are never rewritten; neither are fenced code blocks.
 */
import { basename, extname, sep } from "node:path"
import { parseAssetUrl } from "../assets/ids"
import { chatFileMarkdown, type ChatFileImport } from "./service"

/** Mentions of these in a reply are references to the project, not deliverables. */
const SOURCE_EXTENSIONS = new Set([
  ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts", ".kt", ".kts", ".java", ".swift", ".m", ".mm", ".py", ".rb", ".go", ".rs",
  ".c", ".cc", ".cpp", ".h", ".hpp", ".cs", ".php", ".sh", ".bash", ".zsh", ".fish", ".lua", ".vue", ".svelte", ".css", ".scss", ".less",
  ".sql", ".gradle", ".json", ".jsonc", ".yaml", ".yml", ".toml", ".ini", ".cfg", ".conf", ".lock", ".env", ".gitignore", ".map", ".d.ts",
])
const MAX_REWRITES = 20

export interface PathLinkDeps {
  /** Import the file at `path` for the chat; `scratch` marks the chat's scratch folder (always a deliverable). */
  importFile: (chatId: string, path: string) => Promise<ChatFileImport>
  /** Real path check: the chat's scratch folder holds only deliverables. */
  scratchDir: (chatId: string) => string
  /** Existence and confinement, without importing. */
  locate: (chatId: string, path: string) => { ok: true; real: string } | { ok: false }
}

export interface RewriteResult {
  text: string
  originalPaths: string[]
}

function skippedByKind(path: string, real: string, scratch: string): boolean {
  const segments = real.split(sep)
  if (segments.includes("node_modules") || segments.includes(".git")) return true
  if (real === scratch || real.startsWith(scratch + sep)) return false
  const name = basename(path).toLowerCase()
  return SOURCE_EXTENSIONS.has(extname(name)) || name === "dockerfile" || name === "makefile"
}

const TOKEN = new RegExp(
  [
    "(!?)\\[([^\\]\\n]*)\\]\\(<?((?:~\\/|\\/)[^)\\s>]+)>?\\)", // 1,2,3: [label](path) / ![alt](path)
    "`((?:~\\/|\\/)[^`\\n]+)`", // 4: `path`
    "(?<![\\w/.:~@-])((?:~\\/|\\/)[^\\s`'\"<>()\\[\\]{}|*?;,]+)", // 5: bare path
  ].join("|"),
  "g",
)

function trimTrailing(path: string): string {
  return path.replace(/[.:!)]+$/, "")
}

function mentionedPath(match: RegExpMatchArray): { path: string; label: string | null; image: boolean } | null {
  if (match[3] !== undefined) return { path: match[3], label: match[2] || null, image: match[1] === "!" }
  if (match[4] !== undefined) return { path: match[4].trim(), label: null, image: false }
  if (match[5] !== undefined) return { path: trimTrailing(match[5]), label: null, image: false }
  return null
}

async function rewriteSegment(chatId: string, segment: string, deps: PathLinkDeps, state: { count: number; originals: Set<string>; cache: Map<string, ChatFileImport | null> }): Promise<string> {
  const matches = [...segment.matchAll(TOKEN)]
  if (matches.length === 0) return segment
  let out = ""
  let cursor = 0
  for (const match of matches) {
    const found = mentionedPath(match)
    if (!found || found.path.length < 3 || parseAssetUrl(found.path)) continue
    let imported = state.cache.get(found.path)
    if (imported === undefined) {
      imported = null
      if (state.count < MAX_REWRITES) {
        const located = deps.locate(chatId, found.path)
        if (located.ok && !skippedByKind(found.path, located.real, deps.scratchDir(chatId))) {
          const result = await deps.importFile(chatId, found.path)
          if (result.ok) { imported = result; state.count++ }
        }
      }
      state.cache.set(found.path, imported)
    }
    if (!imported || !imported.ok) continue
    const file = imported.file
    const index = match.index ?? 0
    let link: string
    let consumed = match[0].length
    if (match[3] !== undefined) {
      link = `${found.image && file.image ? "!" : ""}[${found.label ?? file.name}](gora-asset://${file.assetId})`
    } else {
      link = chatFileMarkdown(file.name, file.assetId, false)
      // A bare path's trailing punctuation is the sentence's, not the path's.
      if (match[5] !== undefined) consumed = trimTrailing(match[5]).length
    }
    out += segment.slice(cursor, index) + link
    cursor = index + consumed
    state.originals.add(found.path)
  }
  return out + segment.slice(cursor)
}

/** Split off fenced code blocks (``` / ~~~): they are copied verbatim. */
function splitFences(text: string): Array<{ code: boolean; text: string }> {
  const parts: Array<{ code: boolean; text: string }> = []
  let fence: string | null = null
  let buffer = ""
  const flush = (code: boolean) => { if (buffer) parts.push({ code, text: buffer }); buffer = "" }
  for (const line of text.split(/(?<=\n)/)) {
    const marker = /^\s{0,3}(`{3,}|~{3,})/.exec(line)?.[1] ?? null
    if (fence === null) {
      if (marker) { flush(false); fence = marker }
      buffer += line
      continue
    }
    buffer += line
    if (marker && marker[0] === fence[0] && marker.length >= fence.length) { flush(true); fence = null }
  }
  flush(fence !== null)
  return parts
}

export async function rewriteAssistantPaths(chatId: string, text: string, deps: PathLinkDeps): Promise<RewriteResult> {
  if (!text || !/[/~]/.test(text)) return { text, originalPaths: [] }
  const state = { count: 0, originals: new Set<string>(), cache: new Map<string, ChatFileImport | null>() }
  let out = ""
  for (const part of splitFences(text)) out += part.code ? part.text : await rewriteSegment(chatId, part.text, deps, state)
  return { text: out, originalPaths: [...state.originals] }
}

/** Rewrite every text part of an assistant message in place; never throws. */
export async function rewriteMessagePaths<M extends { parts?: unknown }>(chatId: string, message: M, deps: PathLinkDeps): Promise<M> {
  const parts = message.parts
  if (!Array.isArray(parts)) return message
  try {
    let changed = false
    const next = []
    for (const part of parts as Array<Record<string, unknown>>) {
      if (part?.type === "text" && typeof part.text === "string") {
        const result = await rewriteAssistantPaths(chatId, part.text, deps)
        if (result.originalPaths.length > 0) {
          changed = true
          next.push({ ...part, text: result.text, goraOriginalPaths: result.originalPaths })
          continue
        }
      }
      next.push(part)
    }
    return changed ? { ...message, parts: next } : message
  } catch {
    return message
  }
}
