#!/usr/bin/env node
/**
 * One-off migration: shrink the sub-chat transcripts that were saved before
 * images and tool outputs were kept out of them (branch fix/transcript-size).
 *
 *   node scripts/compact-transcripts.mjs --db <agents.db> --dry-run      # print the savings, write nothing
 *   node scripts/compact-transcripts.mjs --db <agents.db>                # do it
 *
 * What it does, per sub_chats row over --min-bytes (default 256 KiB):
 *  1. `data-image` parts with an inline base64 payload move to the asset store (kind chat-image,
 *     owner sub-chat) and keep { assetId, mediaType, filename, digest }: the same shape the server
 *     writes from now on (src/main/lib/chat-images.ts). The same picture inside one sub-chat maps to one asset.
 *  2. Each tool part's input/output/result whose JSON is over --tool-cap bytes (default 262144) is cut
 *     to that many bytes of text. A string keeps its first --tool-cap bytes plus a marker line;
 *     any other value becomes { "__goraTruncated": true, "bytes": <original>, "head": "<first --tool-cap bytes>" }.
 *
 * Safe to run against a live profile: each row is rewritten with a compare-and-swap on
 * message_revision, a row that changed meanwhile is skipped (run again), and every rewrite bumps
 * the revision so clients drop their cached copy. Take a backup first; SQLite returns the freed
 * pages only after `VACUUM` (printed at the end, not run).
 *
 * --dry-run reads only: no asset files, no asset rows, no row updates. Use it on a copy
 * (`sqlite3 agents.db ".backup /root/copy.db"`).
 *
 * Options: --db <path> (required) | --assets-dir <dir> (default <db dir>/assets) | --dry-run
 *          --min-bytes <n> | --tool-cap <n> | --only <sub-chat id> | --json
 *
 * better-sqlite3 is built for Electron's ABI, so the script re-runs itself on Electron's Node
 * (like scripts/test.mjs).
 */
import { spawnSync } from "node:child_process"
import { createHash, randomBytes } from "node:crypto"
import { mkdirSync, renameSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const require = createRequire(import.meta.url)
const here = dirname(fileURLToPath(import.meta.url))

if (!process.versions.electron) {
  const result = spawnSync(require("electron"), [fileURLToPath(import.meta.url), ...process.argv.slice(2)], {
    cwd: resolve(here, ".."),
    stdio: "inherit",
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
  })
  process.exit(result.status ?? 1)
}

const KIND = "chat-image"
const OWNER = "sub-chat"
const MIN_BASE64_CHARS = 2048
const EXTENSIONS = { "image/png": "png", "image/jpeg": "jpg", "image/jpg": "jpg", "image/gif": "gif", "image/webp": "webp", "image/heic": "heic", "image/svg+xml": "svg" }

function parseArgs(argv) {
  const out = { dryRun: false, json: false, minBytes: 256 * 1024, toolCap: 262144 }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    const value = () => {
      const next = argv[++i]
      if (next === undefined) throw new Error(`${arg} needs a value`)
      return next
    }
    if (arg === "--db") out.db = value()
    else if (arg === "--assets-dir") out.assetsDir = value()
    else if (arg === "--dry-run") out.dryRun = true
    else if (arg === "--json") out.json = true
    else if (arg === "--min-bytes") out.minBytes = Number(value())
    else if (arg === "--tool-cap") out.toolCap = Number(value())
    else if (arg === "--only") out.only = value()
    else throw new Error(`unknown option ${arg}`)
  }
  if (!out.db) throw new Error("--db <agents.db> is required")
  if (!Number.isFinite(out.minBytes) || !Number.isFinite(out.toolCap) || out.toolCap < 1024) throw new Error("--min-bytes/--tool-cap must be numbers (cap >= 1024)")
  out.db = resolve(out.db)
  out.assetsDir = resolve(out.assetsDir ?? join(dirname(out.db), "assets"))
  return out
}

const isRecord = (v) => typeof v === "object" && v !== null && !Array.isArray(v)
const isToolType = (t) => typeof t === "string" && (t.startsWith("tool-") || t === "dynamic-tool")
const jsonText = (v) => {
  try {
    return JSON.stringify(v) ?? ""
  } catch {
    return ""
  }
}
const sha256 = (data) => createHash("sha256").update(data).digest("hex")
const createAssetId = () => `${Date.now().toString(36)}${randomBytes(8).toString("hex")}`
const safeFileName = (name) => ((String(name ?? "").split(/[\\/]/).pop() ?? "").replace(/[^\w.\- ()[\]]+/g, "_").replace(/^\.+/, "").slice(0, 120) || "file")

