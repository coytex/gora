/**
 * The «Gora» Finder disk: the server's ordinary file tree (the FileManager
 * roots — library, workspaces, …, what agents on the server see) served to
 * Gora's own local WebDAV endpoint (`private-dav.ts`).
 *
 * Listings and metadata go through the authenticated tRPC connection
 * (`fileManager.*`), bytes through `GET /files/raw` (Range) and the chunked
 * `/files/incoming` staged write. Nothing is buffered whole: reads stream the
 * HTTP body, writes keep at most `PIPELINE` chunks in memory.
 *
 * Finder's own metadata (.DS_Store, ._*) never reaches the server; it lives
 * in memory for this run. Listings are cached briefly, and the last good
 * listing answers while the server is unreachable, so Finder keeps a usable
 * (read-only) disk instead of an error dialog.
 */
import { randomBytes } from "node:crypto"
import { fileVersion, type FileEntry } from "../../../server/file-manager/core"
import { DavError, type DavBackend, type DavEntry } from "./private-dav"
import { conflictName, guessMime, isFinderMetadata } from "./private-writeback"

export interface ServerFilesTransport {
  query<T>(path: string, input?: unknown, signal?: AbortSignal): Promise<T>
  mutation<T>(path: string, input?: unknown, signal?: AbortSignal): Promise<T>
  /** Authenticated server resource (bearer added by the connection). */
  fetch(path: string, init: { method?: string; headers?: Record<string, string>; body?: BodyInit | null; signal?: AbortSignal; duplex?: "half" }): Promise<Response>
}

export interface ServerFilesStatus { uploading: number; lastError: string | null; offline: boolean }

/** Bytes per staged-write request (the server bounds one request body by time). */
export const WRITE_CHUNK_BYTES = 4 * 1024 * 1024
/** Staged-write chunks in flight. */
const PIPELINE = 3
const LIST_FRESH_MS = 2_000
const LIST_TIMEOUT_MS = 8_000
const MAX_METADATA_BYTES = 4 * 1024 * 1024
const CHUNK_ATTEMPTS = 6

const parentPath = (path: string) => path.split("/").slice(0, -1).join("/")
const baseName = (path: string) => path.split("/").pop()!
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/** tRPC error code of a failed call, if the server answered at all. */
function trpcCode(error: unknown): string | undefined {
  const value = error as { data?: { code?: string }; shape?: { data?: { code?: string } } } | null
  return value?.data?.code ?? value?.shape?.data?.code
}
function davFromTrpc(error: unknown): never {
  const code = trpcCode(error)
  if (code === "NOT_FOUND") throw new DavError(404)
  if (code === "CONFLICT") throw new DavError(412)
  if (code === "FORBIDDEN" || code === "BAD_REQUEST") throw new DavError(403)
  if (error instanceof DavError) throw error
  throw new DavError(503)
}

