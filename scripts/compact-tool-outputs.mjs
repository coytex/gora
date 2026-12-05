#!/usr/bin/env node
/**
 * One-off compaction of tool output already stored in sub-chat transcripts (branch fix/transcript-bloat).
 * New turns are cut when they are saved (src/main/lib/tool-output-cap.ts); this does the same for old rows.
 *
 *   node scripts/compact-tool-outputs.mjs --db <agents.db>             # dry run (default): sizes only, writes nothing
 *   node scripts/compact-tool-outputs.mjs --db <agents.db> --apply     # rewrite the rows
 *
 * Per sub_chats row (over --min-bytes, default 256 KiB), every tool part whose `output` / `result` is over
 * 48 KiB keeps head 24 KiB + tail 8 KiB + a «… обрезано N КБ …» line, and gets `truncated: true` and
 * `fullBytes`. The full text goes to <tool-output dir>/<sub-chat id>/<toolCallId>.txt (mode 0600).
 * Message ids, order, text parts and every other field stay as they are.
 *
 *  - A sub-chat with a run in status running / accepted / queued / starting is never touched.
 *  - Each row is rewritten in its own transaction with a compare-and-swap on message_revision (which it bumps,
 *    so clients drop their cached copy); a row that changed meanwhile is skipped, run again.
 *  - Take a backup first. SQLite returns the freed pages only after VACUUM (not run here).
 *
 * Options: --db <path> (required) | --apply | --dry-run | --tool-output-dir <dir> (default <db dir>/tool-output)
 *          --min-bytes <n> | --only <sub-chat id> | --json
 *
 * better-sqlite3 is built for Electron's ABI in this repo: when plain Node cannot load it, the script
 * re-runs itself on Electron's Node (ELECTRON_RUN_AS_NODE), like scripts/test.mjs.
 *
 * The cutting rules below are a copy of src/main/lib/tool-output-cap.ts; a test keeps them identical.
 */
import { spawnSync } from "node:child_process"
import { chmodSync, chownSync, existsSync, mkdirSync, renameSync, statSync, writeFileSync } from "node:fs"
import { createHash } from "node:crypto"
import { createRequire } from "node:module"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const require = createRequire(import.meta.url)
const here = dirname(fileURLToPath(import.meta.url))

export const TOOL_OUTPUT_CAP_BYTES = 48 * 1024
export const TOOL_OUTPUT_HEAD_BYTES = 24 * 1024
export const TOOL_OUTPUT_TAIL_BYTES = 8 * 1024
const SECOND_PASS_HEAD_BYTES = 6 * 1024
const SECOND_PASS_TAIL_BYTES = 2 * 1024
const MARKER_HEAD_CHARS = 2000
const FIELDS = ["output", "result"]
const ACTIVE_STATUSES = ["running", "accepted", "queued", "starting"]

const isRecord = (v) => typeof v === "object" && v !== null && !Array.isArray(v)
const isToolPart = (p) => isRecord(p) && typeof p.type === "string" && (p.type.startsWith("tool-") || p.type === "dynamic-tool")
const utf8Bytes = (text) => Buffer.byteLength(text, "utf8")
const jsonText = (v) => {
  try {
    return JSON.stringify(v) ?? ""
  } catch {
    return ""
  }
}

function headOf(text, bytes) {
  let out = text.length > bytes ? text.slice(0, bytes) : text
  if (utf8Bytes(out) <= bytes) return out
  const buffer = Buffer.from(out, "utf8")
  let end = bytes
  while (end > 0 && (buffer[end] & 0xc0) === 0x80) end -= 1
  out = buffer.subarray(0, end).toString("utf8")
  return out
}

function tailOf(text, bytes) {
  const out = text.length > bytes ? text.slice(text.length - bytes) : text
  if (utf8Bytes(out) <= bytes) return out
  const buffer = Buffer.from(out, "utf8")
  let start = buffer.length - bytes
  while (start < buffer.length && (buffer[start] & 0xc0) === 0x80) start += 1
  return buffer.subarray(start).toString("utf8")
}

