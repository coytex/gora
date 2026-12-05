/**
 * «Эмулятор телефона»: the two file jobs of the installer, kept apart so the state machine can be tested with fakes.
 *  - `downloadVerified`: resumable (HTTP Range) download from Google's repository host, sha1-checked, retried.
 *  - `extractZip`: unpacks an SDK archive with Python's zipfile (the server has python3, not unzip), refusing absolute paths,
 *    `..`, symlinks and archives bigger than a limit, dropping the archive's top folder.
 */
import { execFile } from "node:child_process"
import { createHash } from "node:crypto"
import { createReadStream, createWriteStream } from "node:fs"
import { rename, rm, stat } from "node:fs/promises"
import { Readable } from "node:stream"
import { pipeline } from "node:stream/promises"
import { isAllowedDownloadUrl } from "./emulator-manifest"

export class FileJobError extends Error {
  constructor(readonly code: "OFFLINE" | "DOWNLOAD" | "CHECKSUM" | "EXTRACT", message: string) { super(message) }
}

const sizeOf = async (path: string): Promise<number> => (await stat(path).catch(() => null))?.size ?? 0

async function open(url: string, offset: number, doFetch: typeof fetch, signal?: AbortSignal): Promise<Response> {
  let current = url
  for (let hop = 0; hop < 5; hop++) {
    if (!isAllowedDownloadUrl(current)) throw new FileJobError("DOWNLOAD", "The download address is not Google's repository host.")
    const response = await doFetch(current, { redirect: "manual", signal, headers: offset > 0 ? { Range: `bytes=${offset}-` } : {} })
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location")
      if (!location) throw new FileJobError("DOWNLOAD", `HTTP ${response.status} without a location`)
      current = new URL(location, current).toString()
      continue
    }
    return response
  }
  throw new FileJobError("DOWNLOAD", "Too many redirects.")
}

/** Largest manifest or licence text accepted (Google's repository2-3.xml is about 1 MB). */
export const MAX_TEXT_BYTES = 5 * 1024 * 1024

/**
 * Fetches a manifest or licence text: every hop (redirects included) must be on Google's repository host, the body is capped, and
 * the caller's signal is always combined with a timeout (a caller that passes a signal still gets the timeout).
 *
 * Trust root: Google publishes no signature for repository2-3.xml, so the sha1 of each archive comes from the same unsigned list,
 * protected only by TLS to dl.google.com. That is the best the official repository offers.
 */
