/**
 * Write-back layer between Finder's WebDAV mount and the vault. A Finder write
 * lands in a local spool (AES-CTR under a random queue key that is kept in the
 * login Keychain via safeStorage, so no plaintext touches the disk) and answers
 * at once; a single worker then uploads it into the vault, retrying with
 * backoff while the server is unreachable. Listing overlays the queue, so a
 * copied file is visible immediately and survives a Gora restart.
 *
 * Finder metadata (.DS_Store, AppleDouble ._*) never reaches the vault: it is
 * kept in memory for the session only.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto"
import { mkdir, open, readdir, readFile, rename, rm, writeFile } from "node:fs/promises"
import { extname, join } from "node:path"
import type { SafeStorageLike } from "../safe-storage"
import type { UploadSource } from "../vault/upload"
import type { PrivateDavBackend, PrivateEntry } from "./private-dav"
import { tm } from "../i18n"

/** The vault side the queue uploads into (see vault-backend.ts). */
export interface VaultFinderTarget {
  isUnlocked(): boolean
  list(): Promise<PrivateEntry[]>
  read(entry: PrivateEntry, range?: { start: number; end: number }): Promise<Uint8Array>
  /** `fileId` replaces that existing file; otherwise `newFileId` names the new one. */
  upload(input: { fileId: string | null; newFileId?: string; parentId: string | null; name: string; mime?: string; expectedVersion: string | null; source: UploadSource; resumeVersionId?: string; onVersion?: (versionId: string) => void }): Promise<void>
  mkdir(name: string, parentId: string | null): Promise<void>
  move(entry: PrivateEntry, parentId: string | null, name: string): Promise<void>
  remove(entry: PrivateEntry): Promise<void>
}

interface QueuedMeta {
  id: string
  /** Existing vault file this write replaces, if any. */
  fileId: string | null
  parentId: string | null
  name: string
  expectedVersion: string | null
  size: number
  iv: string
  createdAt: number
  sequence: number
  /** Upload already started: resume it instead of restaging every segment. */
  resumeVersionId?: string
  /** The file id that upload is for. */
  resumeFileId?: string
  /** Stable id for a new file, so a resumed upload targets the same file. */
  newFileId?: string
}
interface Queued extends QueuedMeta { cancelled?: boolean }
export interface WritebackStatus { pending: number; uploading: string | null; lastError: string | null }

const METADATA = /^(\.DS_Store|\._.*|\.localized|\.TemporaryItems|\.Trashes|\.fseventsd|\.Spotlight-V100|\.apdisk|Icon\r)$/
export const isFinderMetadata = (name: string) => METADATA.test(name)
const MAX_METADATA_BYTES = 4 * 1024 * 1024
const MIME: Record<string, string> = {
  ".txt": "text/plain", ".md": "text/markdown", ".csv": "text/csv", ".json": "application/json", ".pdf": "application/pdf",
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".heic": "image/heic",
  ".mp4": "video/mp4", ".mov": "video/quicktime", ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".zip": "application/zip",
  ".doc": "application/msword", ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
}
export const guessMime = (name: string) => MIME[extname(name).toLowerCase()]

/** CTR counter for a byte offset: iv + offset/16 (128-bit, wrapping). */
function counterAt(iv: Buffer, offset: number): Buffer {
  const out = Buffer.from(iv)
  let carry = BigInt(Math.floor(offset / 16))
  for (let i = 15; i >= 0 && carry > 0n; i--) {
    const sum = BigInt(out[i]) + (carry & 0xffn)
    out[i] = Number(sum & 0xffn)
    carry = (carry >> 8n) + (sum >> 8n)
  }
  return out
}

export function conflictName(name: string, at = new Date()): string {
  const extension = extname(name), base = extension ? name.slice(0, -extension.length) : name
  const stamp = `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")} ${String(at.getHours()).padStart(2, "0")}-${String(at.getMinutes()).padStart(2, "0")}`
  return tm("srvFiles.finder.conflictCopy", { base, stamp, extension })
}

