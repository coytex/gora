/**
 * Documents the owner attaches to a message (desktop composer → assets):
 * before the turn runs they are copied into `<worktree>/.gora-attachments/<name>`
 * and the prompt names them (`[attached: .gora-attachments/<name> (mime, size)]`),
 * so every engine can read them with its ordinary file tools.
 */
import { createHash } from "node:crypto"
import { createReadStream, existsSync, statSync } from "node:fs"
import { copyFile, mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { z } from "zod"
import { ASSET_ID_PATTERN } from "../assets/confine"
import type { AssetStore } from "../assets/service"
import { CHAT_ASSET_OWNER, CHAT_FILE_KIND, CHAT_IMAGE_KIND, CHAT_UPLOAD_OWNER, portableFileName } from "./service"

export const ATTACHMENTS_DIR = ".gora-attachments"
export const MAX_ATTACHED_FILES = 10

export const fileAttachmentSchema = z.object({
  assetId: z.string().regex(ASSET_ID_PATTERN),
  filename: z.string().max(255).optional(),
  mediaType: z.string().max(150).optional(),
  size: z.number().int().nonnegative().optional(),
})
export type FileAttachment = z.infer<typeof fileAttachmentSchema>

export function formatAttachmentSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 ** 3) return `${(bytes / 1024 / 1024).toFixed(1)} MB`
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`
}

function hashFile(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256")
    createReadStream(path).on("data", (chunk) => hash.update(chunk)).on("error", reject).on("end", () => resolve(hash.digest("hex")))
  })
}

export interface MaterializedAttachments {
  /** One prompt line per attachment, in order. */
  lines: string[]
  saved: Array<{ name: string; relativePath: string; path: string; mime: string; size: number }>
}

/**
 * Copy each attached asset into the turn's working folder. An asset that is
 * unknown, deleted, external or not a chat file (an asset id is not a
 * capability to read any asset) becomes an "unavailable" line, never an error.
 */
export async function materializeAttachments(input: { cwd: string; files: FileAttachment[]; store: AssetStore }): Promise<MaterializedAttachments> {
  const out: MaterializedAttachments = { lines: [], saved: [] }
  const dir = join(input.cwd, ATTACHMENTS_DIR)
  let prepared = false
  for (const file of input.files.slice(0, MAX_ATTACHED_FILES)) {
    const label = file.filename?.trim() || file.assetId
    const record = input.store.get(file.assetId)
    const resolved = record && record.deletedAt === null && (record.kind === CHAT_FILE_KIND || record.kind === CHAT_IMAGE_KIND) &&
      (record.ownerType === CHAT_UPLOAD_OWNER || record.ownerType === CHAT_ASSET_OWNER)
      ? input.store.resolveFile(file.assetId) : null
    if (!record || !resolved || resolved.external) {
      out.lines.push(`[attachment unavailable: ${label}]`)
      continue
    }
    try {
      if (!prepared) {
        await mkdir(dir, { recursive: true })
        // The folder ignores itself, so attachments never show up in `git status`.
        if (!existsSync(join(dir, ".gitignore"))) await writeFile(join(dir, ".gitignore"), "*\n")
        prepared = true
      }
      const clean = portableFileName(file.filename?.trim() || record.name)
      const dot = clean.lastIndexOf(".")
      const stem = dot > 0 ? clean.slice(0, dot) : clean
      const ext = dot > 0 ? clean.slice(dot) : ""
      let name = clean
      let target = join(dir, name)
      for (let n = 2; existsSync(target); n++) {
        // The same bytes under the same name are already there.
        if (statSync(target).size === resolved.size && record.sha256 && (await hashFile(target)) === record.sha256) break
        name = `${stem}-${n}${ext}`
        target = join(dir, name)
      }
      if (!existsSync(target)) await copyFile(resolved.path, target)
      const relativePath = `${ATTACHMENTS_DIR}/${name}`
      out.saved.push({ name, relativePath, path: target, mime: record.mime, size: record.size })
      out.lines.push(`[attached: ${relativePath} (${record.mime}, ${formatAttachmentSize(record.size)})]`)
    } catch {
      out.lines.push(`[attachment unavailable: ${label}]`)
    }
  }
  return out
}
