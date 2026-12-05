/**
 * Diary media — attachments are portable assets (server-runtime slice S15):
 * bytes live in the asset store (`${paths.data}/assets/diary-attachment/<id>/…`),
 * `DiaryAttachment.url` is `gora-asset://<id>` and the attachment id equals
 * the asset id. Pre-S15 `file://` entries are converted once by
 * `lib/assets/backfill.ts`; the `file:` branches below only clean up entries
 * that pass left alone (missing files). YouTube downloads via system yt-dlp
 * become assets too.
 */
import { spawn, spawnSync } from "node:child_process"
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, unlinkSync } from "node:fs"
import { basename, extname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { getRuntime } from "../../runtime"
import {
  assetUrl,
  createAssetId,
  DIARY_ATTACHMENT_KIND,
  getAssetStore,
  parseAssetUrl,
  type AssetRecord,
} from "../assets/service"
import { DIARY_ATTACHMENT_OWNER } from "../assets/ids"
import { getDiaryEntry, updateDiaryEntry } from "./diary"

/** `assets.owner_type` of a diary attachment (`owner_id` = entry id); shared with the desktop upload half. */
export { DIARY_ATTACHMENT_OWNER }

/** Electron GUI apps often lack Homebrew on PATH — resolve an absolute binary. */
function resolveYtDlpBin(): string | null {
  const candidates = [
    process.env.YT_DLP_PATH,
    "/opt/homebrew/bin/yt-dlp",
    "/usr/local/bin/yt-dlp",
    "/opt/local/bin/yt-dlp",
  ].filter((p): p is string => Boolean(p && p.trim()))

  for (const p of candidates) {
    if (existsSync(p)) return p
  }

  const pathEnv = [
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/opt/local/bin",
    process.env.PATH ?? "",
  ]
    .filter(Boolean)
    .join(":")

  try {
    const which = spawnSync("which", ["yt-dlp"], {
      env: { ...process.env, PATH: pathEnv },
      encoding: "utf8",
    })
    const hit = which.stdout?.trim()
    if (which.status === 0 && hit && existsSync(hit)) return hit
  } catch {
    // ignore
  }

  return null
}

export type DiaryAttachment = {
  id: string
  url: string
  type: "image" | "video" | "audio" | "file"
  name: string
  size: number
  duration?: number
  sourceUrl?: string
}

export function parseAttachments(raw: unknown): DiaryAttachment[] {
  if (Array.isArray(raw)) {
    return raw.filter(isAttachment)
  }
  if (typeof raw !== "string" || !raw) return []
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter(isAttachment) : []
  } catch {
    return []
  }
}

function isAttachment(a: unknown): a is DiaryAttachment {
  if (!a || typeof a !== "object") return false
  const o = a as Record<string, unknown>
  return (
    typeof o.id === "string" &&
    typeof o.url === "string" &&
    typeof o.type === "string" &&
    typeof o.name === "string" &&
    typeof o.size === "number"
  )
}

/** Pre-S15 location of attachment files (only legacy cleanup looks here). */
function legacyMediaRoot() {
  return join(getRuntime().host.paths.userData, "diary-media")
}

function legacyEntryDir(entryId: string) {
  return join(legacyMediaRoot(), entryId)
}

export function guessType(
  fileName: string,
  mimeHint?: string,
): DiaryAttachment["type"] {
  const ext = extname(fileName).toLowerCase()
  const mime = (mimeHint ?? "").toLowerCase()
  if (
    mime.startsWith("image/") ||
    [".png", ".jpg", ".jpeg", ".gif", ".webp", ".heic", ".bmp", ".svg"].includes(
      ext,
    )
  ) {
    return "image"
  }
  if (
    mime.startsWith("video/") ||
    [".mp4", ".mov", ".webm", ".mkv", ".avi", ".m4v"].includes(ext)
  ) {
    return "video"
  }
  if (
    mime.startsWith("audio/") ||
    [".mp3", ".m4a", ".aac", ".wav", ".ogg", ".flac", ".opus"].includes(ext)
  ) {
    return "audio"
  }
  return "file"
}