export async function fetchTextSafe(url: string, signal?: AbortSignal, doFetch: typeof fetch = fetch, timeoutMs = 60_000): Promise<string> {
  const combined = signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs)
  const response = await open(url, 0, doFetch, combined)
  if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`)
  const declared = Number(response.headers.get("content-length") ?? 0)
  if (declared > MAX_TEXT_BYTES) throw new Error("the text is larger than allowed")
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of Readable.fromWeb(response.body as never) as AsyncIterable<Buffer>) {
    total += chunk.length
    if (total > MAX_TEXT_BYTES) throw new Error("the text is larger than allowed")
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString("utf8")
}

export async function sha1Of(path: string): Promise<string> {
  const hash = createHash("sha1")
  await pipeline(createReadStream(path), hash)
  return hash.digest("hex")
}

export interface DownloadOptions {
  url: string
  /** Final path; `<dest>.part` grows until the file is complete and verified. */
  dest: string
  size: number
  sha1: string
  onBytes: (done: number) => void
  signal?: AbortSignal
  fetch?: typeof fetch
  attempts?: number
  sleep?: (ms: number) => Promise<void>
}

export async function downloadVerified(options: DownloadOptions): Promise<void> {
  const { url, dest, size, sha1, signal } = options
  const doFetch = options.fetch ?? fetch
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  const part = `${dest}.part`
  // Already complete and intact from an earlier run.
  if ((await sizeOf(dest)) === size && (await sha1Of(dest)) === sha1) { options.onBytes(size); return }
  await rm(dest, { force: true })
  const attempts = options.attempts ?? 5
  let lastError: unknown
  for (let attempt = 1; attempt <= attempts; attempt++) {
    signal?.throwIfAborted()
    let offset = await sizeOf(part)
    if (offset > size) { await rm(part, { force: true }); offset = 0 }
    try {
      if (offset < size) {
        const response = await open(url, offset, doFetch, signal)
        if (response.status === 416) { await rm(part, { force: true }); throw new Error("range not satisfiable") }
        if (!response.ok || !response.body) throw new FileJobError("DOWNLOAD", `HTTP ${response.status}`)
        // A server that ignores Range sends the whole file again: start over.
        const resumed = response.status === 206 && offset > 0
        // A 206 must continue exactly where the .part ends, or appending would corrupt it: drop the .part and retry from zero.
        if (response.status === 206 && offset > 0) {
          const start = Number(/^bytes (\d+)-/.exec(response.headers.get("content-range") ?? "")?.[1] ?? NaN)
          if (start !== offset) { await rm(part, { force: true }); throw new FileJobError("DOWNLOAD", "The server resumed at the wrong position.") }
        }
        if (!resumed) offset = 0
        let done = offset
        options.onBytes(done)
        const source = Readable.fromWeb(response.body as never)
        source.on("data", (chunk: Buffer) => { done += chunk.length; options.onBytes(Math.min(done, size)) })
        await pipeline(source, createWriteStream(part, { flags: resumed ? "a" : "w" }), ...(signal ? [{ signal }] : []))
      }
      if ((await sizeOf(part)) !== size) throw new FileJobError("DOWNLOAD", "The download ended early.")
      if ((await sha1Of(part)) !== sha1) { await rm(part, { force: true }); throw new FileJobError("CHECKSUM", "The file does not match the checksum Google lists.") }
      await rename(part, dest)
      options.onBytes(size)
      return
    } catch (error) {
      if (signal?.aborted) throw error
      lastError = error
      if (error instanceof FileJobError && error.code === "CHECKSUM" && attempt >= 2) throw error
      if (attempt < attempts) await sleep(Math.min(8000, 500 * 2 ** attempt))
    }
  }
  if (lastError instanceof FileJobError) throw lastError
  const message = lastError instanceof Error ? lastError.message : String(lastError)
  throw new FileJobError(/fetch failed|ENOTFOUND|ECONN|EAI_AGAIN|ETIMEDOUT|network/i.test(message) ? "OFFLINE" : "DOWNLOAD", message.slice(0, 200))
}

export const EXTRACT_SCRIPT = `
import os, shutil, stat, sys, zipfile
zip_path, dest, limit = sys.argv[1], sys.argv[2], int(sys.argv[3])
os.makedirs(dest, exist_ok=True)
root = os.path.realpath(dest)
total = 0
with zipfile.ZipFile(zip_path) as z:
    for info in z.infolist():
        name = info.filename.replace("\\\\", "/")
        parts = [p for p in name.split("/") if p not in ("", ".")]
        if name.startswith("/") or ".." in parts:
            sys.exit("unsafe path in archive: " + name)
        parts = parts[1:]
        if not parts:
            continue
        mode = (info.external_attr >> 16) & 0xFFFF
        if stat.S_ISLNK(mode):
            sys.exit("symlink in archive: " + name)
        target = os.path.realpath(os.path.join(root, *parts))
        if target != root and not target.startswith(root + os.sep):
            sys.exit("unsafe path in archive: " + name)
        if info.is_dir():
            os.makedirs(target, exist_ok=True)
            continue
        total += info.file_size
        if total > limit:
            sys.exit("archive is larger than allowed")
        os.makedirs(os.path.dirname(target), exist_ok=True)
        with z.open(info) as src, open(target, "wb") as out:
            shutil.copyfileobj(src, out, 1 << 20)
        os.chmod(target, 0o755 if mode & 0o111 else 0o644)
`

/** Unpacks `zip` into `dest` (created), dropping the archive's first folder. Throws FileJobError("EXTRACT"). */
export function extractZip(zip: string, dest: string, maxBytes: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile("python3", ["-I", "-c", EXTRACT_SCRIPT, zip, dest, String(maxBytes)], { timeout: 30 * 60_000, signal, maxBuffer: 1024 * 1024 }, (error, _stdout, stderr) => {
      if (!error) return resolve()
      if (signal?.aborted) return reject(error)
      reject(new FileJobError("EXTRACT", (stderr || error.message).trim().split("\n").pop()?.slice(0, 200) ?? "extract failed"))
    })
  })
}
