import type Database from "better-sqlite3"
import { randomBytes } from "node:crypto"
import {
  mkdirSync,
  writeFileSync,
  readFileSync,
  renameSync,
  rmSync,
  existsSync,
  copyFileSync,
} from "node:fs"
import { join, dirname, resolve, relative } from "node:path"
import { fail } from "../../shared/vault/errors"
import {
  assertHash,
  assertId,
  checkHeader,
  hex,
  parseManifestHeader,
  proofOf,
  rootHead,
  sha256,
  ZERO_HASH,
} from "../../shared/vault/format"
import type {
  CommitRefs,
  CreateVaultRequest,
  ObjectKind,
  PublishVersion,
  RootRecord,
  UploadDeclaration,
  VaultDescriptor,
  VaultTransport,
  VaultBackup,
  VaultBackupManifest,
} from "../../shared/vault/types"
const WEEK = 7 * 86400000,
  MONTH = 30 * 86400000
interface SessionRow {
  session_id: string
  vault_id: string
  version_id: string
  device_id: string
  declared_json: string
  state: number
  expires_at: number
}
interface ObjectRow {
  object_id: string
  kind: ObjectKind
  byte_length: number
  state: number
  session_id: string | null
  created_at: number
}
/** The only crypto in this server module is SHA-256 and CSPRNG opaque ids. */
export class SqliteVaultStore {
  private readonly db: Database.Database
  private readonly dataRoot: string
  private readonly now: () => number
  constructor(options: {
    db: Database.Database
    dataRoot: string
    now?: () => number
    afterPublishRename?: (index: number) => void
  }) {
    this.db = options.db
    this.dataRoot = resolve(options.dataRoot)
    this.now = options.now ?? Date.now
    this.afterRename = options.afterPublishRename
    mkdirSync(join(this.dataRoot, "vault"), { recursive: true, mode: 0o700 })
    this.recoverPublishing()
  }
  private afterRename?: (index: number) => void
  private id(): string {
    return randomBytes(16).toString("hex")
  }
  private path(vaultId: string, ...parts: string[]): string {
    assertId(vaultId)
    const p = resolve(this.dataRoot, "vault", vaultId, ...parts)
    if (relative(join(this.dataRoot, "vault", vaultId), p).startsWith(".."))
      fail("VAULT_E_BAD_HEADER")
    return p
  }
  private objectPath(v: string, id: string): string {
    assertHash(id)
    return this.path(v, "objects", id.slice(0, 2), id.slice(2, 4), id)
  }
  private stagePath(v: string, s: string, id: string): string {
    assertId(s)
    assertHash(id)
    return this.path(v, "staging", s, id)
  }
  private objectRow(v: string, id: string): ObjectRow | undefined {
    assertId(v)
    assertHash(id)
    return this.db
      .prepare("SELECT * FROM vault_objects WHERE vault_id=? AND object_id=?")
      .get(v, id) as ObjectRow | undefined
  }
  private descriptor(v: string): VaultDescriptor {
    assertId(v)
    const row = this.db.prepare("SELECT * FROM vault WHERE id=?").get(v) as
      | {
          id: string
          created_at: number
          vrk_check: string
          head_revision: number
          head_hash: string
        }
      | undefined
    if (!row) fail("VAULT_E_INCOMPLETE")
    const envelopes = this.db
      .prepare(
        "SELECT envelope_id,type,created_at,superseded_by,revoked_at FROM vault_envelopes WHERE vault_id=? ORDER BY created_at",
      )
      .all(v) as VaultDescriptor["envelopes"]
    const verified = this.db
      .prepare(
        "SELECT at,details_json FROM vault_audit WHERE vault_id=? AND kind='recovery-verified' ORDER BY at DESC LIMIT 1",
      )
      .get(v) as { at: number; details_json: string } | undefined
    const recovery = envelopes.find(
      (e) => e.type === 2 && e.revoked_at === null && e.superseded_by === null,
    )
    const recoveryVerified =
      verified &&
      recovery &&
      JSON.parse(verified.details_json).envelope_id === recovery.envelope_id
        ? verified.at
        : null
    return {
      vault_id: v,
      suite: 1,
      format: 1,
      created_at: row.created_at,
      vrk_check: row.vrk_check,
      head_revision: row.head_revision,
      head_hash: row.head_hash,
      envelopes,
      recovery_verified_at: recoveryVerified,
    }
  }
  private session(
    v: string,
    s: string,
    device: string,
    allowPublishing = false,
  ): SessionRow {
    assertId(v)
    assertId(s)
    const row = this.db
      .prepare(
        "SELECT * FROM vault_upload_sessions WHERE vault_id=? AND session_id=?",
      )
      .get(v, s) as SessionRow | undefined
    if (!row || row.device_id !== device) fail("VAULT_E_GRANT_MISMATCH")
    if (
      ((!allowPublishing || row.state !== 2) && row.expires_at < this.now()) ||
      row.state === 4 ||
      row.state === 5
    )
      fail("VAULT_E_STAGING_EXPIRED")
    if (row.state !== 1 && !(allowPublishing && [2, 3].includes(row.state)))
      fail("VAULT_E_STAGING_EXPIRED")
    return row
  }
  private validateEnvelope(
    v: string,
    bytes: Uint8Array,
  ): { id: string; type: 1 | 2 } {
    checkHeader(bytes, "GVE1", 160, [7])
    if (
      bytes.length !== 160 ||
      hex(bytes.subarray(8, 24)) !== v ||
      ![1, 2].includes(bytes[5])
    )
      fail("VAULT_E_BAD_HEADER")
    return { id: hex(bytes.subarray(24, 40)), type: bytes[5] as 1 | 2 }
  }
  private saveEnvelope(
    v: string,
    bytes: Uint8Array,
    supersedes?: string,
  ): void {
    const e = this.validateEnvelope(v, bytes)
    if (supersedes) {
      assertId(supersedes)
      const old = this.db
        .prepare(
          "SELECT type FROM vault_envelopes WHERE vault_id=? AND envelope_id=? AND revoked_at IS NULL",
        )
        .get(v, supersedes) as { type: number } | undefined
      if (!old || old.type !== e.type) fail("VAULT_E_BAD_HEADER")
    }
    this.db
      .prepare(
        "INSERT INTO vault_envelopes (envelope_id,vault_id,type,bytes,created_at) VALUES (?,?,?,?,?)",
      )
      .run(e.id, v, e.type, Buffer.from(bytes), this.now())
    if (supersedes)
      this.db
        .prepare(
          "UPDATE vault_envelopes SET superseded_by=? WHERE vault_id=? AND envelope_id=?",
        )
        .run(e.id, v, supersedes)
  }
  private quota(v: string) {
    const limit = this.db
      .prepare("SELECT quota_limit_bytes FROM vault WHERE id=?")
      .get(v) as { quota_limit_bytes: number | null } | undefined
    if (!limit) fail("VAULT_E_INCOMPLETE")
    const row = this.db
      .prepare(
        "SELECT COALESCE(SUM(CASE WHEN state=2 THEN byte_length ELSE 0 END),0) used_bytes, COALESCE(SUM(CASE WHEN state=1 THEN byte_length ELSE 0 END),0) staged_bytes, COUNT(*) object_count FROM vault_objects WHERE vault_id=?",
      )
      .get(v) as {
      used_bytes: number
      staged_bytes: number
      object_count: number
    }
    return { ...row, limit_bytes: limit.quota_limit_bytes }
  }
  private enforceQuota(v: string, added: number): void {
    const q = this.quota(v)
    if (
      q.limit_bytes !== null &&
      q.used_bytes + q.staged_bytes + added > q.limit_bytes
    )
      fail("VAULT_E_QUOTA")
  }
  private root(v: string, revision?: number): RootRecord {
    assertId(v)
    const rev = revision ?? this.descriptor(v).head_revision
    const row = this.db
      .prepare(
        "SELECT header,ct,ct_sha256,head_hash,device_id,committed_at FROM vault_roots WHERE vault_id=? AND revision=?",
      )
      .get(v, rev) as RootRecord | undefined
    if (!row) fail("VAULT_E_INCOMPLETE")
    return {
      ...row,
      header: new Uint8Array(row.header),
      ct: row.ct === null ? null : new Uint8Array(row.ct),
    }
  }
  private insertRoot(v: string, bytes: Uint8Array, device: string): RootRecord {
    const p = proofOf(bytes),
      h = parseManifestHeader(bytes, "GVR1")
    if (h.vaultId !== v) fail("VAULT_E_BAD_HEADER")
    const head = rootHead(p)
    this.db
      .prepare(
        "INSERT INTO vault_roots (vault_id,revision,header,ct,ct_sha256,head_hash,device_id,committed_at) VALUES (?,?,?,?,?,?,?,?)",
      )
      .run(
        v,
        h.revision,
        Buffer.from(p.header),
        Buffer.from(bytes.subarray(96)),
        p.ct_sha256,
        head,
        device,
        this.now(),
      )
    this.db
      .prepare("UPDATE vault SET head_revision=?,head_hash=? WHERE id=?")
      .run(h.revision, head, v)
    return this.root(v, h.revision)
  }
  private publishedManifest(
    v: string,
    id: string,
    bytes: Uint8Array,
    kind: 3 | 4,
  ): void {
    assertHash(id)
    if (sha256(bytes) !== id) fail("VAULT_E_OBJECT_ID_MISMATCH")
    const h = parseManifestHeader(bytes, kind === 3 ? "GVD1" : "GVM1")
    if (h.vaultId !== v || bytes.length !== 96 + h.ctLength)
      fail("VAULT_E_BAD_HEADER")
    const old = this.objectRow(v, id)
    if (old) {
      if (old.state !== 2 || old.kind !== kind) fail("VAULT_E_BAD_HEADER")
      return
    }
    this.enforceQuota(v, bytes.length)
    const p = this.objectPath(v, id)
    mkdirSync(dirname(p), { recursive: true, mode: 0o700 })
    if (bytes.length > 16 * 1024 * 1024) fail("VAULT_E_TOO_LARGE")
    if (existsSync(p)) {
      if (sha256(readFileSync(p)) !== id) fail("VAULT_E_OBJECT_ID_MISMATCH")
    } else {
      writeFileSync(p + ".part", bytes, { mode: 0o600 })
      renameSync(p + ".part", p)
    }
    this.db
      .prepare(
        "INSERT INTO vault_objects (vault_id,object_id,kind,byte_length,state,created_at,published_at) VALUES (?,?,?,?,2,?,?)",
      )
      .run(v, id, kind, bytes.length, this.now(), this.now())
    this.db
      .prepare(
        "INSERT INTO vault_manifest_objects (vault_id,object_id,kind,first_revision) VALUES (?,?,?,?)",
      )
      .run(v, id, kind, h.revision)
  }
  private async publish(
    v: string,
    input: PublishVersion,
    device: string,
    recovering = false,
  ): Promise<void> {
    const s = this.session(v, input.session_id, device, true)
    if (s.version_id !== input.version_id) fail("VAULT_E_BAD_HEADER")
    if (s.state === 3) {
      const existing = this.db
        .prepare(
          "SELECT vrec_object_id FROM vault_versions WHERE vault_id=? AND version_id=?",
        )
        .get(v, input.version_id) as { vrec_object_id: string }
      if (existing.vrec_object_id !== input.vrec) fail("VAULT_E_BAD_HEADER")
      return
    }
    const decl = JSON.parse(s.declared_json) as UploadDeclaration & {
      publish?: PublishVersion
    }
    if (
      input.streams.length !== decl.streams.length ||
      new Set(input.streams.map((x) => x.kind)).size !== input.streams.length
    )
      fail("VAULT_E_BAD_HEADER")
    const ids = [input.vrec]
    for (const stream of input.streams) {
      const d = decl.streams.find((x) => x.kind === stream.kind)
      if (!d || d.segment_count !== stream.segments.length)
        fail("VAULT_E_STAGING_INCOMPLETE")
      let size = 0
      for (const id of stream.segments) {
        const obj = this.objectRow(v, id)
        if (!obj || obj.kind !== 1) fail("VAULT_E_STAGING_INCOMPLETE")
        size += obj.byte_length
        ids.push(id)
      }
      if (size !== d.ct_bytes) fail("VAULT_E_LENGTH_MISMATCH")
    }
    const objects = ids.map((id) => {
      const o = this.objectRow(v, id)
      if (
        !o ||
        (o.state !== 2 && o.session_id !== s.session_id) ||
        (!existsSync(this.stagePath(v, s.session_id, id)) &&
          !existsSync(this.objectPath(v, id)))
      )
        fail("VAULT_E_STAGING_INCOMPLETE")
      return o
    })
    if (objects[0].kind !== 2) fail("VAULT_E_BAD_HEADER")
    if (!recovering)
      this.db
        .prepare(
          "UPDATE vault_upload_sessions SET state=2,declared_json=? WHERE session_id=?",
        )
        .run(JSON.stringify({ ...decl, publish: input }), s.session_id)
    objects.forEach((o, index) => {
      const source = this.stagePath(v, s.session_id, o.object_id),
        dest = this.objectPath(v, o.object_id)
      mkdirSync(dirname(dest), { recursive: true, mode: 0o700 })
      if (existsSync(source)) renameSync(source, dest)
      if (!recovering) this.afterRename?.(index)
    })
    this.db.transaction(() => {
      for (const o of objects)
        this.db
          .prepare(
            "UPDATE vault_objects SET state=2,published_at=?,session_id=NULL WHERE vault_id=? AND object_id=?",
          )
          .run(this.now(), v, o.object_id)
      this.db
        .prepare(
          "INSERT INTO vault_versions (vault_id,version_id,vrec_object_id,ct_bytes,state,device_id,created_at) VALUES (?,?,?,?,1,?,?) ON CONFLICT(vault_id,version_id) DO UPDATE SET vrec_object_id=excluded.vrec_object_id,ct_bytes=excluded.ct_bytes",
        )
        .run(
          v,
          input.version_id,
          input.vrec,
          objects.reduce((sum, o) => sum + o.byte_length, 0),
          device,
          this.now(),
        )
      for (const stream of input.streams)
        stream.segments.forEach((id, idx) =>
          this.db
            .prepare(
              "INSERT OR IGNORE INTO vault_version_segments (vault_id,version_id,stream_kind,idx,object_id,ct_len) VALUES (?,?,?,?,?,?)",
            )
            .run(
              v,
              input.version_id,
              stream.kind,
              idx,
              id,
              this.objectRow(v, id)!.byte_length,
            ),
        )
      this.db
        .prepare("UPDATE vault_upload_sessions SET state=3 WHERE session_id=?")
        .run(s.session_id)
    })()
  }
  private recoverPublishing(): void {
    const sessions = this.db
      .prepare("SELECT * FROM vault_upload_sessions WHERE state=2")
      .all() as SessionRow[]
    for (const s of sessions) {
      const decl = JSON.parse(s.declared_json) as { publish?: PublishVersion }
      if (decl.publish) {
        /* publish performs its filesystem and transaction work synchronously before resolving. */ void this.publish(
          s.vault_id,
          decl.publish,
          s.device_id,
          true,
        ).catch(() => undefined)
      }
    }
  }
  listDescriptors(): VaultDescriptor[] {
    const rows = this.db
      .prepare("SELECT id FROM vault ORDER BY created_at,id")
      .all() as Array<{ id: string }>
    return rows.map((row) => this.descriptor(row.id))
  }
  transport(deviceId: string): VaultTransport {
    if (!deviceId || deviceId.length > 256) fail("VAULT_E_GRANT_MISMATCH")
    return {
      listVaults: async () => this.listDescriptors(),
      createVault: async (input) => {
        const v = input.vault_id
        assertId(v)
        assertHash(input.vrk_check)
        const h = parseManifestHeader(input.root, "GVR1")
        if (
          h.vaultId !== v ||
          h.revision !== 0 ||
          h.prevHash !== ZERO_HASH ||
          input.envelopes.length !== 2 ||
          new Set(input.envelopes.map((e) => this.validateEnvelope(v, e).type))
            .size !== 2
        )
          fail("VAULT_E_BAD_HEADER")
        this.db.transaction(() => {
          this.db
            .prepare(
              "INSERT INTO vault (id,suite,format,created_at,vrk_check,head_revision,head_hash) VALUES (?,1,1,?,?,0,?)",
            )
            .run(v, input.created_at, input.vrk_check, ZERO_HASH)
          for (const e of input.envelopes) this.saveEnvelope(v, e)
          this.publishedManifest(v, sha256(input.snapshot), input.snapshot, 4)
          this.insertRoot(v, input.root, deviceId)
        })()
        return this.descriptor(v)
      },
      descriptor: async (v) => this.descriptor(v),
      envelope: async (v, id) => {
        assertId(v)
        assertId(id)
        const r = this.db
          .prepare(
            "SELECT bytes FROM vault_envelopes WHERE vault_id=? AND envelope_id=? AND revoked_at IS NULL",
          )
          .get(v, id) as { bytes: Uint8Array } | undefined
        if (!r) fail("VAULT_E_INCOMPLETE")
        return new Uint8Array(r.bytes)
      },
      putEnvelope: async (v, b, old) => {
        this.descriptor(v)
        this.db.transaction(() => this.saveEnvelope(v, b, old))()
      },
      revokeEnvelope: async (v, id) => {
        assertId(id)
        const row = this.db
          .prepare(
            "SELECT superseded_by FROM vault_envelopes WHERE vault_id=? AND envelope_id=?",
          )
          .get(v, id) as { superseded_by: string | null } | undefined
        if (!row?.superseded_by) fail("VAULT_E_BAD_HEADER")
        this.db
          .prepare(
            "UPDATE vault_envelopes SET revoked_at=? WHERE vault_id=? AND envelope_id=?",
          )
          .run(this.now(), v, id)
      },
      markRecoveryVerified: async (v) => {
        const e = this.descriptor(v).envelopes.find(
          (e) =>
            e.type === 2 && e.revoked_at === null && e.superseded_by === null,
        )
        if (!e) fail("VAULT_E_INCOMPLETE")
        this.db
          .prepare(
            "INSERT INTO vault_audit (id,vault_id,kind,device_id,details_json,at) VALUES (?,?,'recovery-verified',?,?,?)",
          )
          .run(
            this.id(),
            v,
            deviceId,
            JSON.stringify({ envelope_id: e.envelope_id }),
            this.now(),
          )
      },
      beginUpload: async (v, input) => {
        this.descriptor(v)
        assertId(input.version_id)
        if (
          input.streams.length < 1 ||
          input.streams.length > 3 ||
          new Set(input.streams.map((s) => s.kind)).size !==
            input.streams.length
        )
          fail("VAULT_E_BAD_HEADER")
        for (const s of input.streams)
          if (
            ![0, 1, 2].includes(s.kind) ||
            !Number.isInteger(s.segment_count) ||
            s.segment_count < 1 ||
            s.segment_count > 65536 ||
            !Number.isSafeInteger(s.ct_bytes) ||
            s.ct_bytes < s.segment_count * 16 ||
            s.ct_bytes > 2 ** 36 + 16 * s.segment_count
          )
            fail("VAULT_E_BAD_HEADER")
        const id = this.id(),
          expires = this.now() + WEEK
        this.db
          .prepare(
            "INSERT INTO vault_upload_sessions (session_id,vault_id,version_id,device_id,declared_json,state,created_at,last_activity_at,expires_at) VALUES (?,?,?,?,?,1,?,?,?)",
          )
          .run(
            id,
            v,
            input.version_id,
            deviceId,
            JSON.stringify(input),
            this.now(),
            this.now(),
            expires,
          )
        mkdirSync(this.path(v, "staging", id), {
          recursive: true,
          mode: 0o700,
        })
        return { session_id: id, expires_at: expires, received: [] }
      },
      putObject: async (v, s, id, bytes, kind) => {
        this.session(v, s, deviceId)
        assertHash(id)
        if (sha256(bytes) !== id) fail("VAULT_E_OBJECT_ID_MISMATCH")
        if (
          bytes.length < 16 ||
          bytes.length > (kind === 1 ? 8388624 : 16 * 1024 * 1024)
        )
          fail("VAULT_E_TOO_LARGE")
        const existing = this.objectRow(v, id)
        if (existing) {
          if (existing.kind !== kind || existing.byte_length !== bytes.length)
            fail("VAULT_E_BAD_HEADER")
          if (existing.state === 2 || existing.session_id === s) return
          const old = this.db
            .prepare("SELECT * FROM vault_upload_sessions WHERE session_id=?")
            .get(existing.session_id) as SessionRow | undefined
          const current = this.session(v, s, deviceId)
          if (
            !old ||
            old.device_id !== deviceId ||
            old.version_id !== current.version_id ||
            old.expires_at >= this.now()
          )
            fail("VAULT_E_BAD_HEADER")
          const p = this.stagePath(v, s, id)
          writeFileSync(p + ".part", bytes, { mode: 0o600 })
          renameSync(p + ".part", p)
          rmSync(this.stagePath(v, old.session_id, id), { force: true })
          this.db
            .prepare(
              "UPDATE vault_objects SET session_id=? WHERE vault_id=? AND object_id=?",
            )
            .run(s, v, id)
          return
        }
        this.enforceQuota(v, bytes.length)
        const p = this.stagePath(v, s, id)
        writeFileSync(p + ".part", bytes, { mode: 0o600 })
        renameSync(p + ".part", p)
        this.db
          .prepare(
            "INSERT INTO vault_objects (vault_id,object_id,kind,byte_length,state,session_id,created_at) VALUES (?,?,?,?,1,?,?)",
          )
          .run(v, id, kind, bytes.length, s, this.now())
        this.db
          .prepare(
            "UPDATE vault_upload_sessions SET last_activity_at=?,expires_at=? WHERE session_id=?",
          )
          .run(this.now(), this.now() + WEEK, s)
      },
      uploadStatus: async (v, s) => {
        const row = this.session(v, s, deviceId, true)
        const objects =
          row.state === 3
            ? (this.db
                .prepare(
                  "SELECT object_id FROM vault_version_segments WHERE vault_id=? AND version_id=? UNION SELECT vrec_object_id object_id FROM vault_versions WHERE vault_id=? AND version_id=?",
                )
                .all(v, row.version_id, v, row.version_id) as {
                object_id: string
              }[])
            : (this.db
                .prepare(
                  "SELECT object_id FROM vault_objects WHERE vault_id=? AND session_id=?",
                )
                .all(v, s) as { object_id: string }[])
        return {
          session_id: s,
          expires_at: row.expires_at,
          received: objects.map((o) => o.object_id),
        }
      },
      uploadObject: async (v, s, id) => {
        this.session(v, s, deviceId, true)
        const o = this.objectRow(v, id)
        if (!o || (o.state !== 2 && o.session_id !== s))
          fail("VAULT_E_INCOMPLETE")
        const b = new Uint8Array(
          readFileSync(
            o.state === 2 ? this.objectPath(v, id) : this.stagePath(v, s, id),
          ),
        )
        if (sha256(b) !== id) fail("VAULT_E_OBJECT_ID_MISMATCH")
        return b
      },
      abortUpload: async (v, s) => {
        this.session(v, s, deviceId)
        this.db
          .prepare(
            "UPDATE vault_upload_sessions SET state=5 WHERE session_id=?",
          )
          .run(s)
        this.db
          .prepare(
            "DELETE FROM vault_objects WHERE vault_id=? AND session_id=? AND state=1",
          )
          .run(v, s)
        rmSync(this.path(v, "staging", s), { recursive: true, force: true })
      },
      publishVersion: async (v, input) => this.publish(v, input, deviceId),
      putManifest: async (v, id, bytes, kind) => {
        this.descriptor(v)
        this.publishedManifest(v, id, bytes, kind)
      },
      object: async (v, id) => {
        const o = this.objectRow(v, id)
        if (!o || o.state !== 2) fail("VAULT_E_INCOMPLETE")
        const bytes = new Uint8Array(readFileSync(this.objectPath(v, id)))
        if (sha256(bytes) !== id) fail("VAULT_E_OBJECT_ID_MISMATCH")
        return bytes
      },
      version: async (v, id) => {
        assertId(id)
        const row = this.db
          .prepare(
            "SELECT vrec_object_id,state FROM vault_versions WHERE vault_id=? AND version_id=?",
          )
          .get(v, id) as
          { vrec_object_id: string; state: 1 | 2 | 3 } | undefined
        if (!row) fail("VAULT_E_INCOMPLETE")
        const segments = this.db
          .prepare(
            "SELECT stream_kind,object_id FROM vault_version_segments WHERE vault_id=? AND version_id=? ORDER BY stream_kind,idx",
          )
          .all(v, id) as { stream_kind: 0 | 1 | 2; object_id: string }[]
        const streams: Array<{ kind: 0 | 1 | 2; segments: string[] }> = []
        for (const s of segments) {
          let stream = streams.find((x) => x.kind === s.stream_kind)
          if (!stream) {
            stream = { kind: s.stream_kind, segments: [] }
            streams.push(stream)
          }
          stream.segments.push(s.object_id)
        }
        return {
          version_id: id,
          vrec: row.vrec_object_id,
          state: row.state,
          streams,
        }
      },
      root: async (v) => this.root(v),
      roots: async (v, from, to) => {
        assertId(v)
        if (
          !Number.isSafeInteger(from) ||
          !Number.isSafeInteger(to) ||
          from < 0 ||
          to < from ||
          to - from > 1000000
        )
          fail("VAULT_E_BAD_HEADER")
        return (
          this.db
            .prepare(
              "SELECT header,ct_sha256 FROM vault_roots WHERE vault_id=? AND revision>=? AND revision<=? ORDER BY revision",
            )
            .all(v, from, to) as RootRecord[]
        ).map((r) => ({
          header: new Uint8Array(r.header),
          ct_sha256: r.ct_sha256,
        }))
      },
      commitRoot: async (v, input) =>
        this.db.transaction(() => {
          const current = this.descriptor(v),
            h = parseManifestHeader(input.root, "GVR1")
          if (current.head_revision !== input.expected_revision)
            return { accepted: false as const, root: this.root(v) }
          if (
            h.vaultId !== v ||
            h.revision !== current.head_revision + 1 ||
            h.prevHash !== current.head_hash
          )
            fail("VAULT_E_CHAIN_BROKEN")
          this.validateRefs(v, input.refs)
          const root = this.insertRoot(v, input.root, deviceId)
          for (const id of input.refs.add_versions)
            this.db
              .prepare(
                "UPDATE vault_versions SET state=2,referenced_at_revision=? WHERE vault_id=? AND version_id=?",
              )
              .run(h.revision, v, id)
          for (const id of input.refs.retire_versions)
            this.db
              .prepare(
                "UPDATE vault_versions SET state=3,retired_at_revision=? WHERE vault_id=? AND version_id=?",
              )
              .run(h.revision, v, id)
          if (input.refs.manifest_objects.length) {
            const live = new Set(input.refs.manifest_objects)
            const rows = this.db
              .prepare(
                "SELECT object_id FROM vault_manifest_objects WHERE vault_id=? AND superseded_at_revision IS NULL",
              )
              .all(v) as { object_id: string }[]
            for (const row of rows)
              if (!live.has(row.object_id))
                this.db
                  .prepare(
                    "UPDATE vault_manifest_objects SET superseded_at_revision=? WHERE vault_id=? AND object_id=?",
                  )
                  .run(h.revision, v, row.object_id)
          }
          return { accepted: true as const, root }
        })(),
      quota: async (v) => this.quota(v),
      backup: async (v) => this.backup(v),
      backupManifest: async (v) => this.backupManifest(v),
    }
  }
  private validateRefs(v: string, refs: CommitRefs): void {
    for (const id of [...refs.add_versions, ...refs.retire_versions]) {
      assertId(id)
      if (
        !this.db
          .prepare(
            "SELECT 1 FROM vault_versions WHERE vault_id=? AND version_id=?",
          )
          .get(v, id)
      )
        fail("VAULT_E_STAGING_INCOMPLETE")
    }
    for (const id of refs.manifest_objects) {
      const o = this.objectRow(v, id)
      if (!o || o.state !== 2 || ![3, 4].includes(o.kind))
        fail("VAULT_E_STAGING_INCOMPLETE")
    }
  }
  private backupManifest(v: string): VaultBackupManifest {
    return this.db.transaction(() => {
      const descriptor = this.descriptor(v),
        lease = this.id(),
        expires = this.now() + 3600000
      this.db
        .prepare(
          "INSERT INTO vault_leases (id,vault_id,kind,holder,expires_at) VALUES (?,?,'backup',?,?)",
        )
        .run(lease, v, lease, expires)
      const roots = Array.from(
        { length: descriptor.head_revision + 1 },
        (_, r) => this.root(v, r),
      )
      const rows = this.db
        .prepare(
          "SELECT object_id,kind,byte_length FROM vault_objects WHERE vault_id=? AND state=2",
        )
        .all(v) as Array<{
        object_id: string
        kind: ObjectKind
        byte_length: number
      }>
      const envelopes = (
        this.db
          .prepare(
            "SELECT bytes FROM vault_envelopes WHERE vault_id=? AND revoked_at IS NULL AND type IN (1,2)",
          )
          .all(v) as Array<{ bytes: Uint8Array }>
      ).map((e) => new Uint8Array(e.bytes))
      const manifest = {
        vault_id: v,
        root_revision: descriptor.head_revision,
        head_hash: descriptor.head_hash,
        objects: rows.map((o) => ({
          id: o.object_id,
          kind: o.kind,
          bytes: o.byte_length,
        })),
        created_at: this.now(),
      }
      this.db
        .prepare(
          "INSERT INTO vault_backup_sets (id,vault_id,root_revision,path,created_at) VALUES (?,?,?,?,?)",
        )
        .run(
          this.id(),
          v,
          descriptor.head_revision,
          "owner-streaming-export",
          this.now(),
        )
      return {
        descriptor,
        envelopes,
        roots,
        manifest,
        lease_expires_at: expires,
      }
    })()
  }
  private backup(v: string): VaultBackup {
    const descriptor = this.descriptor(v),
      lease = this.id()
    this.db
      .prepare(
        "INSERT INTO vault_leases (id,vault_id,kind,holder,expires_at) VALUES (?,?,'backup',?,?)",
      )
      .run(lease, v, lease, this.now() + 3600000)
    try {
      const roots = Array.from(
        { length: descriptor.head_revision + 1 },
        (_, r) => this.root(v, r),
      )
      const rows = this.db
        .prepare("SELECT * FROM vault_objects WHERE vault_id=? AND state=2")
        .all(v) as ObjectRow[]
      const objects = rows.map((o) => ({
        id: o.object_id,
        kind: o.kind,
        bytes: new Uint8Array(readFileSync(this.objectPath(v, o.object_id))),
      }))
      for (const o of objects)
        if (sha256(o.bytes) !== o.id) fail("VAULT_E_OBJECT_ID_MISMATCH")
      const envelopes = (
        this.db
          .prepare(
            "SELECT bytes FROM vault_envelopes WHERE vault_id=? AND revoked_at IS NULL AND type IN (1,2)",
          )
          .all(v) as { bytes: Uint8Array }[]
      ).map((e) => new Uint8Array(e.bytes))
      const manifest = {
        vault_id: v,
        root_revision: descriptor.head_revision,
        head_hash: descriptor.head_hash,
        objects: objects.map((o) => ({
          id: o.id,
          kind: o.kind,
          bytes: o.bytes.length,
        })),
        created_at: this.now(),
      }
      this.db
        .prepare(
          "INSERT INTO vault_backup_sets (id,vault_id,root_revision,path,created_at) VALUES (?,?,?,?,?)",
        )
        .run(
          this.id(),
          v,
          descriptor.head_revision,
          "owner-export-pending",
          this.now(),
        )
      return { descriptor, envelopes, roots, objects, manifest }
    } finally {
      this.db.prepare("DELETE FROM vault_leases WHERE id=?").run(lease)
    }
  }
  /** Server-local consistent ciphertext backup; copies immutable objects without buffering the vault. */
  backupToDirectory(vaultId: string): {
    id: string
    path: string
    rootRevision: number
    headHash: string
    objectCount: number
  } {
    const v = vaultId
    this.descriptor(v)
    const lease = this.id()
    this.db
      .prepare(
        "INSERT INTO vault_leases (id,vault_id,kind,holder,expires_at) VALUES (?,?,'backup',?,?)",
      )
      .run(lease, v, lease, this.now() + 3600000)
    try {
      return this.db.transaction(() => {
        const descriptor = this.descriptor(v),
          id = this.id(),
          stamp = new Date(this.now())
            .toISOString()
            .replace(/[-:]/g, "")
            .replace("T", "-")
            .slice(0, 15),
          path = join(
            this.dataRoot,
            "backups",
            "vault",
            v,
            stamp + "-r" + descriptor.head_revision + "-" + id.slice(0, 8),
          )
        mkdirSync(join(path, "roots"), { recursive: true, mode: 0o700 })
        mkdirSync(join(path, "envelopes"), { recursive: true, mode: 0o700 })
        writeFileSync(
          join(path, "descriptor.json"),
          JSON.stringify(descriptor),
          { mode: 0o600, flag: "wx" },
        )
        const envelopes = this.db
          .prepare(
            "SELECT envelope_id,bytes FROM vault_envelopes WHERE vault_id=? AND type IN(1,2) AND revoked_at IS NULL",
          )
          .all(v) as Array<{ envelope_id: string; bytes: Uint8Array }>
        for (const e of envelopes)
          writeFileSync(
            join(path, "envelopes", e.envelope_id + ".bin"),
            e.bytes,
            { mode: 0o600, flag: "wx" },
          )
        for (let r = 0; r <= descriptor.head_revision; r++) {
          const root = this.root(v, r)
          writeFileSync(
            join(path, "roots", r + ".json"),
            JSON.stringify({ ...root, header: hex(root.header), ct: null }),
            { mode: 0o600, flag: "wx" },
          )
          if (root.ct !== null) {
            if (sha256(root.ct) !== root.ct_sha256)
              fail("VAULT_E_OBJECT_ID_MISMATCH")
            writeFileSync(
              join(path, "roots", r + ".bin"),
              Buffer.concat([Buffer.from(root.header), Buffer.from(root.ct)]),
              { mode: 0o600, flag: "wx" },
            )
          }
        }
        const objects = this.db
          .prepare(
            "SELECT object_id,kind,byte_length FROM vault_objects WHERE vault_id=? AND state=2",
          )
          .all(v) as Array<{
          object_id: string
          kind: ObjectKind
          byte_length: number
        }>
        for (const o of objects) {
          const directory = join(
            path,
            "objects",
            o.object_id.slice(0, 2),
            o.object_id.slice(2, 4),
          )
          mkdirSync(directory, { recursive: true, mode: 0o700 })
          copyFileSync(
            this.objectPath(v, o.object_id),
            join(directory, o.object_id),
          )
        }
        const manifest = {
          vault_id: v,
          root_revision: descriptor.head_revision,
          head_hash: descriptor.head_hash,
          objects: objects.map((o) => ({
            id: o.object_id,
            kind: o.kind,
            bytes: o.byte_length,
          })),
          created_at: this.now(),
        }
        writeFileSync(
          join(path, "backup-manifest.json"),
          JSON.stringify(manifest),
          { mode: 0o600, flag: "wx" },
        )
        this.db
          .prepare(
            "INSERT INTO vault_backup_sets (id,vault_id,root_revision,path,created_at) VALUES (?,?,?,?,?)",
          )
          .run(id, v, descriptor.head_revision, path, this.now())
        return {
          id,
          path,
          rootRevision: descriptor.head_revision,
          headHash: descriptor.head_hash,
          objectCount: objects.length,
        }
      })()
    } finally {
      this.db.prepare("DELETE FROM vault_leases WHERE id=?").run(lease)
    }
  }
  retireBackup(vaultId: string, backupId: string): void {
    assertId(vaultId)
    assertId(backupId)
    this.db
      .prepare(
        "UPDATE vault_backup_sets SET expires_at=? WHERE vault_id=? AND id=?",
      )
      .run(this.now(), vaultId, backupId)
  }
  collectGarbage(v: string): number {
    this.descriptor(v)
    if (
      this.db
        .prepare("SELECT 1 FROM vault_leases WHERE vault_id=? AND expires_at>?")
        .get(v, this.now())
    )
      return 0
    let removed = 0
    const expired = this.db
      .prepare(
        "SELECT session_id FROM vault_upload_sessions WHERE vault_id=? AND state IN (1,4,5) AND expires_at<?",
      )
      .all(v, this.now()) as { session_id: string }[]
    for (const s of expired) {
      this.db
        .prepare(
          "DELETE FROM vault_objects WHERE vault_id=? AND session_id=? AND state=1",
        )
        .run(v, s.session_id)
      this.db
        .prepare("UPDATE vault_upload_sessions SET state=4 WHERE session_id=?")
        .run(s.session_id)
      rmSync(this.path(v, "staging", s.session_id), {
        recursive: true,
        force: true,
      })
    }
    const backup = this.db
      .prepare(
        "SELECT MIN(root_revision) oldest FROM vault_backup_sets WHERE vault_id=? AND (expires_at IS NULL OR expires_at>?)",
      )
      .get(v, this.now()) as { oldest: number | null }
    const versions = this.db
      .prepare(
        "SELECT version_id,retired_at_revision FROM vault_versions WHERE vault_id=? AND state=3 AND created_at<?",
      )
      .all(v, this.now() - MONTH) as {
      version_id: string
      retired_at_revision: number
    }[]
    for (const ver of versions) {
      const root = this.root(v, ver.retired_at_revision)
      if (
        root.committed_at > this.now() - MONTH ||
        (backup.oldest !== null && ver.retired_at_revision >= backup.oldest) ||
        this.db
          .prepare(
            "SELECT 1 FROM vault_disclosure_files f JOIN vault_disclosure_grants g ON g.grant_id=f.grant_id WHERE g.vault_id=? AND f.version_id=? AND g.revoked_at IS NULL AND g.expires_at>?",
          )
          .get(v, ver.version_id, this.now())
      )
        continue
      /* Conservative: retain ciphertext shared by any retained version or backup. */ const ids =
        this.db
          .prepare(
            "SELECT object_id FROM vault_version_segments WHERE vault_id=? AND version_id=? UNION SELECT vrec_object_id object_id FROM vault_versions WHERE vault_id=? AND version_id=?",
          )
          .all(v, ver.version_id, v, ver.version_id) as { object_id: string }[]
      this.db
        .prepare(
          "DELETE FROM vault_version_segments WHERE vault_id=? AND version_id=?",
        )
        .run(v, ver.version_id)
      this.db
        .prepare("DELETE FROM vault_versions WHERE vault_id=? AND version_id=?")
        .run(v, ver.version_id)
      for (const o of ids) {
        if (
          this.db
            .prepare(
              "SELECT 1 FROM vault_version_segments WHERE vault_id=? AND object_id=?",
            )
            .get(v, o.object_id)
        )
          continue
        rmSync(this.objectPath(v, o.object_id), { force: true })
        this.db
          .prepare("DELETE FROM vault_objects WHERE vault_id=? AND object_id=?")
          .run(v, o.object_id)
        removed++
      }
    }
    const manifests = this.db
      .prepare(
        "SELECT m.object_id,m.superseded_at_revision,o.published_at FROM vault_manifest_objects m JOIN vault_objects o ON o.vault_id=m.vault_id AND o.object_id=m.object_id WHERE m.vault_id=? AND m.superseded_at_revision IS NOT NULL AND o.published_at<?",
      )
      .all(v, this.now() - MONTH) as Array<{
      object_id: string
      superseded_at_revision: number
      published_at: number
    }>
    for (const m of manifests) {
      if (backup.oldest !== null && backup.oldest < m.superseded_at_revision)
        continue
      const superseding = this.root(v, m.superseded_at_revision)
      if (superseding.committed_at > this.now() - MONTH) continue
      rmSync(this.objectPath(v, m.object_id), { force: true })
      this.db
        .prepare(
          "DELETE FROM vault_manifest_objects WHERE vault_id=? AND object_id=?",
        )
        .run(v, m.object_id)
      this.db
        .prepare("DELETE FROM vault_objects WHERE vault_id=? AND object_id=?")
        .run(v, m.object_id)
      removed++
    }
    return removed
  }
}