/** Upper bound for attachments supplied inline as base64 (decoded size). */
export const MAX_BASE64_ATTACHMENT_BYTES = 200 * 1024 * 1024
const MAX_BASE64_ATTACHMENT_CHARS = Math.ceil(MAX_BASE64_ATTACHMENT_BYTES / 3) * 4

function decodeBase64Attachment(dataBase64: string): Buffer {
  // Check the encoded length before decoding so oversized payloads never get
  // materialised as a second large buffer in the main process.
  if (dataBase64.length > MAX_BASE64_ATTACHMENT_CHARS + 4) {
    throw new Error(
      `Attachment is too large (max ${Math.round(MAX_BASE64_ATTACHMENT_BYTES / (1024 * 1024))} MB)`,
    )
  }
  const buf = Buffer.from(dataBase64, "base64")
  if (buf.length > MAX_BASE64_ATTACHMENT_BYTES) {
    throw new Error(
      `Attachment is too large (max ${Math.round(MAX_BASE64_ATTACHMENT_BYTES / (1024 * 1024))} MB)`,
    )
  }
  return buf
}

function readEntryAttachments(entryId: string): DiaryAttachment[] {
  const entry = getDiaryEntry(entryId)
  if (!entry) throw new Error("Entry not found")
  return parseAttachments(entry.attachments)
}

function persistAttachments(entryId: string, attachments: DiaryAttachment[]) {
  return updateDiaryEntry({ id: entryId, attachments })
}

export function listEntryAttachments(entryId: string): DiaryAttachment[] {
  const entry = getDiaryEntry(entryId)
  if (!entry) return []
  return parseAttachments(entry.attachments)
}

function toAttachment(
  record: AssetRecord,
  type: DiaryAttachment["type"],
  sourceUrl?: string,
): DiaryAttachment {
  return {
    id: record.id,
    url: assetUrl(record.id),
    type,
    name: record.name,
    size: record.size,
    ...(sourceUrl ? { sourceUrl } : {}),
  }
}

function ownerOf(entryId: string) {
  return { kind: DIARY_ATTACHMENT_KIND, ownerType: DIARY_ATTACHMENT_OWNER, ownerId: entryId }
}

/** Append `attachment` to the entry; on failure the just-created asset is removed again. */
function appendAttachment(entryId: string, attachment: DiaryAttachment, current?: DiaryAttachment[]) {
  try {
    // Re-read when the caller did not hold a snapshot (async paths) so
    // concurrent additions are not lost.
    persistAttachments(entryId, [...(current ?? readEntryAttachments(entryId)), attachment])
  } catch (error) {
    try {
      getAssetStore().remove(attachment.id)
    } catch {
      // the entry update already failed; keep that error
    }
    throw error
  }
  return attachment
}

export function addAttachmentFromPath(
  entryId: string,
  sourcePath: string,
  opts?: { sourceUrl?: string; type?: DiaryAttachment["type"] },
): DiaryAttachment {
  const current = readEntryAttachments(entryId)
  if (!existsSync(sourcePath)) throw new Error("Source file not found")
  const originalName = basename(sourcePath)
  const record = getAssetStore().createFromFileSync({ ...ownerOf(entryId), sourcePath, name: originalName })
  return appendAttachment(entryId, toAttachment(record, opts?.type ?? guessType(originalName), opts?.sourceUrl), current)
}

export function addAttachmentFromBase64(
  entryId: string,
  input: {
    name: string
    dataBase64: string
    mimeType?: string
    sourceUrl?: string
  },
): DiaryAttachment {
  const current = readEntryAttachments(entryId)
  const originalName = input.name || "file"
  const buf = decodeBase64Attachment(input.dataBase64)
  const record = getAssetStore().createFromBufferSync({
    ...ownerOf(entryId),
    name: originalName,
    mime: input.mimeType,
    data: buf,
  })
  return appendAttachment(entryId, toAttachment(record, guessType(originalName, input.mimeType), input.sourceUrl), current)
}

/**
 * Async variant of addAttachmentFromPath: the copy runs on the libuv pool so
 * large files do not block the main process event loop.
 */
