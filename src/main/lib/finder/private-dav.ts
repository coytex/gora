import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"

/** Trusted-main-only boundary. Never expose the backend or mount session over IPC. */
export interface PrivateEntry { id: string; parentId: string | null; name: string; kind: "file" | "folder"; version?: string; size: number; modifiedAt: number; mime?: string }
export interface PrivateDavBackend {
  isUnlocked(): boolean
  list(): Promise<PrivateEntry[]>
  read(entry: PrivateEntry, range?: { start: number; end: number }): Promise<Uint8Array>
  /** `body` streams the request: memory stays flat whatever the file size. */
  write(input: { entry: PrivateEntry | null; parentId: string | null; name: string; body: AsyncIterable<Uint8Array>; length: number | null; expectedVersion: string | null }): Promise<void>
  mkdir(name: string, parentId: string | null): Promise<void>
  move(entry: PrivateEntry, parentId: string | null, name: string): Promise<void>
  remove(entry: PrivateEntry): Promise<void>
}
/** A path-addressed tree (`""` is the root, `a/b` below it); what the WebDAV server serves. */
export interface DavEntry { name: string; kind: "file" | "folder"; version?: string; id?: string; size: number; modifiedAt: number; mime?: string }
export interface DavBackend {
  isUnlocked(): boolean
  /** `""` is the root folder; null when nothing is there. */
  stat(path: string): Promise<DavEntry | null>
  children(path: string): Promise<DavEntry[]>
  /** The bytes of `[start, end)`, in order; the server zeroes each chunk after sending it. */
  read(path: string, entry: DavEntry, range: { start: number; end: number }): AsyncIterable<Uint8Array>
  /** `body` streams the request: memory stays flat whatever the file size. */
  write(input: { path: string; entry: DavEntry | null; body: AsyncIterable<Uint8Array>; length: number | null; expectedVersion: string | null }): Promise<void>
  mkdir(path: string): Promise<void>
  move(from: string, entry: DavEntry, to: string): Promise<void>
  remove(path: string, entry: DavEntry): Promise<void>
}
export class DavError extends Error { constructor(readonly status: number) { super(`DAV ${status}`) } }
const md5 = (value: string) => createHash("md5").update(value).digest("hex")
const escapeXml = (value: string) => value.replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" }[character]!))
const safeName = (name: string) => name.length > 0 && name.length <= 255 && name !== "." && name !== ".." && !/[\x00-\x1f/\\]/.test(name)
type DavLock = { token: string; version: string | null; expiresAt: number }

/** A Finder read that waits longer than this (server unreachable) fails instead of hanging Finder. */
const READ_TIMEOUT_MS = 20_000
/** Finder reads kept in flight ahead of the one being sent (1 MiB each). */
const READ_AHEAD = 4
const withTimeout = <T>(promise: Promise<T>, ms: number): Promise<T> => new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new DavError(504)), ms)
  promise.then((value) => { clearTimeout(timer); resolve(value) }, (error) => { clearTimeout(timer); reject(error) })
})