function cutUtf8(text, bytes) {
  const buffer = Buffer.from(text, "utf8")
  if (buffer.length <= bytes) return text
  let end = bytes
  while (end > 0 && (buffer[end] & 0xc0) === 0x80) end -= 1
  return buffer.subarray(0, end).toString("utf8")
}

function assetName(filename, mediaType) {
  const ext = EXTENSIONS[String(mediaType).toLowerCase()] ?? "bin"
  let base = typeof filename === "string" && filename.trim() ? filename.trim() : `image.${ext}`
  if (base.length > 200) base = `image.${ext}`
  return /\.[A-Za-z0-9]{2,5}$/.test(base) ? base : `${base}.${ext}`
}

/** One row's rewrite. `storeImage(subChatId, bytes, name, mediaType)` returns the asset id (dry run: a fake one). */
function compactMessages(messages, subChatId, options, storeImage) {
  const stats = { images: 0, imageChars: 0, capped: 0, cappedBytes: 0 }
  const out = messages.map((message) => {
    if (!isRecord(message) || !Array.isArray(message.parts)) return message
    let parts = null
    message.parts.forEach((part, index) => {
      if (!isRecord(part)) return
      let next = part
      if (part.type === "data-image" && isRecord(part.data) && typeof part.data.base64Data === "string" && part.data.base64Data.length >= MIN_BASE64_CHARS && typeof part.data.mediaType === "string") {
        const base64 = part.data.base64Data
        const assetId = storeImage(subChatId, Buffer.from(base64, "base64"), assetName(part.data.filename, part.data.mediaType), part.data.mediaType)
        const { base64Data: _drop, ...rest } = part.data
        next = {
          ...part,
          data: { ...rest, assetId, mediaType: part.data.mediaType, ...(typeof part.data.filename === "string" ? { filename: part.data.filename } : {}), digest: sha256(base64) },
        }
        stats.images += 1
        stats.imageChars += base64.length
      } else if (isToolType(part.type)) {
        for (const field of ["input", "output", "result"]) {
          const value = part[field]
          if (value === undefined || value === null) continue
          if (typeof value === "string" && value.length * 6 <= options.toolCap) continue
          const json = jsonText(value)
          const bytes = Buffer.byteLength(json)
          if (bytes <= options.toolCap) continue
          const text = typeof value === "string" ? value : json
          const head = cutUtf8(text, options.toolCap)
          next = next === part ? { ...part } : next
          next[field] =
            typeof value === "string"
              ? `${head}\n[... truncated by compact-transcripts: ${bytes} bytes originally, first ${options.toolCap} kept]`
              : { __goraTruncated: true, bytes, head }
          stats.capped += 1
          stats.cappedBytes += bytes - Buffer.byteLength(jsonText(next[field]))
        }
      }
      if (next !== part) {
        parts ??= message.parts.slice()
        parts[index] = next
      }
    })
    return parts ? { ...message, parts } : message
  })
  return { messages: out, stats }
}

const fmt = (n) => (n >= 1 << 20 ? `${(n / (1 << 20)).toFixed(1)} MiB` : n >= 1024 ? `${(n / 1024).toFixed(1)} KiB` : `${n} B`)