export async function createWritebackBackend(options: {
  target: VaultFinderTarget
  directory: string
  secrets: SafeStorageLike
  /** Backoff bounds for uploads that fail (server unreachable). */
  retryMs?: { initial: number; max: number }
  onChange?: () => void
}): Promise<PrivateDavBackend & {
  status(): WritebackStatus
  /** Uploads every queued write it can now (e.g. after unlock or reconnect). */
  flush(): void
  /** Resolves once the queue is empty or the timeout elapses. */
  drain(timeoutMs: number): Promise<boolean>
  close(): void
}> {
  const { target, directory } = options
  const retry = options.retryMs ?? { initial: 2_000, max: 60_000 }
  await mkdir(directory, { recursive: true, mode: 0o700 })
  // One queue key per profile, protected by the login Keychain (safeStorage).
  const keyFile = join(directory, "queue.key")
  let key: Buffer
  try {
    key = Buffer.from(options.secrets.decryptString(await readFile(keyFile)), "base64")
    if (key.length !== 32) throw new Error("bad key")
  } catch {
    key = randomBytes(32)
    // A new key orphans any older spool: it can no longer be decrypted.
    for (const name of await readdir(directory)) if (name !== "queue.key") await rm(join(directory, name), { force: true })
    const temporary = `${keyFile}.${process.pid}.tmp`
    await writeFile(temporary, options.secrets.encryptString(key.toString("base64")), { mode: 0o600 })
    await rename(temporary, keyFile)
  }
  const dataPath = (id: string) => join(directory, `${id}.data`)
  const metaPath = (id: string) => join(directory, `${id}.meta`)
  const sealMeta = (meta: QueuedMeta): Buffer => {
    const iv = randomBytes(12), cipher = createCipheriv("aes-256-gcm", key, iv)
    const body = Buffer.concat([cipher.update(JSON.stringify(meta), "utf8"), cipher.final()])
    return Buffer.concat([iv, cipher.getAuthTag(), body])
  }
  const openMeta = (bytes: Buffer): QueuedMeta => {
    const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12))
    decipher.setAuthTag(bytes.subarray(12, 28))
    return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString("utf8"))
  }
  // Meta writes and deletes run in order, so a late save never resurrects a finished item.
  let metaChain: Promise<unknown> = Promise.resolve()
  const inOrder = <T>(operation: () => Promise<T>): Promise<T> => { const next = metaChain.then(operation, operation); metaChain = next.catch(() => {}); return next }
  const removed = new Set<string>()
  const saveMeta = (meta: QueuedMeta) => inOrder(async () => {
    if (removed.has(meta.id)) return
    const temporary = `${metaPath(meta.id)}.${randomBytes(4).toString("hex")}.tmp`
    await writeFile(temporary, sealMeta(meta), { mode: 0o600 })
    await rename(temporary, metaPath(meta.id))
  })
  const discard = (id: string) => inOrder(async () => {
    removed.add(id)
    await rm(metaPath(id), { force: true })
    await rm(dataPath(id), { force: true })
  })

  const queue = new Map<string, Queued>()
  let sequence = 0
  for (const name of await readdir(directory)) {
    if (!name.endsWith(".meta")) continue
    try {
      const meta = openMeta(await readFile(join(directory, name)))
      queue.set(meta.id, meta)
      sequence = Math.max(sequence, meta.sequence)
    } catch {
      /* Unreadable entry: leave it for inspection, never upload garbage. */
    }
  }
  const metadata = new Map<string, { bytes: Buffer; modifiedAt: number }>()
  const metadataKey = (parentId: string | null, name: string) => `${parentId ?? ""}/${name}`
  const metadataId = (k: string) => `meta-${createHash("sha256").update(k).digest("hex").slice(0, 32)}`
  const queuedId = (item: Queued) => item.fileId ?? `queued-${item.id}`
  const ordered = () => [...queue.values()].filter((item) => !item.cancelled).sort((a, b) => a.sequence - b.sequence)

  let uploading: Queued | null = null, lastError: string | null = null, closed = false
  let timer: NodeJS.Timeout | null = null, delay = retry.initial
  const drainWaiters = new Set<() => void>()
  const changed = () => {
    try { options.onChange?.() } catch { /* observers cannot break the queue */ }
    if (!queue.size) drainWaiters.forEach((done) => done())
  }

  function sourceFor(item: Queued): UploadSource {
    return {
      fingerprint: async () => ({ size: item.size, mtime_ns: String(BigInt(item.createdAt) * 1_000_000n), ctime_ns: String(BigInt(item.createdAt) * 1_000_000n), inode: item.id, dev: "gora-finder-queue" }),
      read: (offset, length) => readSpool(item, offset, length),
    }
  }
  async function readSpool(item: QueuedMeta, offset: number, length: number): Promise<Uint8Array> {
    const file = await open(dataPath(item.id), "r")
    try {
      const skip = offset % 16, cipherBytes = Buffer.alloc(length + skip)
      let read = 0
      while (read < cipherBytes.length) {
        const { bytesRead } = await file.read(cipherBytes, read, cipherBytes.length - read, offset - skip + read)
        if (!bytesRead) throw Object.assign(new Error("Spool truncated"), { code: "VAULT_E_LENGTH_MISMATCH" })
        read += bytesRead
      }
      const decipher = createDecipheriv("aes-256-ctr", key, counterAt(Buffer.from(item.iv, "hex"), offset - skip))
      const plain = Buffer.concat([decipher.update(cipherBytes), decipher.final()])
      cipherBytes.fill(0)
      const out = new Uint8Array(plain.subarray(skip))
      plain.fill(0)
      return out
    } finally { await file.close() }
  }

  async function uploadNext(): Promise<void> {
    if (closed || uploading || !target.isUnlocked()) return
    const item = ordered()[0]
    if (!item) return
    uploading = item; changed()
    try {
      const attempt = async (fileId: string | null, name: string, expectedVersion: string | null) => {
        if (!fileId && !item.newFileId) { item.newFileId = randomBytes(16).toString("hex"); await saveMeta(item) }
        const uploadId = fileId ?? item.newFileId!
        return target.upload({
          fileId, ...(fileId ? {} : { newFileId: item.newFileId }), parentId: item.parentId, name, mime: guessMime(name), expectedVersion, source: sourceFor(item),
          ...(item.resumeVersionId && item.resumeFileId === uploadId ? { resumeVersionId: item.resumeVersionId } : {}),
          onVersion: (versionId) => {
            if (item.resumeVersionId === versionId && item.resumeFileId === uploadId) return
            item.resumeVersionId = versionId; item.resumeFileId = uploadId
            if (queue.has(item.id)) void saveMeta(item).catch(() => {})
          },
        })
      }
      let fileId = item.fileId, expectedVersion = item.expectedVersion
      if (!fileId) {
        // An earlier queued write of this same path may have created the file already.
        const existing = (await target.list()).find((entry) => entry.kind === "file" && entry.parentId === item.parentId && entry.name.normalize("NFC") === item.name)
        if (existing) { fileId = existing.id; expectedVersion = existing.version ?? null }
      }
      try {
        await attempt(fileId, item.name, expectedVersion)
      } catch (error) {
        if (!/CAS_CONFLICT/.test((error as { code?: string }).code ?? "")) throw error
        // Someone changed the file meanwhile: keep both, never overwrite silently.
        await attempt(null, conflictName(item.name), null)
      }
      if (item.cancelled) {
        // Deleted in Finder while it was uploading: move the result to the vault trash.
        const landed = (await target.list()).find((entry) => entry.parentId === item.parentId && entry.name === item.name)
        if (landed) await target.remove(landed).catch(() => {})
      }
      queue.delete(item.id)
      await discard(item.id)
      lastError = null; delay = retry.initial
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error)
      schedule(delay)
      delay = Math.min(delay * 2, retry.max)
      return
    } finally {
      uploading = null
      changed()
    }
    if (ordered().length) void uploadNext()
  }
  function schedule(ms: number) {
    if (closed || timer) return
    timer = setTimeout(() => { timer = null; void uploadNext() }, ms)
    timer.unref?.()
  }
  function flush() {
    if (timer) { clearTimeout(timer); timer = null }
    delay = retry.initial
    void uploadNext()
  }
  // Remove queued entries already superseded, and anything cancelled.
  for (const item of [...queue.values()]) if (item.cancelled) { queue.delete(item.id); await discard(item.id) }

  async function spool(body: AsyncIterable<Uint8Array>, id: string, iv: Buffer): Promise<number> {
    const file = await open(dataPath(id), "wx", 0o600)
    const cipher = createCipheriv("aes-256-ctr", key, iv)
    let size = 0
    try {
      for await (const chunk of body) {
        size += chunk.length
        const encrypted = cipher.update(chunk)
        await file.write(encrypted)
      }
      const tail = cipher.final()
      if (tail.length) await file.write(tail)
      await file.sync()
    } catch (error) {
      await file.close().catch(() => {})
      await rm(dataPath(id), { force: true })
      throw error
    }
    await file.close()
    return size
  }

  async function list(): Promise<PrivateEntry[]> {
    const base = target.isUnlocked() ? await target.list() : []
    const queued = ordered()
    const replaced = new Set(queued.map((item) => item.fileId).filter(Boolean) as string[])
    // Newest write per path wins.
    const byPath = new Map<string, Queued>()
    for (const item of queued) byPath.set(`${item.parentId ?? ""}/${item.name}`, item)
    const entries = base.filter((entry) => !replaced.has(entry.id) && !(entry.kind === "file" && byPath.has(`${entry.parentId ?? ""}/${entry.name.normalize("NFC")}`)))
    for (const item of byPath.values()) {
      const replacedEntry = item.fileId ? base.find((entry) => entry.id === item.fileId) : undefined
      entries.push({ id: queuedId(item), parentId: item.parentId, name: item.name, kind: "file", version: `queued-${item.id}`, size: item.size, modifiedAt: item.createdAt, mime: guessMime(item.name) ?? replacedEntry?.mime })
    }
    for (const [k, value] of metadata) {
      const slash = k.indexOf("/"), parentId = k.slice(0, slash) || null, name = k.slice(slash + 1)
      entries.push({ id: metadataId(k), parentId, name, kind: "file", version: `${metadataId(k)}-${value.modifiedAt}`, size: value.bytes.length, modifiedAt: value.modifiedAt })
    }
    return entries
  }
  const queuedFor = (entry: PrivateEntry) => entry.version?.startsWith("queued-") ? queue.get(entry.version.slice(7)) ?? null : null
  const metadataFor = (entry: PrivateEntry) => entry.id.startsWith("meta-") ? metadataKey(entry.parentId, entry.name) : null

  const backend = {
    isUnlocked: () => target.isUnlocked(),
    list,
    async read(entry: PrivateEntry, range?: { start: number; end: number }) {
      const item = queuedFor(entry)
      if (item) {
        const start = range?.start ?? 0, end = Math.min(range?.end ?? item.size, item.size)
        return end > start ? readSpool(item, start, end - start) : new Uint8Array()
      }
      const k = metadataFor(entry)
      if (k) {
        const value = metadata.get(k)
        if (!value) throw Object.assign(new Error("missing"), { code: "ENOENT" })
        return new Uint8Array(value.bytes.subarray(range?.start ?? 0, range?.end ?? value.bytes.length))
      }
      return target.read(entry, range)
    },
    async write(input: Parameters<PrivateDavBackend["write"]>[0]) {
      if (isFinderMetadata(input.name)) {
        const chunks: Buffer[] = []; let size = 0
        for await (const chunk of input.body) {
          size += chunk.length
          if (size > MAX_METADATA_BYTES) throw Object.assign(new Error("Finder metadata too large"), { code: "VAULT_E_TOO_LARGE" })
          chunks.push(Buffer.from(chunk))
        }
        metadata.set(metadataKey(input.parentId, input.name), { bytes: Buffer.concat(chunks), modifiedAt: Date.now() })
        return
      }
      const previous = input.entry ? queuedFor(input.entry) : null
      // A WebDAV lock remembers the queued version of our own earlier write; once
      // that write has landed, the entry's current version is that same content.
      const expected = input.expectedVersion?.startsWith("queued-") && !queue.has(input.expectedVersion.slice(7)) ? input.entry?.version ?? null : input.expectedVersion
      const id = randomBytes(16).toString("hex"), iv = randomBytes(16)
      const size = await spool(input.body, id, iv)
      const meta: QueuedMeta = {
        id,
        fileId: previous ? previous.fileId : input.entry?.id ?? null,
        parentId: input.parentId,
        name: input.name.normalize("NFC"),
        expectedVersion: previous ? previous.expectedVersion : expected,
        size, iv: iv.toString("hex"), createdAt: Date.now(), sequence: ++sequence,
      }
      try { await saveMeta(meta) } catch (error) { await discard(id); throw error }
      // A newer write to the same file supersedes queued ones that have not started.
      for (const item of ordered())
        if (item !== uploading && item.parentId === meta.parentId && item.name === meta.name) { queue.delete(item.id); await discard(item.id) }
      queue.set(id, meta)
      changed()
      flush()
    },
    mkdir: (name: string, parentId: string | null) => target.mkdir(name, parentId),
    async move(entry: PrivateEntry, parentId: string | null, name: string) {
      const k = metadataFor(entry)
      if (k) {
        const value = metadata.get(k); metadata.delete(k)
        if (value && !isFinderMetadata(name)) {
          // Renamed out of the metadata namespace: it becomes a real file.
          const bytes = value.bytes
          await backend.write({ entry: null, parentId, name, expectedVersion: null, length: bytes.length, body: (async function* () { yield bytes })() })
        } else if (value) metadata.set(metadataKey(parentId, name), value)
        return
      }
      const items = ordered().filter((item) => queuedId(item) === entry.id)
      if (items.length) {
        if (items[0].fileId) await target.move({ ...entry, id: items[0].fileId }, parentId, name)
        for (const item of items) {
          if (item === uploading) continue
          item.parentId = parentId; item.name = name.normalize("NFC")
          await saveMeta(item)
        }
        changed()
        return
      }
      await target.move(entry, parentId, name)
    },
    async remove(entry: PrivateEntry) {
      const k = metadataFor(entry)
      if (k) { metadata.delete(k); return }
      const items = [...queue.values()].filter((item) => queuedId(item) === entry.id)
      if (items.length) {
        for (const item of items) {
          if (item === uploading) { item.cancelled = true; continue }
          queue.delete(item.id); await discard(item.id)
        }
        const fileId = items[0].fileId
        if (fileId) {
          const real = (await target.list()).find((candidate) => candidate.id === fileId)
          if (real) await target.remove(real)
        }
        changed()
        return
      }
      await target.remove(entry)
    },
    status: (): WritebackStatus => ({ pending: ordered().length, uploading: uploading?.name ?? null, lastError }),
    flush,
    drain(timeoutMs: number): Promise<boolean> {
      if (!queue.size) return Promise.resolve(true)
      return new Promise((resolve) => {
        const done = () => { clearTimeout(t); drainWaiters.delete(done); resolve(!queue.size) }
        const t = setTimeout(done, timeoutMs)
        drainWaiters.add(done)
      })
    },
    close() {
      closed = true
      if (timer) clearTimeout(timer)
      timer = null
      key.fill(0)
    },
  } satisfies PrivateDavBackend & Record<string, unknown>
  return backend
}
export type WritebackBackend = Awaited<ReturnType<typeof createWritebackBackend>>