/** The vault catalog (id/parent entries, listed whole) as a path tree. */
export function catalogDavBackend(backend: PrivateDavBackend): DavBackend {
  const ROOT: DavEntry = { name: "", kind: "folder", id: "root", size: 0, modifiedAt: 0 }
  function find(entries: PrivateEntry[], path: string): PrivateEntry | null {
    let parent: string | null = null, found: PrivateEntry | null = null
    for (const name of path.split("/")) {
      const matches = entries.filter((entry) => entry.parentId === parent && entry.name.normalize("NFC") === name)
      if (matches.length !== 1) return null
      found = matches[0]; parent = found.id
    }
    return found
  }
  async function located(path: string): Promise<{ entries: PrivateEntry[]; entry: PrivateEntry | null }> {
    const entries = await backend.list()
    return { entries, entry: path ? find(entries, path) : null }
  }
  function parentOf(entries: PrivateEntry[], path: string): { parentId: string | null; name: string } {
    const parts = path.split("/"), name = parts.pop()!
    if (!parts.length) return { parentId: null, name }
    const parent = find(entries, parts.join("/")); if (parent?.kind !== "folder") throw new DavError(409)
    return { parentId: parent.id, name }
  }
  const own = (entries: PrivateEntry[], path: string) => { const entry = find(entries, path); if (!entry) throw new DavError(404); return entry }
  return {
    isUnlocked: () => backend.isUnlocked(),
    async stat(path) { if (!path) return ROOT; return (await located(path)).entry },
    async children(path) {
      const { entries, entry } = await located(path)
      return entries.filter((child) => child.parentId === (entry?.id ?? null))
    },
    async *read(path, entry, range) {
      const item = entry as PrivateEntry
      // Read ahead a few 1 MiB chunks: each one is a server round trip.
      const chunk = 1024 * 1024, window: Array<Promise<Uint8Array>> = []
      let next = range.start
      const fill = () => { while (window.length < READ_AHEAD && next < range.end) { const from = next; next = Math.min(next + chunk, range.end); const read = backend.read(item, { start: from, end: next }); read.catch(() => {}); window.push(read) } }
      try { while (fill(), window.length) yield await window.shift()! }
      finally { for (const pending of window) void pending.then((bytes) => bytes.fill(0), () => {}) }
    },
    async write(input) {
      const entries = await backend.list()
      await backend.write({ entry: input.entry as PrivateEntry | null, ...parentOf(entries, input.path), body: input.body, length: input.length, expectedVersion: input.expectedVersion })
    },
    async mkdir(path) { const parent = parentOf(await backend.list(), path); await backend.mkdir(parent.name, parent.parentId) },
    async move(from, _entry, to) { const entries = await backend.list(), parent = parentOf(entries, to); await backend.move(own(entries, from), parent.parentId, parent.name) },
    async remove(path) { await backend.remove(own(await backend.list(), path)) },
  }
}

export function createPrivateDavServer(options: { backend: PrivateDavBackend; maxWriteBytes?: number }) {
  return createDavServer({ backend: catalogDavBackend(options.backend), maxWriteBytes: options.maxWriteBytes, realm: "Gora Private Vault", rootName: "Gora Private" })
}