export function cutText(text, headBytes = TOOL_OUTPUT_HEAD_BYTES, tailBytes = TOOL_OUTPUT_TAIL_BYTES) {
  const total = utf8Bytes(text)
  if (total <= headBytes + tailBytes) return text
  const head = headOf(text, headBytes)
  const tail = tailOf(text, tailBytes)
  const dropped = Math.max(1, Math.round((total - utf8Bytes(head) - utf8Bytes(tail)) / 1024))
  return `${head}\n… обрезано ${dropped} КБ …\n${tail}`
}

function estimateBytes(value, limit) {
  let total = 0
  const stack = [value]
  while (stack.length > 0 && total <= limit) {
    const current = stack.pop()
    if (typeof current === "string") total += utf8Bytes(current)
    else if (Array.isArray(current)) {
      total += 2 + current.length
      for (const item of current) stack.push(item)
    } else if (isRecord(current)) {
      for (const [key, item] of Object.entries(current)) {
        total += key.length + 4
        stack.push(item)
      }
    } else total += 8
  }
  return total
}

function cutLeaves(value, leafLimit, headBytes, tailBytes) {
  if (typeof value === "string") return value.length > leafLimit / 3 && utf8Bytes(value) > leafLimit ? cutText(value, headBytes, tailBytes) : value
  if (Array.isArray(value)) {
    let out = null
    value.forEach((item, index) => {
      const next = cutLeaves(item, leafLimit, headBytes, tailBytes)
      if (next !== item) {
        out ??= value.slice()
        out[index] = next
      }
    })
    return out ?? value
  }
  if (isRecord(value)) {
    let out = null
    for (const [key, item] of Object.entries(value)) {
      const next = cutLeaves(item, leafLimit, headBytes, tailBytes)
      if (next !== item) {
        out ??= { ...value }
        out[key] = next
      }
    }
    return out ?? value
  }
  return value
}

export function capToolValue(value, capBytes = TOOL_OUTPUT_CAP_BYTES) {
  if (value === undefined || value === null) return null
  if (typeof value === "string") {
    if (value.length <= capBytes / 3) return null
    const fullBytes = utf8Bytes(value)
    if (fullBytes <= capBytes) return null
    return { value: cutText(value), fullBytes, fullText: value }
  }
  if (estimateBytes(value, capBytes) <= capBytes) return null
  const fullText = jsonText(value)
  const fullBytes = utf8Bytes(fullText)
  if (fullBytes <= capBytes) return null
  let next = cutLeaves(value, TOOL_OUTPUT_HEAD_BYTES + TOOL_OUTPUT_TAIL_BYTES, TOOL_OUTPUT_HEAD_BYTES, TOOL_OUTPUT_TAIL_BYTES)
  if (utf8Bytes(jsonText(next)) > capBytes) next = cutLeaves(next, 8 * 1024, SECOND_PASS_HEAD_BYTES, SECOND_PASS_TAIL_BYTES)
  if (utf8Bytes(jsonText(next)) > capBytes) next = { __goraTruncated: true, bytes: fullBytes, head: fullText.slice(0, MARKER_HEAD_CHARS) }
  return { value: next, fullBytes, fullText }
}

export function safeToolFileName(id) {
  const cleaned = String(id).replace(/[^\w.-]+/g, "_").replace(/^\.+/, "").slice(0, 120)
  return cleaned || "tool"
}

/** `spill(file, text)` keeps the full text (dry run: a no-op). Returns the part (the same one when nothing changed). */
export function capToolPart(part, spill) {
  if (!isToolPart(part) || part.truncated === true) return part
  let next = null
  let fullBytes = 0
  const written = new Map()
  const toolCallId = typeof part.toolCallId === "string" && part.toolCallId ? part.toolCallId : null
  for (const field of FIELDS) {
    const capped = capToolValue(part[field])
    if (!capped) continue
    next ??= { ...part }
    next[field] = capped.value
    fullBytes = Math.max(fullBytes, capped.fullBytes)
    const same = typeof part[field] === "string" ? [...written.entries()].find(([text]) => text === part[field]) : undefined
    if (same) continue
    const base = toolCallId ? safeToolFileName(toolCallId) : `part-${createHash("sha1").update(capped.fullText.slice(0, 4096)).digest("hex").slice(0, 16)}`
    const file = written.size === 0 ? `${base}.txt` : `${base}.${field}.txt`
    spill(file, capped.fullText)
    written.set(capped.fullText, file)
  }
  if (!next) return part
  next.truncated = true
  next.fullBytes = fullBytes
  return next
}