function main() {
  const options = parseArgs(process.argv.slice(2))
  const Database = require("better-sqlite3")
  const sqlite = new Database(options.db, { readonly: options.dryRun, fileMustExist: true })
  sqlite.pragma("busy_timeout = 30000")

  const rows = sqlite
    .prepare(
      `SELECT id, message_revision AS revision, octet_length(messages) AS bytes FROM sub_chats
       WHERE octet_length(messages) >= ? ${options.only ? "AND id = ?" : ""} ORDER BY octet_length(messages) DESC`,
    )
    .all(...(options.only ? [options.minBytes, options.only] : [options.minBytes]))

  const insertAsset = options.dryRun
    ? null
    : sqlite.prepare(
        `INSERT INTO assets (id, kind, owner_type, owner_id, name, mime, size, sha256, relative_path, external_path, created_at, deleted_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, NULL)`,
      )
  const update = options.dryRun
    ? null
    : sqlite.prepare("UPDATE sub_chats SET messages = ?, message_revision = message_revision + 1 WHERE id = ? AND message_revision = ?")

  const totals = { rows: rows.length, rewritten: 0, skipped: 0, before: 0, after: 0, images: 0, imageChars: 0, capped: 0 }
  const report = []

  for (const head of rows) {
    const row = sqlite.prepare("SELECT messages FROM sub_chats WHERE id = ?").get(head.id)
    let messages
    try {
      messages = JSON.parse(row.messages)
    } catch {
      totals.skipped += 1
      continue
    }
    if (!Array.isArray(messages)) {
      totals.skipped += 1
      continue
    }

    const known = new Map() // fingerprint -> asset id, per sub-chat
    const written = [] // [dir] of files created for this row, for the transaction
    const storeImage = (subChatId, bytes, name, mediaType) => {
      const fingerprint = `${sha256(bytes)}:${bytes.length}`
      const existing = known.get(fingerprint)
      if (existing) return existing
      const id = options.dryRun ? `dry${known.size}` : createAssetId()
      known.set(fingerprint, id)
      if (!options.dryRun) {
        const relativePath = `${KIND}/${id}/${safeFileName(name)}`
        const destination = join(options.assetsDir, ...relativePath.split("/"))
        mkdirSync(dirname(destination), { recursive: true })
        writeFileSync(`${destination}.tmp`, bytes)
        renameSync(`${destination}.tmp`, destination)
        written.push({ id, name, mediaType, size: bytes.length, hash: fingerprint.split(":")[0], relativePath })
      }
      return id
    }

    const { messages: compacted, stats } = compactMessages(messages, head.id, options, storeImage)
    if (stats.images === 0 && stats.capped === 0) continue
    const json = JSON.stringify(compacted)
    const afterBytes = Buffer.byteLength(json)
    totals.before += head.bytes
    totals.after += afterBytes
    totals.images += stats.images
    totals.imageChars += stats.imageChars
    totals.capped += stats.capped
    report.push({ id: head.id, before: head.bytes, after: afterBytes, images: stats.images, capped: stats.capped })

    if (options.dryRun) {
      totals.rewritten += 1
      continue
    }
    const apply = sqlite.transaction(() => {
      for (const asset of written) {
        insertAsset.run(asset.id, KIND, OWNER, head.id, asset.name, asset.mediaType, asset.size, asset.hash, asset.relativePath, Date.now())
      }
      return update.run(json, head.id, head.revision).changes
    })
    if (apply() === 1) totals.rewritten += 1
    else {
      // The row changed while we worked: leave it for the next run (the new asset rows were rolled back).
      totals.skipped += 1
      totals.before -= head.bytes
      totals.after -= afterBytes
    }
  }

  const saved = totals.before - totals.after
  if (options.json) {
    console.log(JSON.stringify({ dryRun: options.dryRun, ...totals, saved, rows: report }, null, 2))
  } else {
    console.log(`${options.dryRun ? "DRY RUN (nothing written)" : "Applied"}: ${options.db}`)
    console.log(`sub-chats of at least ${fmt(options.minBytes)}: ${totals.rows}; ${options.dryRun ? "would rewrite" : "rewritten"}: ${totals.rewritten}; skipped: ${totals.skipped}`)
    console.log(`inline images externalized: ${totals.images} (${fmt(totals.imageChars)} of base64); tool fields capped at ${fmt(options.toolCap)}: ${totals.capped}`)
    console.log(`transcript bytes of the rewritten rows: ${fmt(totals.before)} -> ${fmt(totals.after)} (saves ${fmt(saved)}, ${totals.before ? Math.round((saved / totals.before) * 100) : 0}%)`)
    for (const r of report.slice(0, 15)) console.log(`  ${r.id}  ${fmt(r.before)} -> ${fmt(r.after)}  images ${r.images}  capped ${r.capped}`)
    if (!options.dryRun && totals.rewritten > 0) console.log("Run VACUUM (server stopped, or on a copy) to return the freed pages to the filesystem.")
  }
  sqlite.close()
}

try {
  main()
} catch (error) {
  console.error(`[compact-transcripts] ${error instanceof Error ? error.message : error}`)
  process.exit(1)
}