export async function createDavServer(options: { backend: DavBackend; maxWriteBytes?: number; realm: string; rootName: string }) {
  const backend = options.backend, maxWriteBytes = options.maxWriteBytes ?? 2 ** 36
  const username = `gora-${randomBytes(8).toString("hex")}`, password = randomBytes(32).toString("hex")
  const prefix = `/${randomBytes(24).toString("hex")}/`, realm = options.realm
  let nonce = randomBytes(32).toString("hex"), accepting = true, closed = false, activeRequests = 0
  const usedNonces = new Map<string, Set<number>>(), locks = new Map<string, DavLock>()
  const idleWaiters = new Set<() => void>()
  const challenge = (res: ServerResponse) => res.writeHead(401, { "WWW-Authenticate": `Digest realm="${realm}", nonce="${nonce}", algorithm=MD5, qop="auth"`, "Cache-Control": "no-store" }).end()
  function authenticate(req: IncomingMessage): boolean {
    const header = req.headers.authorization
    if (!header?.startsWith("Digest ") || header.length > 4096) return false
    const fields = Object.fromEntries([...header.slice(7).matchAll(/(\w+)=(?:"((?:\\.|[^"\\])*)"|([^,\s]+))/g)].map((match) => [match[1], (match[2] ?? match[3]).replace(/\\(.)/g, "$1")]))
    if (fields.username !== username || fields.realm !== realm || fields.nonce !== nonce || fields.uri !== req.url || fields.qop !== "auth" || !/^[0-9a-f]{8}$/i.test(fields.nc ?? "") || !fields.cnonce || fields.cnonce.length > 128 || !/^[0-9a-f]{32}$/i.test(fields.response ?? "")) return false
    const expected = md5(`${md5(`${username}:${realm}:${password}`)}:${nonce}:${fields.nc}:${fields.cnonce}:auth:${md5(`${req.method}:${fields.uri}`)}`)
    if (!timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(fields.response, "hex"))) return false
    // Permit parallel/out-of-order HTTP requests, reject captured replays.
    const used = usedNonces.get(fields.cnonce) ?? new Set<number>(), count = parseInt(fields.nc, 16)
    if (count === 0 || used.has(count)) return false
    if (used.size >= 65536 || usedNonces.size > 8) { nonce = randomBytes(32).toString("hex"); usedNonces.clear(); return false }
    used.add(count); usedNonces.set(fields.cnonce, used); return true
  }
  function assertOpen() { if (!accepting || !backend.isUnlocked()) throw new DavError(423) }
  function assertWritable() { if (closed || !backend.isUnlocked()) throw new DavError(423) }
  function pathOf(url: string): string {
    const pathname = new URL(url, "http://127.0.0.1").pathname
    if (!pathname.startsWith(prefix)) throw new DavError(404)
    const path = decodeURIComponent(pathname.slice(prefix.length)).replace(/\/$/, "")
    if (path && !path.split("/").every(safeName)) throw new DavError(403)
    return path.normalize("NFC")
  }
  /** The folder a new item goes into must exist: 409 otherwise (RFC 4918). */
  async function requireParent(path: string) {
    const parts = path.split("/"), name = parts.pop()!
    if (!safeName(name)) throw new DavError(403)
    const parent = await backend.stat(parts.join("/"))
    if (parent?.kind !== "folder") throw new DavError(409)
  }
  const href = (path: string) => prefix + path.split("/").map(encodeURIComponent).join("/")
  const etagOf = (entry: DavEntry) => `"${entry.version ?? entry.id ?? entry.name}"`
  function properties(entry: DavEntry | null, path: string): string {
    const collection = !entry || entry.kind === "folder", lock = locks.get(path)
    const discovery = lock ? `<D:activelock><D:locktype><D:write/></D:locktype><D:lockscope><D:exclusive/></D:lockscope><D:depth>0</D:depth><D:timeout>Second-3600</D:timeout><D:locktoken><D:href>${lock.token}</D:href></D:locktoken></D:activelock>` : ""
    return `<D:response><D:href>${escapeXml(href(path))}${collection && path ? "/" : ""}</D:href><D:propstat><D:prop><D:displayname>${escapeXml(entry?.name || options.rootName)}</D:displayname><D:resourcetype>${collection ? "<D:collection/>" : ""}</D:resourcetype><D:getcontentlength>${entry?.size ?? 0}</D:getcontentlength><D:getlastmodified>${new Date(entry?.modifiedAt ?? 0).toUTCString()}</D:getlastmodified><D:getetag>${escapeXml(entry ? etagOf(entry) : '"root"')}</D:getetag><D:lockdiscovery>${discovery}</D:lockdiscovery><D:supportedlock><D:lockentry><D:lockscope><D:exclusive/></D:lockscope><D:locktype><D:write/></D:locktype></D:lockentry></D:supportedlock></D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>`
  }
  function assertWriteLock(req: IncomingMessage, path: string) {
    const lock = locks.get(path)
    if (lock && lock.expiresAt <= Date.now()) locks.delete(path)
    else if (lock && !String(req.headers.if ?? "").includes(lock.token)) throw new DavError(423)
  }
  function body(req: IncomingMessage): { body: AsyncIterable<Uint8Array>; length: number | null } {
    const header = req.headers["content-length"], declared = header === undefined ? null : Number(header)
    if (declared !== null && (!Number.isSafeInteger(declared) || declared < 0 || declared > maxWriteBytes)) throw new DavError(413)
    return {
      length: declared,
      body: (async function* () {
        let length = 0
        for await (const chunk of req) {
          assertWritable(); const bytes = chunk as Buffer; length += bytes.length
          if (length > maxWriteBytes || (declared !== null && length > declared)) { bytes.fill(0); throw new DavError(413) }
          try { yield bytes } finally { bytes.fill(0) }
        }
        if (declared !== null && length !== declared) throw new DavError(400)
      })(),
    }
  }
  const server = createServer(async (req, res) => {
    // Browser JavaScript cannot use this endpoint as a cross-origin credential
    // oracle. Native WebDAV sends no Origin and authenticates every operation.
    if (req.headers.origin) { res.writeHead(403).end(); return }
    if (closed || !backend.isUnlocked() || (!accepting && !["PUT", "UNLOCK"].includes(req.method ?? ""))) { res.writeHead(423).end(); return }
    if (!authenticate(req)) { challenge(res); return }
    activeRequests += 1
    // Count the asynchronous handler, not just the HTTP socket: a client
    // disconnect must not make an in-progress encrypted import look drained.
    const finish = () => { activeRequests -= 1; if (!activeRequests) idleWaiters.forEach((callback) => callback()) }
    res.setHeader("Cache-Control", "no-store"); res.setHeader("DAV", "1, 2"); res.setHeader("MS-Author-Via", "DAV")
    try {
      const path = pathOf(req.url!), method = req.method!
      if (method === "OPTIONS") { res.setHeader("Allow", "OPTIONS, PROPFIND, GET, HEAD, PUT, MKCOL, MOVE, DELETE, LOCK, UNLOCK"); res.writeHead(200).end(); return }
      const found = await backend.stat(path); assertWritable()
      const entry = path ? found : null
      if (!accepting && req.method === "PUT" && !locks.has(path)) throw new DavError(423)
      if (method === "PROPFIND") {
        if (req.headers.depth && (typeof req.headers.depth !== "string" || !["0", "1"].includes(req.headers.depth))) throw new DavError(403)
        if (path && !entry) throw new DavError(404)
        let response = properties(entry, path)
        if (req.headers.depth !== "0" && (!entry || entry.kind === "folder")) response += (await backend.children(path)).map((child) => properties(child, path ? `${path}/${child.name}` : child.name)).join("")
        const data = Buffer.from(`<?xml version="1.0" encoding="utf-8"?><D:multistatus xmlns:D="DAV:">${response}</D:multistatus>`)
        res.writeHead(207, { "Content-Type": "application/xml; charset=utf-8", "Content-Length": data.length }).end(data); return
      }
      if (method === "GET" || method === "HEAD") {
        if (!entry || entry.kind !== "file") throw new DavError(404)
        const etag = etagOf(entry)
        if (req.headers["if-match"] && req.headers["if-match"] !== etag && req.headers["if-match"] !== "*") throw new DavError(412)
        let start = 0, end = entry.size, status = 200
        if (req.headers.range) {
          const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range)
          if (!range) throw new DavError(416)
          start = Number(range[1]); end = range[2] ? Math.min(Number(range[2]) + 1, entry.size) : entry.size
          if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= end || start >= entry.size) throw new DavError(416)
          status = 206; res.setHeader("Content-Range", `bytes ${start}-${end - 1}/${entry.size}`)
        }
        const headers = { "Content-Length": end - start, "Content-Type": entry.mime ?? "application/octet-stream", "ETag": etag, "Accept-Ranges": "bytes", "Last-Modified": new Date(entry.modifiedAt).toUTCString() }
        if (method === "HEAD") { res.writeHead(status, headers).end(); return }
        {
          const chunks = backend.read(path, entry, { start, end })[Symbol.asyncIterator]()
          // The first chunk decides the status: an unreachable source answers
          // an error code instead of a truncated 200.
          let next = await withTimeout(chunks.next(), READ_TIMEOUT_MS).catch(async (error) => { void chunks.return?.()?.catch(() => {}); throw error })
          res.writeHead(status, headers)
          let sent = 0
          try {
            for (let first = true; ; first = false) {
              assertOpen()
              if (!first) next = await withTimeout(chunks.next(), READ_TIMEOUT_MS)
              if (next.done) break
              const bytes = next.value
              try {
                sent += bytes.length; if (sent > end - start) throw new DavError(502)
                assertOpen(); await new Promise<void>((resolve, reject) => res.write(bytes, (error?: Error | null) => error ? reject(error) : resolve()))
              } finally { bytes.fill(0) }
            }
            // A source that ended early must not look like a complete file.
            if (sent !== end - start) throw new DavError(502)
          } finally { void chunks.return?.()?.catch(() => {}) }
        }
        res.end(); return
      }
      if (method === "LOCK") {
        if (!path) throw new DavError(405)
        const previous = locks.get(path)
        if (previous && previous.expiresAt > Date.now() && !String(req.headers.if ?? "").includes(previous.token)) throw new DavError(423)
        // LOCK may create a lock-null resource. PUT creates the actual encrypted
        // file; no plaintext placeholder is written to disk.
        const lock = { token: previous?.token ?? `opaquelocktoken:${randomUUID()}`, version: entry?.version ?? null, expiresAt: Date.now() + 3600_000 }
        locks.set(path, lock)
        const data = Buffer.from(`<?xml version="1.0"?><D:prop xmlns:D="DAV:"><D:lockdiscovery><D:activelock><D:locktype><D:write/></D:locktype><D:lockscope><D:exclusive/></D:lockscope><D:depth>0</D:depth><D:timeout>Second-3600</D:timeout><D:locktoken><D:href>${lock.token}</D:href></D:locktoken></D:activelock></D:lockdiscovery></D:prop>`)
        res.writeHead(entry ? 200 : 201, { "Content-Type": "application/xml", "Content-Length": data.length, "Lock-Token": `<${lock.token}>` }).end(data); return
      }
      if (method === "UNLOCK") { const lock = locks.get(path); if (!lock || req.headers["lock-token"] !== `<${lock.token}>`) throw new DavError(409); locks.delete(path); res.writeHead(204).end(); return }
      assertWriteLock(req, path)
      if (method === "PUT") {
        if (entry?.kind === "folder") throw new DavError(405)
        const etag = entry ? etagOf(entry) : null
        if (req.headers["if-none-match"] === "*" && entry) throw new DavError(412)
        if (req.headers["if-match"] && req.headers["if-match"] !== etag && !(req.headers["if-match"] === "*" && entry)) throw new DavError(412)
        const expectedVersion = locks.has(path) ? locks.get(path)!.version : entry?.version ?? null
        if (!entry) await requireParent(path)
        assertWritable(); await backend.write({ path, entry, expectedVersion, ...body(req) })
        if (locks.has(path)) { const current = await backend.stat(path); locks.get(path)!.version = current?.version ?? null }
        res.writeHead(entry ? 204 : 201).end(); return
      }
      if (method === "MKCOL") { if (!path || entry) throw new DavError(405); await requireParent(path); await backend.mkdir(path); res.writeHead(201).end(); return }
      if (method === "DELETE") { if (!entry) throw new DavError(404); await backend.remove(path, entry); locks.delete(path); res.writeHead(204).end(); return }
      if (method === "MOVE") {
        if (!entry || typeof req.headers.destination !== "string") throw new DavError(404)
        const target = new URL(req.headers.destination)
        if (target.origin !== `http://127.0.0.1:${(server.address() as { port: number }).port}` || !target.pathname.startsWith(prefix)) throw new DavError(403)
        const destination = pathOf(target.href)
        if (!destination) throw new DavError(403)
        const existing = destination === path ? null : await backend.stat(destination)
        if (existing && (existing.id === undefined || existing.id !== entry.id)) throw new DavError(412)
        await requireParent(destination); await backend.move(path, entry, destination)
        locks.delete(path); res.writeHead(201).end(); return
      }
      throw new DavError(405)
    } catch (error) {
      if (res.headersSent) { res.destroy(); return }
      const code = (error as { code?: string }).code ?? ""
      res.writeHead(error instanceof DavError ? error.status : /CAS_CONFLICT/.test(code) ? 412 : /LOCKED|UNVERIFIED_HEAD/.test(code) ? 423 : /NO_SPACE|ENOSPC/.test(code) ? 507 : 500).end()
    } finally { finish() }
  })
  // Bodies of multi-gigabyte copies arrive over minutes; headers stay bounded.
  server.requestTimeout = 0; server.headersTimeout = 10_000; server.maxHeadersCount = 40
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve) })
  const port = (server.address() as { port: number }).port
  return {
    /** Main process only. The secret is consumed once by the native mount driver. */
    sessionForNativeMount: () => ({ url: `http://127.0.0.1:${port}${prefix}`, username, password }),
    status: () => ({ accepting, activeRequests, locks: locks.size }),
    beginQuiesce() { accepting = false },
    resume() { if (!closed && backend.isUnlocked()) accepting = true },
    waitForIdle(timeoutMs = 15_000): Promise<void> {
      if (!activeRequests) return Promise.resolve()
      return new Promise((resolve, reject) => { const done = () => { clearTimeout(timer); idleWaiters.delete(done); resolve() }; const timer = setTimeout(() => { idleWaiters.delete(done); reject(new Error("Private file writes are still in progress")) }, timeoutMs); idleWaiters.add(done) })
    },
    async close() { accepting = false; closed = true; locks.clear(); usedNonces.clear(); server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())) },
  }
}
export type PrivateDavServer = Awaited<ReturnType<typeof createPrivateDavServer>>