/** Returns { messages, capped } — `messages` is the same array when nothing changed. */
export function capToolOutputsInMessages(messages, spill) {
  let out = null
  let capped = 0
  messages.forEach((message, messageIndex) => {
    if (!isRecord(message) || !Array.isArray(message.parts)) return
    const source = message.parts
    let parts = null
    source.forEach((part, partIndex) => {
      const next = capToolPart(part, spill)
      if (next !== part) {
        parts ??= source.slice()
        parts[partIndex] = next
        capped += 1
      }
    })
    if (parts) {
      out ??= messages.slice()
      out[messageIndex] = { ...message, parts }
    }
  })
  return { messages: out ?? messages, capped }
}

function parseArgs(argv) {
  const out = { apply: false, json: false, minBytes: 256 * 1024 }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    const value = () => {
      const next = argv[++i]
      if (next === undefined) throw new Error(`${arg} needs a value`)
      return next
    }
    if (arg === "--db") out.db = value()
    else if (arg === "--tool-output-dir") out.toolOutputDir = value()
    else if (arg === "--apply") out.apply = true
    else if (arg === "--dry-run") out.apply = false
    else if (arg === "--json") out.json = true
    else if (arg === "--min-bytes") out.minBytes = Number(value())
    else if (arg === "--only") out.only = value()
    else throw new Error(`unknown option ${arg}`)
  }
  if (!out.db) throw new Error("--db <agents.db> is required")
  if (!Number.isFinite(out.minBytes) || out.minBytes < 0) throw new Error("--min-bytes must be a number")
  out.db = resolve(out.db)
  out.toolOutputDir = resolve(out.toolOutputDir ?? join(dirname(out.db), "tool-output"))
  return out
}

const fmt = (n) => (n >= 1 << 20 ? `${(n / (1 << 20)).toFixed(1)} MiB` : n >= 1024 ? `${(n / 1024).toFixed(1)} KiB` : `${n} B`)

/**
 * Run as root (an ssh session), the script would leave directories and files the server's own user cannot open:
 * every spilled text would then be unreadable and later spills would fail. They are handed to the database file's
 * owner (`owner` = { uid, gid }; `chown` is injectable for tests). Not root: nothing to do.
 */
function ownerChanger(options) {
  const chown = options.chown ?? chownSync
  if (!options.chown && process.getuid?.() !== 0) return () => {}
  const owner = options.owner ?? (() => {
    try {
      const info = statSync(options.db)
      return { uid: info.uid, gid: info.gid }
    } catch {
      return null
    }
  })()
  if (!owner || (owner.uid === 0 && !options.chown)) return () => {}
  return (path) => {
    try {
      chown(path, owner.uid, owner.gid)
    } catch {
      /* best effort */
    }
  }
}

function writeSpill(root, subChatId, file, text, adopt = () => {}) {
  const dir = join(root, safeToolFileName(subChatId))
  if (!existsSync(dir)) {
    const first = mkdirSync(dir, { recursive: true, mode: 0o700 })
    // `first` is the topmost directory this call created: it and everything down to `dir` is new
    if (first) for (let current = dir; ; current = dirname(current)) {
      adopt(current)
      if (current === first) break
    }
  }
  const path = join(dir, file)
  const temp = `${path}.${process.pid}.tmp`
  writeFileSync(temp, text, { mode: 0o600 })
  renameSync(temp, path)
  try {
    chmodSync(path, 0o600)
  } catch {
    /* best effort */
  }
  adopt(path)
}

