/**
 * What a plugin's tool returned, in the shape an engine takes: text capped at 30 000 characters, big pages and pictures written
 * into the project (`.gora/plugins/<id>/out/`) and named by path, so a page of HTML never passes through the model. The content is
 * data: it is returned as the tool's result and nothing in it is acted on here.
 */
import { randomBytes } from "node:crypto"
import { lstat, mkdir, realpath, writeFile } from "node:fs/promises"
import { join } from "node:path"

export const MAX_TEXT_CHARS = 30_000
const MAX_IMAGE_BYTES = 8 * 1024 * 1024

export interface MappedResult { text: string; images: Array<{ data: string; mimeType: string }>; isError: boolean }

async function outDir(root: string, pluginId: string): Promise<string | null> {
  try {
    let cur = await realpath(root)
    for (const part of [".gora", "plugins", pluginId, "out"]) {
      cur = join(cur, part)
      const st = await lstat(cur).catch(() => null)
      if (!st) await mkdir(cur)
      else if (st.isSymbolicLink() || !st.isDirectory()) return null
    }
    return cur
  } catch { return null }
}

const extOf = (mime: string) => (mime === "image/jpeg" ? "jpg" : mime === "image/webp" ? "webp" : mime === "image/gif" ? "gif" : mime === "image/svg+xml" ? "svg" : "png")

export async function mapToolResult(result: { content: Array<Record<string, unknown>>; isError: boolean }, options: { root: string | null; pluginId: string }): Promise<MappedResult> {
  const callId = randomBytes(4).toString("hex")
  const texts: string[] = []
  const images: MappedResult["images"] = []
  let imageNo = 0
  for (const block of result.content) {
    if (block.type === "text" && typeof block.text === "string") texts.push(block.text)
    else if (block.type === "image" && typeof block.data === "string" && typeof block.mimeType === "string") {
      const bytes = Buffer.from(block.data, "base64")
      if (bytes.length > MAX_IMAGE_BYTES) { texts.push("[an image was too large to keep]"); continue }
      const dir = options.root ? await outDir(options.root, options.pluginId) : null
      if (dir && /^image\/[a-z0-9.+-]+$/.test(block.mimeType)) {
        const path = join(dir, `${callId}-${++imageNo}.${extOf(block.mimeType)}`)
        await writeFile(path, bytes, { flag: "wx" })
        texts.push(`[image saved: ${path}]`)
      } else texts.push("[an image]")
      if (images.length < 2 && bytes.length <= 1_500_000) images.push({ data: block.data, mimeType: block.mimeType })
    } else if (block.type === "resource" && block.resource && typeof block.resource === "object" && typeof (block.resource as { text?: unknown }).text === "string") texts.push((block.resource as { text: string }).text)
    else texts.push(`[${String(block.type)}]`)
  }
  let text = texts.join("\n")
  if (text.length > MAX_TEXT_CHARS) {
    const dir = options.root ? await outDir(options.root, options.pluginId) : null
    if (dir) {
      const html = /^\s*(<!doctype html|<html)/i.test(text)
      const path = join(dir, `${callId}.${html ? "html" : "txt"}`)
      await writeFile(path, text, { flag: "wx" })
      text = JSON.stringify({ path, bytes: Buffer.byteLength(text), summary: text.slice(0, 300).replace(/\s+/g, " ") })
    } else text = `${text.slice(0, MAX_TEXT_CHARS)}\n[cut]`
  }
  return { text, images, isError: result.isError }
}