export async function addAttachmentFromPathAsync(
  entryId: string,
  sourcePath: string,
  opts?: { sourceUrl?: string; type?: DiaryAttachment["type"] },
): Promise<DiaryAttachment> {
  readEntryAttachments(entryId) // validates the entry exists
  if (!existsSync(sourcePath)) throw new Error("Source file not found")
  const originalName = basename(sourcePath)
  const record = await getAssetStore().createFromFile({ ...ownerOf(entryId), sourcePath, name: originalName })
  return appendAttachment(entryId, toAttachment(record, opts?.type ?? guessType(originalName), opts?.sourceUrl))
}

/**
 * Async variant of addAttachmentFromBase64 with the same size limit; the
 * write runs off the main thread.
 */
export async function addAttachmentFromBase64Async(
  entryId: string,
  input: {
    name: string
    dataBase64: string
    mimeType?: string
    sourceUrl?: string
  },
): Promise<DiaryAttachment> {
  readEntryAttachments(entryId) // validates the entry exists
  const buf = decodeBase64Attachment(input.dataBase64)
  const originalName = input.name || "file"
  const record = await getAssetStore().createFromBuffer({
    ...ownerOf(entryId),
    name: originalName,
    mime: input.mimeType,
    data: buf,
  })
  return appendAttachment(entryId, toAttachment(record, guessType(originalName, input.mimeType), input.sourceUrl))
}

/**
 * Server half of the split `diary.addAttachment`: the bytes already arrived
 * through `POST /uploads` and were committed as asset `uploadId` for this
 * entry. Idempotent — a retried call finds the attachment and returns it, so
 * resumed uploads never produce duplicates.
 */
export function attachUploadedAsset(
  entryId: string,
  uploadId: string,
  opts?: { sourceUrl?: string; type?: DiaryAttachment["type"] },
): DiaryAttachment {
  const current = readEntryAttachments(entryId)
  const existing = current.find((a) => a.id === uploadId || parseAssetUrl(a.url) === uploadId)
  if (existing) return existing
  const record = getAssetStore().get(uploadId)
  if (!record || record.deletedAt !== null) throw new Error("Uploaded asset not found")
  if (
    record.kind !== DIARY_ATTACHMENT_KIND ||
    record.ownerType !== DIARY_ATTACHMENT_OWNER ||
    record.ownerId !== entryId
  ) {
    throw new Error("Uploaded asset does not belong to this entry")
  }
  const attachment = toAttachment(record, opts?.type ?? guessType(record.name, record.mime), opts?.sourceUrl)
  persistAttachments(entryId, [...current, attachment])
  return attachment
}

export function removeAttachment(entryId: string, attachmentId: string) {
  const current = readEntryAttachments(entryId)
  const target = current.find((a) => a.id === attachmentId)
  const next = current.filter((a) => a.id !== attachmentId)
  persistAttachments(entryId, next)

  const assetId = parseAssetUrl(target?.url)
  if (assetId) {
    try {
      getAssetStore().remove(assetId)
    } catch {
      // ignore cleanup failures
    }
  } else if (target?.url?.startsWith("file:")) {
    try {
      const p = fileURLToPath(target.url)
      if (p.startsWith(legacyEntryDir(entryId)) && existsSync(p)) unlinkSync(p)
    } catch {
      // ignore cleanup failures
    }
  }

  return { success: true as const, attachments: next }
}

/**
 * Drop the bytes of an attachment whose database row was rolled back (the
 * asset row vanished with the transaction, so `remove()` cannot find it).
 */
export function discardAttachmentFiles(attachment: Pick<DiaryAttachment, "url">) {
  const assetId = parseAssetUrl(attachment.url)
  if (assetId) getAssetStore().discardFiles(DIARY_ATTACHMENT_KIND, assetId)
}

export async function pickAndAddAttachment(entryId: string) {
  const picked = await getRuntime().native.pickFiles({
    multiple: true,
    // Parent: the focused window, else the first one.
    windowId: null,
    title: "Attach to diary entry",
    buttonLabel: "Attach",
    filters: [
      {
        name: "Media",
        extensions: [
          "png",
          "jpg",
          "jpeg",
          "gif",
          "webp",
          "mp4",
          "mov",
          "webm",
          "mp3",
          "m4a",
          "wav",
          "pdf",
          "txt",
        ],
      },
      { name: "All Files", extensions: ["*"] },
    ],
  })
  if (!picked) {
    return {
      canceled: true as const,
      attachments: listEntryAttachments(entryId),
    }
  }
  const added: DiaryAttachment[] = []
  for (const path of picked) {
    added.push(await addAttachmentFromPathAsync(entryId, path))
  }
  return {
    canceled: false as const,
    added,
    attachments: listEntryAttachments(entryId),
  }
}

