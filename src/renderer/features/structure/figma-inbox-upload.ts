import type { FigmaReceived } from "../../../shared/figma-import"

const CHUNK = 4 * 1024 * 1024

type Write = (input: { stamp: string; path: string; offset: number; base64: string }) => Promise<unknown>

export const inboxStampOf = (now = new Date()): string => now.toISOString().slice(0, 19).replace(/[-:]/g, "").replace("T", "-")

function toBase64(bytes: Uint8Array): string {
  let bin = ""
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(bin)
}

/** Sends a received plugin file to the project's import inbox on the server, file by file in chunks. Returns the stamp (the folder name). */
export async function uploadToInbox(write: Write, received: FigmaReceived, onProgress?: (done: number, total: number) => void, now = new Date()): Promise<string> {
  const stamp = inboxStampOf(now)
  const files = [{ path: "export.json", bytes: new TextEncoder().encode(received.json) }, ...received.media]
  const total = files.reduce((n, f) => n + f.bytes.length, 0)
  let done = 0
  for (const f of files) {
    let offset = 0
    do {
      const part = f.bytes.subarray(offset, offset + CHUNK)
      await write({ stamp, path: f.path, offset, base64: toBase64(part) })
      offset += part.length
      done += part.length
      onProgress?.(done, total)
    } while (offset < f.bytes.length)
  }
  return stamp
}