/** The whole job. Returns the totals and per-row report (tests call it directly). */
export function compact(options, Database) {
  const sqlite = new Database(options.db, { readonly: !options.apply, fileMustExist: true })
  sqlite.pragma("busy_timeout = 30000")
  try {
    const placeholders = ACTIVE_STATUSES.map(() => "?").join(",")
    const rows = sqlite
      .prepare(
        `SELECT id, message_revision AS revision, octet_length(messages) AS bytes FROM sub_chats
         WHERE octet_length(messages) >= ? ${options.only ? "AND id = ?" : ""} ORDER BY octet_length(messages) DESC`,
      )
      .all(...(options.only ? [options.minBytes, options.only] : [options.minBytes]))
    const isActive = sqlite.prepare(`SELECT 1 FROM runs WHERE sub_chat_id = ? AND status IN (${placeholders}) LIMIT 1`)
    const update = options.apply
      ? sqlite.prepare("UPDATE sub_chats SET messages = ?, message_revision = message_revision + 1 WHERE id = ? AND message_revision = ?")
      : null

    const adopt = options.apply ? ownerChanger(options) : () => {}
    const totals = { rows: rows.length, rewritten: 0, skippedActive: 0, skippedChanged: 0, skippedInvalid: 0, parts: 0, before: 0, after: 0, spilled: 0 }
    const report = []
    for (const head of rows) {
      if (isActive.get(head.id, ...ACTIVE_STATUSES)) {
        totals.skippedActive += 1
        continue
      }
      const row = sqlite.prepare("SELECT messages FROM sub_chats WHERE id = ?").get(head.id)
      let messages
      try {
        messages = JSON.parse(row.messages)
      } catch {
        messages = null
      }
      if (!Array.isArray(messages)) {
        totals.skippedInvalid += 1
        continue
      }
      let spilledHere = 0
      const spill = (file, text) => {
        spilledHere += 1
        if (options.apply) writeSpill(options.toolOutputDir, head.id, file, text, adopt)
      }
      const { messages: compacted, capped } = capToolOutputsInMessages(messages, spill)
      if (capped === 0) continue
      const json = JSON.stringify(compacted)
      const after = Buffer.byteLength(json)
      if (options.apply) {
        const swap = sqlite.transaction(() => update.run(json, head.id, head.revision).changes)
        if (swap() !== 1) {
          totals.skippedChanged += 1
          continue
        }
      }
      totals.rewritten += 1
      totals.parts += capped
      totals.spilled += spilledHere
      totals.before += head.bytes
      totals.after += after
      report.push({ id: head.id, before: head.bytes, after, parts: capped })
    }
    return { totals, report }
  } finally {
    sqlite.close()
  }
}

function printReport(options, { totals, report }) {
  const saved = totals.before - totals.after
  if (options.json) {
    console.log(JSON.stringify({ apply: options.apply, ...totals, saved, rows: report }, null, 2))
    return
  }
  console.log(`${options.apply ? "APPLIED" : "DRY RUN (nothing written)"}: ${options.db}`)
  console.log(`sub-chats of at least ${fmt(options.minBytes)}: ${totals.rows}; ${options.apply ? "rewritten" : "would rewrite"}: ${totals.rewritten}`)
  console.log(`skipped: active run ${totals.skippedActive}, changed meanwhile ${totals.skippedChanged}, unreadable ${totals.skippedInvalid}`)
  console.log(`tool parts cut: ${totals.parts}; full-text files ${options.apply ? "written" : "that would be written"}: ${totals.spilled} (${options.toolOutputDir})`)
  console.log(`transcript bytes of the rewritten rows: ${fmt(totals.before)} -> ${fmt(totals.after)} (saves ${fmt(saved)}, ${totals.before ? Math.round((saved / totals.before) * 100) : 0}%)`)
  for (const r of report.slice(0, 15)) console.log(`  ${r.id}  ${fmt(r.before)} -> ${fmt(r.after)}  parts ${r.parts}`)
  if (options.apply && totals.rewritten > 0) console.log("Run VACUUM (server stopped, or on a copy) to return the freed pages to the filesystem.")
}

function main() {
  const options = parseArgs(process.argv.slice(2))
  let Database
  try {
    Database = require("better-sqlite3")
    // The binding loads lazily: open a throwaway database to surface an ABI mismatch now.
    new Database(":memory:").close()
  } catch (error) {
    if (process.versions.electron) throw error
    const result = spawnSync(require("electron"), [fileURLToPath(import.meta.url), ...process.argv.slice(2)], {
      cwd: resolve(here, ".."),
      stdio: "inherit",
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
    })
    process.exit(result.status ?? 1)
  }
  printReport(options, compact(options, Database))
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    main()
  } catch (error) {
    console.error(`[compact-tool-outputs] ${error instanceof Error ? error.message : error}`)
    process.exit(1)
  }
}
