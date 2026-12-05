import { mkdir, readFile, writeFile, rename, rm, open } from "node:fs/promises"
import { join, dirname } from "node:path"
import { fail } from "../../../shared/vault/errors"
import {
  assertId,
  hex,
  sha256,
  unhex,
  SEGMENT_SIZE,
  MAX_FILE_SIZE,
} from "../../../shared/vault/format"
import type {
  ResumeState,
  SourceFingerprint,
  VaultTransport,
  VersionRecord,
} from "../../../shared/vault/types"
import { VaultCrypto, type VaultKeys } from "./crypto"
import { encodeJson, parseVrec } from "./catalog"
export interface UploadSource {
  fingerprint(): Promise<SourceFingerprint>
  read(offset: number, length: number): Promise<Uint8Array>
}
export interface UploadOptions {
  fileId: string
  name: string
  mime?: string
  resumeVersionId?: string
  onVersion?: (versionId: string) => void
}
export interface UploadResult {
  fileId: string
  versionId: string
  vrec: VersionRecord
  vrecId: string
  ctBytes: number
}
export async function fileUploadSource(
  path: string,
): Promise<UploadSource & { close(): Promise<void> }> {
  const file = await open(path, "r")
  return {
    fingerprint: async () => {
      const s = await file.stat({ bigint: true })
      if (!s.isFile()) fail("VAULT_E_BAD_HEADER")
      return {
        size: Number(s.size),
        mtime_ns: String(s.mtimeNs),
        ctime_ns: String(s.ctimeNs),
        inode: String(s.ino),
        dev: String(s.dev),
      }
    },
    read: async (offset, length) => {
      const b = new Uint8Array(length)
      let read = 0
      while (read < length) {
        const n = await file.read(b, read, length - read, offset + read)
        if (n.bytesRead === 0) fail("VAULT_E_LENGTH_MISMATCH")
        read += n.bytesRead
      }
      return b
    },
    close: () => file.close(),
  }
}
/** Encrypt-once uploader: reserve index durably BEFORE encrypting, spool BEFORE acknowledging it. */
/** Segment uploads kept in flight at once (each 1 MiB of ciphertext). */
const PIPELINE = 4
export class VaultUploader {
  private static active = new Set<string>()
  private readonly c: VaultCrypto
  constructor(
    private readonly o: {
      crypto: VaultCrypto
      keys: VaultKeys
      transport: VaultTransport
      profileDir: string
      vaultId: string
      deviceId: string
      isUnlocked: () => boolean
      onProgress?: (completed: number) => void
      registerSensitiveBuffers?: (...buffers: Uint8Array[]) => () => void
    },
  ) {
    this.c = o.crypto
    assertId(o.vaultId)
    assertId(o.deviceId)
  }
  private check() {
    if (!this.o.isUnlocked()) fail("VAULT_E_LOCKED")
  }
  private key(name: keyof VaultKeys): Uint8Array {
    this.check()
    return this.o.keys[name]
  }
  private async operation<T>(action: () => Promise<T>): Promise<T> {
    this.check()
    const value = await action()
    try {
      this.check()
    } catch (error) {
      if (value instanceof Uint8Array) this.c.zero(value)
      throw error
    }
    return value
  }
  private base(...parts: string[]) {
    return join(this.o.profileDir, "vault", this.o.vaultId, ...parts)
  }
  private resumePath(version: string) {
    assertId(version)
    return this.base("resume", version + ".gvc")
  }
  private spoolPath(version: string, id: string) {
    assertId(version)
    if (!/^[0-9a-f]{64}$/.test(id)) fail("VAULT_E_BAD_HEADER")
    return this.base("spool", version, id)
  }
  private async atomic(path: string, bytes: Uint8Array) {
    await mkdir(dirname(path), { recursive: true, mode: 0o700 })
    const tmp = path + "." + this.c.id() + ".tmp"
    try {
      const file = await open(tmp, "wx", 0o600)
      try {
        await file.writeFile(bytes)
        await file.sync()
      } finally {
        await file.close()
      }
      await rename(tmp, path)
      const directory = await open(dirname(path), "r")
      try {
        await directory.sync()
      } finally {
        await directory.close()
      }
    } finally {
      await rm(tmp, { force: true })
    }
  }
  private async save(s: ResumeState) {
    this.check()
    await this.operation(() =>
      this.atomic(
        this.resumePath(s.version_id),
        this.c.encryptCache(
          this.o.vaultId,
          s.version_id,
          1,
          encodeJson(s),
          this.key("cache"),
        ),
      ),
    )
  }
  private async clear(s: ResumeState) {
    await rm(this.resumePath(s.version_id), { force: true })
    await rm(this.base("spool", s.version_id), {
      recursive: true,
      force: true,
    })
  }
  private async load(version: string): Promise<ResumeState | null> {
    let bytes: Uint8Array
    try {
      bytes = await this.operation(() => readFile(this.resumePath(version)))
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return null
      throw e
    }
    let s: ResumeState
    try {
      const plain = this.c.decryptCache(
        this.o.vaultId,
        version,
        1,
        bytes,
        this.key("cache"),
      )
      try {
        s = JSON.parse(new TextDecoder().decode(plain)) as ResumeState
      } finally {
        this.c.zero(plain)
      }
    } catch {
      fail("VAULT_E_RESUME_STATE_INVALID")
    }
    if (
      s.v !== 1 ||
      s.vault_id !== this.o.vaultId ||
      s.device_id !== this.o.deviceId ||
      s.version_id !== version ||
      !Number.isSafeInteger(s.hwm) ||
      s.hwm < 0 ||
      s.hwm !== s.objects.length ||
      !/^[0-9a-f]{64}$/.test(s.dk) ||
      !/^[0-9a-f]{32}$/.test(s.np) ||
      s.segment_size !== SEGMENT_SIZE
    )
      return null
    return s
  }
  private async ciphertext(s: ResumeState, index: number): Promise<Uint8Array> {
    const object = s.objects[index]
    if (!object) fail("VAULT_E_RESUME_STATE_INVALID")
    let bytes: Uint8Array
    try {
      bytes = await this.operation(() =>
        readFile(this.spoolPath(s.version_id, object.id)),
      )
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e
      bytes = await this.operation(() =>
        this.o.transport.uploadObject(this.o.vaultId, s.session_id, object.id),
      )
    }
    if (bytes.length !== object.ct_len || sha256(bytes) !== object.id)
      fail("VAULT_E_RESUME_STATE_INVALID")
    return bytes
  }
  async upload(
    source: UploadSource,
    input: UploadOptions,
  ): Promise<UploadResult> {
    const lock = this.base("writer", input.resumeVersionId ?? input.fileId)
    if (VaultUploader.active.has(lock)) fail("VAULT_E_RESUME_STATE_INVALID")
    VaultUploader.active.add(lock)
    try {
      return await this.operation(() => this.uploadOnce(source, input))
    } finally {
      VaultUploader.active.delete(lock)
    }
  }
  private async uploadOnce(
    source: UploadSource,
    input: UploadOptions,
  ): Promise<UploadResult> {
    this.check()
    assertId(input.fileId)
    const fingerprint = await this.operation(() => source.fingerprint())
    if (
      !Number.isSafeInteger(fingerprint.size) ||
      fingerprint.size < 0 ||
      fingerprint.size > MAX_FILE_SIZE
    )
      fail("VAULT_E_TOO_LARGE")
    let state = input.resumeVersionId
      ? await this.operation(() => this.load(input.resumeVersionId!))
      : null
    let old: ResumeState | null = state
    let received: string[] = []
    if (state) {
      if (
        state.file_id !== input.fileId ||
        JSON.stringify(state.fingerprint) !== JSON.stringify(fingerprint)
      )
        state = null
      else {
        try {
          received = (
            await this.operation(() =>
              this.o.transport.uploadStatus(this.o.vaultId, state!.session_id),
            )
          ).received
        } catch (e) {
          if ((e as { code?: string }).code !== "VAULT_E_STAGING_EXPIRED")
            throw e
          received = []
          const session = await this.operation(() =>
            this.o.transport.beginUpload(this.o.vaultId, {
              version_id: state!.version_id,
              streams: [
                {
                  kind: 0,
                  segment_count: Math.max(
                    1,
                    Math.ceil(state!.length / SEGMENT_SIZE),
                  ),
                  ct_bytes:
                    state!.length +
                    16 * Math.max(1, Math.ceil(state!.length / SEGMENT_SIZE)),
                },
              ],
            }),
          )
          state!.session_id = session.session_id
        }
        for (const object of state.objects) {
          if (received.includes(object.id)) continue
          try {
            const bytes = await this.operation(() =>
              readFile(this.spoolPath(state!.version_id, object.id)),
            )
            if (sha256(bytes) !== object.id) state = null
          } catch {
            state = null
          }
          if (!state) break
        }
      }
    }
    if (!state) {
      if (old) {
        await this.operation(() =>
          this.o.transport
            .abortUpload(this.o.vaultId, old.session_id)
            .catch(() => undefined),
        )
        await this.operation(() => this.clear(old))
      } else if (input.resumeVersionId!) {
        await this.operation(() =>
          rm(this.resumePath(input.resumeVersionId!), { force: true }),
        )
        await this.operation(() =>
          rm(this.base("spool", input.resumeVersionId!), {
            recursive: true,
            force: true,
          }),
        )
      }
      const version = this.c.id(),
        dk = this.c.random(32),
        np = this.c.random(16),
        n = Math.max(1, Math.ceil(fingerprint.size / SEGMENT_SIZE))
      const releaseNew = this.o.registerSensitiveBuffers?.(dk, np)
      try {
        const session = await this.operation(() =>
          this.o.transport.beginUpload(this.o.vaultId, {
            version_id: version,
            streams: [
              {
                kind: 0,
                segment_count: n,
                ct_bytes: fingerprint.size + 16 * n,
              },
            ],
          }),
        )
        state = {
          v: 1,
          vault_id: this.o.vaultId,
          version_id: version,
          file_id: input.fileId,
          device_id: this.o.deviceId,
          session_id: session.session_id,
          dk: hex(dk),
          np: hex(np),
          length: fingerprint.size,
          segment_size: SEGMENT_SIZE,
          hwm: 0,
          objects: [],
          fingerprint,
        }
      } finally {
        this.c.zero(dk, np)
        releaseNew?.()
      }
      await this.operation(() => this.save(state!))
      received = []
    }
    const s = state
    input.onVersion?.(s.version_id)
    const dk = unhex(s.dk, 32),
      np = unhex(s.np, 16),
      identity = {
        vaultId: this.o.vaultId,
        fileId: s.file_id,
        versionId: s.version_id,
        kind: 0 as const,
        length: s.length,
        segmentSize: s.segment_size,
      }
    const release = this.o.registerSensitiveBuffers?.(dk, np)
    try {
      // Reconcile the crash window after VREC staging/publication but before local cleanup.
      // Adopt only an authenticated record bound to this exact stream and immutable object list.
      if (s.hwm === Math.max(1, Math.ceil(s.length / SEGMENT_SIZE))) {
        const segmentIds = new Set(s.objects.map((o) => o.id))
        for (const id of received.filter((id) => !segmentIds.has(id))) {
          let record: VersionRecord, bytes: Uint8Array
          try {
            bytes = await this.operation(() =>
              this.o.transport.uploadObject(this.o.vaultId, s.session_id, id),
            )
            if (sha256(bytes) !== id) continue
            record = parseVrec(
              this.c.decryptVersion(identity, bytes, this.key("meta")),
            )
            if (
              record.streams.length !== 1 ||
              record.streams[0].kind !== 0 ||
              JSON.stringify(record.streams[0].segments) !==
                JSON.stringify(s.objects)
            )
              continue
            const unwrapped = this.c.unwrapDataKey(
              identity,
              unhex(record.streams[0].wdk, 144),
              this.key("wrap"),
            )
            try {
              if (
                !this.c.equal(unwrapped.dk, dk) ||
                !this.c.equal(unwrapped.np, np)
              )
                continue
            } finally {
              this.c.zero(unwrapped.dk, unwrapped.np)
            }
          } catch {
            continue
          }
          this.check()
          await this.operation(() =>
            this.o.transport.publishVersion(this.o.vaultId, {
              version_id: s.version_id,
              session_id: s.session_id,
              vrec: id,
              streams: [{ kind: 0, segments: s.objects.map((o) => o.id) }],
            }),
          )
          await this.operation(() => this.clear(s))
          return {
            fileId: s.file_id,
            versionId: s.version_id,
            vrec: record,
            vrecId: id,
            ctBytes: bytes.length + s.objects.reduce((n, o) => n + o.ct_len, 0),
          }
        }
      }
      for (const o of s.objects) {
        this.check()
        if (!received.includes(o.id)) {
          const bytes = await this.operation(() =>
            readFile(this.spoolPath(s.version_id, o.id)),
          )
          await this.operation(() =>
            this.o.transport.putObject(
              this.o.vaultId,
              s.session_id,
              o.id,
              bytes,
              1,
            ),
          )
        }
      }
      const n = Math.max(1, Math.ceil(s.length / SEGMENT_SIZE))
      // A fresh upload reads every plaintext segment once, in order: hash it on
      // the way instead of downloading the ciphertext back afterwards.
      const hasher = s.hwm === 0 ? this.c.createHasher() : null
      // Up to PIPELINE segment uploads in flight; each is spooled and recorded
      // first, so a failed or unfinished put is simply resent on resume.
      const inFlight = new Set<Promise<void>>()
      let putFailure: unknown = null
      const settleOne = async () => { await Promise.race(inFlight); if (putFailure) throw putFailure }
      try {
        for (let i = s.hwm; i < n; i++) {
          this.check()
          s.hwm = i + 1
          await this.operation(() => this.save(s))
          const plain = await this.operation(() =>
            source.read(
              i * SEGMENT_SIZE,
              Math.min(SEGMENT_SIZE, s.length - i * SEGMENT_SIZE),
            ),
          )
          let ct: Uint8Array
          try {
            this.check()
            hasher?.update(plain)
            ct = this.c.encryptSegment(identity, i, plain, dk, np)
          } finally {
            this.c.zero(plain)
          }
          const id = sha256(ct)
          await this.operation(() =>
            this.atomic(this.spoolPath(s.version_id, id), ct),
          )
          s.objects.push({ id, ct_len: ct.length })
          await this.operation(() => this.save(s))
          this.check()
          const put: Promise<void> = this.operation(() =>
            this.o.transport.putObject(this.o.vaultId, s.session_id, id, ct, 1),
          ).then(
            () => { inFlight.delete(put) },
            (error) => { inFlight.delete(put); putFailure ??= error },
          )
          inFlight.add(put)
          if (inFlight.size >= PIPELINE) await settleOne()
          if (putFailure) throw putFailure
          this.o.onProgress?.(s.hwm)
          // At most255 ciphertext segments fit beneath the256MiB spool cap.
          // Every segment removed here has already been acknowledged by this session.
          if (s.objects.length >= 255) {
            const old = s.objects[s.objects.length - 255]
            await this.operation(() =>
              rm(this.spoolPath(s.version_id, old.id), { force: true }),
            )
          }
        }
        while (inFlight.size) await settleOne()
      } catch (error) {
        // Let in-flight puts finish before the error leaves (no orphaned writes).
        await Promise.allSettled([...inFlight])
        hasher?.dispose()
        throw error
      }
      const self = this
      const chunks = async function* () {
        for (let i = 0; i < n; i++) {
          self.check()
          const ct = await self.operation(() => self.ciphertext(s, i))
          self.check()
          const p = self.c.decryptSegment(identity, i, ct, dk, np)
          try {
            yield p
          } finally {
            self.c.zero(p)
          }
        }
      }
      const hash = hasher ? hasher.final() : await this.operation(() => this.c.hashChunks(chunks()))
      this.check()
      const finalFingerprint = await this.operation(() => source.fingerprint()),
        sourceChanged =
          JSON.stringify(finalFingerprint) !== JSON.stringify(s.fingerprint)
      const vrec: VersionRecord = {
        v: 1,
        created_at: Date.now(),
        device_id: this.o.deviceId,
        source: {
          name: input.name,
          mime: input.mime ?? "application/octet-stream",
          mtime: Number(BigInt(s.fingerprint.mtime_ns) / 1000000n),
        },
        streams: [
          {
            kind: 0,
            wdk: hex(this.c.wrapDataKey(identity, dk, np, this.key("wrap"))),
            segment_size: SEGMENT_SIZE,
            length: s.length,
            plain_hash: hash,
            segments: s.objects,
          },
        ],
        source_changed_during_upload: sourceChanged,
      }
      const bytes = this.c.encryptVersion(
          identity,
          encodeJson(vrec),
          this.key("meta"),
        ),
        id = sha256(bytes)
      await this.operation(() =>
        this.o.transport.putObject(this.o.vaultId, s.session_id, id, bytes, 2),
      )
      const status = await this.operation(() =>
        this.o.transport.uploadStatus(this.o.vaultId, s.session_id),
      )
      if (
        [...s.objects.map((o) => o.id), id].some(
          (id) => !status.received.includes(id),
        )
      )
        fail("VAULT_E_STAGING_INCOMPLETE")
      this.check()
      await this.operation(() =>
        this.o.transport.publishVersion(this.o.vaultId, {
          version_id: s.version_id,
          session_id: s.session_id,
          vrec: id,
          streams: [{ kind: 0, segments: s.objects.map((o) => o.id) }],
        }),
      )
      await this.operation(() => this.clear(s))
      return {
        fileId: s.file_id,
        versionId: s.version_id,
        vrec,
        vrecId: id,
        ctBytes: bytes.length + s.objects.reduce((n, o) => n + o.ct_len, 0),
      }
    } finally {
      this.c.zero(dk, np)
      release?.()
      s.dk = ""
      s.np = ""
    }
  }
}