export function createServerFilesBackend(options: {
  transport: ServerFilesTransport
  /** Roots shown before the first answer from the server (persisted from the last run). */
  initialRoots?: string[]
  onRoots?(roots: string[]): void
  log?(message: string): void
  now?(): number
}) {
  const { transport } = options
  const log = options.log ?? (() => {})
  const now = options.now ?? Date.now
  const started = now()
  const listings = new Map<string, { at: number; entries: DavEntry[] }>()
  const metadata = new Map<string, { bytes: Buffer; modifiedAt: number }>()
  let metadataBytes = 0, uploading = 0, lastError: string | null = null, offline = false
  let roots = options.initialRoots ?? []

  const toEntry = (entry: FileEntry): DavEntry => entry.kind === "dir"
    ? { name: entry.name, kind: "folder", version: `d-${entry.mtimeMs}`, size: 0, modifiedAt: entry.mtimeMs }
    : { name: entry.name, kind: "file", version: fileVersion(entry.size, entry.mtimeMs), size: entry.size, modifiedAt: entry.mtimeMs, mime: entry.mime ?? guessMime(entry.name) ?? "application/octet-stream" }
  const rootEntry = (name: string): DavEntry => ({ name, kind: "folder", version: `root-${name}`, size: 0, modifiedAt: started })

  async function fetchListing(path: string): Promise<DavEntry[]> {
    const signal = AbortSignal.timeout(LIST_TIMEOUT_MS)
    if (!path) {
      const answer = await transport.query<Array<{ id: string }>>("fileManager.roots", undefined, signal)
      const next = answer.map((root) => root.id)
      if (next.join("\0") !== roots.join("\0")) { roots = next; options.onRoots?.(next) }
      return next.map(rootEntry)
    }
    const answer = await transport.query<{ entries: FileEntry[] }>("fileManager.list", { path }, signal)
    return answer.entries.map(toEntry)
  }

  /** The folder's server entries: fresh for a moment, stale while the server is unreachable. */
  async function listing(path: string): Promise<DavEntry[]> {
    const cached = listings.get(path)
    if (cached && now() - cached.at < LIST_FRESH_MS) return cached.entries
    try {
      const entries = await fetchListing(path)
      listings.set(path, { at: now(), entries })
      if (offline) { offline = false; log("[gora-drive] server answers again") }
      return entries
    } catch (error) {
      const code = trpcCode(error)
      if (code === "NOT_FOUND" || code === "FORBIDDEN" || code === "BAD_REQUEST") { listings.delete(path); throw new DavError(404) }
      if (!offline) { offline = true; log(`[gora-drive] server unreachable, serving the last listing (${error instanceof Error ? error.message : error})`) }
      if (cached) return cached.entries
      if (!path) return roots.map(rootEntry)
      throw new DavError(503)
    }
  }

  function invalidate(...paths: string[]) {
    for (const path of paths) {
      listings.delete(parentPath(path))
      for (const key of [...listings.keys()]) if (key === path || key.startsWith(`${path}/`)) listings.delete(key)
    }
  }

  function metadataChildren(dir: string): DavEntry[] {
    const out: DavEntry[] = []
    for (const [path, value] of metadata) if (parentPath(path) === dir) out.push({ name: baseName(path), kind: "file", version: `m-${value.modifiedAt}-${value.bytes.length}`, size: value.bytes.length, modifiedAt: value.modifiedAt })
    return out
  }

  async function sendChunk(id: string, offset: number, bytes: Buffer) {
    for (let attempt = 1; ; attempt++) {
      try {
        const response = await transport.fetch(`/files/incoming/${id}?offset=${offset}`, {
          method: "PUT", body: bytes as unknown as BodyInit,
          headers: { "content-type": "application/octet-stream" }, signal: AbortSignal.timeout(60_000),
        })
        if (response.status === 204) return
        // An older server without staged writes: this disk is read-only there.
        if (response.status === 404 || response.status === 405) throw new DavError(403)
        if (response.status === 507) throw new DavError(507)
        if (response.status < 500) throw new DavError(response.status === 403 ? 403 : 400)
        throw new Error(`server answered ${response.status}`)
      } catch (error) {
        if (error instanceof DavError || attempt >= CHUNK_ATTEMPTS) throw error
        // A dropped tunnel comes back within seconds; retrying a chunk is idempotent.
        await sleep(Math.min(1_000 * 2 ** (attempt - 1), 15_000))
      }
    }
  }

  async function commit(id: string, path: string, size: number, base: string | null): Promise<"done" | "conflict"> {
    for (let attempt = 1; ; attempt++) {
      try {
        const response = await transport.fetch(`/files/incoming/${id}/commit`, {
          method: "POST", body: JSON.stringify({ path, size, base }),
          headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(60_000),
        })
        if (response.ok) return "done"
        if (response.status === 409) {
          const body = await response.json().catch(() => ({})) as { error?: string }
          if (body.error === "conflict" || body.error === "exists") return "conflict"
          throw new DavError(409)
        }
        if (response.status === 404 || response.status === 405) throw new DavError(403)
        if (response.status < 500) throw new DavError(response.status === 403 ? 403 : response.status === 507 ? 507 : 400)
        throw new Error(`server answered ${response.status}`)
      } catch (error) {
        if (error instanceof DavError || attempt >= CHUNK_ATTEMPTS) throw error
        await sleep(Math.min(1_000 * 2 ** (attempt - 1), 15_000))
      }
    }
  }

  let refreshing: Promise<void> | null = null

  const backend: DavBackend & { status(): ServerFilesStatus; refresh(): Promise<void> } = {
    isUnlocked: () => true,
    status: () => ({ uploading, lastError, offline }),

    /**
     * The server connection is up (again). The disk is mounted before the
     * connection at almost every launch, so its first listing fails and it
     * stayed "server unreachable" until Finder happened to list a folder
     * again (hours later). Ask for the roots now instead.
     */
    refresh() {
      if (!offline) return Promise.resolve()
      refreshing ??= (async () => {
        try {
          const entries = await fetchListing("")
          listings.set("", { at: now(), entries })
          if (offline) { offline = false; log("[gora-drive] server answers again") }
        } catch { /* still unreachable: stays offline, the next listing or connection event retries */ }
      })().finally(() => { refreshing = null })
      return refreshing
    },

    async stat(path) {
      if (!path) return rootEntry("Gora")
      if (isFinderMetadata(baseName(path))) {
        const value = metadata.get(path)
        return value ? metadataChildren(parentPath(path)).find((entry) => entry.name === baseName(path)) ?? null : null
      }
      let entries: DavEntry[]
      try { entries = await listing(parentPath(path)) } catch (error) { if (error instanceof DavError && error.status === 404) return null; throw error }
      const name = baseName(path)
      return entries.find((entry) => entry.name.normalize("NFC") === name) ?? null
    },

    async children(path) {
      return [...(await listing(path)), ...metadataChildren(path)]
    },

    async *read(path, entry, range) {
      const value = metadata.get(path)
      if (value) { yield Buffer.from(value.bytes.subarray(range.start, range.end)); return }
      const abort = new AbortController()
      try {
        const whole = range.start === 0 && range.end === entry.size
        const response = await transport.fetch(`/files/raw?path=${encodeURIComponent(path)}`, {
          method: "GET", signal: abort.signal, headers: whole ? {} : { range: `bytes=${range.start}-${range.end - 1}` },
        }).catch(() => { throw new DavError(503) })
        if (response.status === 404) { invalidate(path); throw new DavError(404) }
        if ((whole ? response.status !== 200 && response.status !== 206 : response.status !== 206) || !response.body) throw new DavError(502)
        for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) yield chunk
      } finally { abort.abort() }
    },

    async write(input) {
      const name = baseName(input.path)
      if (isFinderMetadata(name)) {
        const chunks: Buffer[] = []
        let length = 0
        for await (const chunk of input.body) {
          length += chunk.length
          if (metadataBytes - (metadata.get(input.path)?.bytes.length ?? 0) + length > MAX_METADATA_BYTES) throw new DavError(507)
          chunks.push(Buffer.from(chunk))
        }
        metadataBytes -= metadata.get(input.path)?.bytes.length ?? 0
        const bytes = Buffer.concat(chunks)
        metadata.set(input.path, { bytes, modifiedAt: now() })
        metadataBytes += bytes.length
        return
      }
      if (!parentPath(input.path)) throw new DavError(403) // the roots hold folders only
      const id = randomBytes(16).toString("hex")
      uploading++
      let size = 0
      try {
        const inFlight = new Set<Promise<void>>()
        let failure: unknown = null
        const launch = (offset: number, bytes: Buffer) => {
          const sent: Promise<void> = sendChunk(id, offset, bytes).catch((error) => { failure ??= error }).finally(() => inFlight.delete(sent))
          inFlight.add(sent)
        }
        let pending: Buffer[] = [], pendingBytes = 0
        const flush = async () => {
          if (!pendingBytes) return
          const bytes = Buffer.concat(pending, pendingBytes)
          launch(size - pendingBytes, bytes)
          pending = []; pendingBytes = 0
          while (inFlight.size >= PIPELINE) await Promise.race(inFlight)
          if (failure) throw failure
        }
        for await (const chunk of input.body) {
          let view = Buffer.from(chunk) // the DAV server zeroes its buffers after this yields
          while (view.length) {
            const take = Math.min(view.length, WRITE_CHUNK_BYTES - pendingBytes)
            pending.push(view.subarray(0, take)); pendingBytes += take; size += take
            view = view.subarray(take)
            if (pendingBytes === WRITE_CHUNK_BYTES) await flush()
          }
        }
        await flush()
        await Promise.all(inFlight)
        if (failure) throw failure
        let target = input.path
        if (await commit(id, target, size, input.entry ? input.expectedVersion : null) === "conflict") {
          // Someone changed it on the server meanwhile: keep both.
          target = `${parentPath(input.path)}/${conflictName(name)}`
          if (await commit(id, target, size, null) === "conflict") throw new DavError(412)
          log(`[gora-drive] conflict: saved a copy as ${baseName(target)}`)
        }
        invalidate(input.path, target)
        lastError = null
      } catch (error) {
        void transport.fetch(`/files/incoming/${id}`, { method: "DELETE", signal: AbortSignal.timeout(15_000) }).catch(() => {})
        lastError = error instanceof Error ? error.message : String(error)
        log(`[gora-drive] write of ${size} bytes failed: ${lastError}`)
        throw error instanceof DavError ? error : new DavError(503)
      } finally { uploading-- }
    },

    async mkdir(path) {
      if (!parentPath(path)) throw new DavError(403)
      if (isFinderMetadata(baseName(path))) throw new DavError(403)
      try { await transport.mutation("fileManager.mkdir", { parent: parentPath(path), name: baseName(path) }) } catch (error) { davFromTrpc(error) }
      invalidate(path)
    },

    async move(from, _entry, to) {
      const value = metadata.get(from)
      if (value) { metadata.delete(from); if (isFinderMetadata(baseName(to))) metadata.set(to, value); else metadataBytes -= value.bytes.length; return }
      if (!parentPath(from) || !parentPath(to)) throw new DavError(403)
      if (isFinderMetadata(baseName(to))) throw new DavError(403)
      try {
        let current = from
        if (parentPath(from) !== parentPath(to)) {
          const [moved] = await transport.mutation<FileEntry[]>("fileManager.move", { paths: [from], to: parentPath(to) })
          current = moved?.path ?? `${parentPath(to)}/${baseName(from)}`
        }
        if (baseName(current) !== baseName(to)) await transport.mutation("fileManager.rename", { path: current, name: baseName(to) })
      } catch (error) { invalidate(from, to); davFromTrpc(error) }
      invalidate(from, to)
    },

    async remove(path) {
      const value = metadata.get(path)
      if (value) { metadata.delete(path); metadataBytes -= value.bytes.length; return }
      if (!parentPath(path)) throw new DavError(403)
      // Deleted items go to the server's trash (Файлы → Корзина), never purged here.
      try { await transport.mutation("fileManager.trash", { paths: [path] }) } catch (error) { davFromTrpc(error) }
      invalidate(path)
    },
  }
  return backend
}
export type ServerFilesBackend = ReturnType<typeof createServerFilesBackend>