function runYtDlp(args: string[], cwd: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const bin = resolveYtDlpBin()
    if (!bin) {
      reject(
        new Error(
          "yt-dlp not found. Install it (e.g. brew install yt-dlp) and restart Gora.",
        ),
      )
      return
    }
    const pathEnv = [
      "/opt/homebrew/bin",
      "/usr/local/bin",
      "/opt/local/bin",
      process.env.PATH ?? "",
    ]
      .filter(Boolean)
      .join(":")
    const child = spawn(bin, args, {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, PATH: pathEnv },
    })
    let stderr = ""
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString()
    })
    child.on("error", (err: NodeJS.ErrnoException) => {
      if (err.code === "ENOENT") {
        reject(
          new Error(
            "yt-dlp not found. Install it (e.g. brew install yt-dlp) and restart Gora.",
          ),
        )
        return
      }
      reject(err)
    })
    child.on("close", (code) => {
      if (code === 0) resolve()
      else reject(new Error(stderr.trim() || `yt-dlp exited with code ${code}`))
    })
  })
}

function newestFileInDir(dir: string, sinceMs: number): string | null {
  let best: { path: string; mtime: number } | null = null
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    try {
      const st = statSync(p)
      if (!st.isFile()) continue
      if (st.mtimeMs < sinceMs - 1000) continue
      if (!best || st.mtimeMs > best.mtime) best = { path: p, mtime: st.mtimeMs }
    } catch {
      // skip
    }
  }
  return best?.path ?? null
}

export async function downloadYoutube(
  entryId: string,
  youtubeUrl: string,
  format: "audio" | "video",
): Promise<DiaryAttachment> {
  const current = readEntryAttachments(entryId)
  // yt-dlp works in the staging area; the finished file is moved into the store.
  const workDir = join(getRuntime().host.paths.staging, `ytdlp-${createAssetId()}`)
  mkdirSync(workDir, { recursive: true })
  const started = Date.now()

  try {
    const outTemplate = join(workDir, "%(title).80B.%(ext)s")
    const args =
      format === "audio"
        ? [
            "-x",
            "--audio-format",
            "m4a",
            "--no-playlist",
            "-o",
            outTemplate,
            youtubeUrl,
          ]
        : [
            "-f",
            "bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4]/b",
            "--merge-output-format",
            "mp4",
            "--no-playlist",
            "-o",
            outTemplate,
            youtubeUrl,
          ]

    await runYtDlp(args, workDir)

    const downloaded = newestFileInDir(workDir, started)
    if (!downloaded) throw new Error("yt-dlp finished but no file was produced")

    const originalName = basename(downloaded)
    const record = getAssetStore().createFromFileSync({
      ...ownerOf(entryId),
      sourcePath: downloaded,
      name: originalName,
      move: true,
    })
    const type: DiaryAttachment["type"] = format === "audio" ? "audio" : "video"

    // Leave the YouTube link in the entry body; only append the media.
    return appendAttachment(entryId, toAttachment(record, type, youtubeUrl), current)
  } finally {
    try {
      rmSync(workDir, { recursive: true, force: true })
    } catch {
      // ignore
    }
  }
}

/**
 * Remove an entry's media: every asset it owns plus the pre-S15 folder. Used
 * when an entry is discarded (video diary rollback).
 */
export function deleteEntryMediaFolder(entryId: string) {
  const dir = legacyEntryDir(entryId)
  if (existsSync(dir)) {
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {
      // ignore
    }
  }
  try {
    const store = getAssetStore()
    for (const asset of store.list({ kind: DIARY_ATTACHMENT_KIND, ownerType: DIARY_ATTACHMENT_OWNER, ownerId: entryId })) {
      store.remove(asset.id)
    }
  } catch {
    // the database may be unavailable during a rollback; discardAttachmentFiles covers the bytes
  }
}
