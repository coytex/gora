import { mkdir, readFile, writeFile, readdir } from "node:fs/promises"
import { join } from "node:path"
import { z } from "zod"
import {
  assertId,
  checkHeader,
  concat,
  hex,
  parseManifestHeader,
  proofOf,
  rootHead,
  sha256,
  unhex,
} from "../../../shared/vault/format"
import { fail } from "../../../shared/vault/errors"
import type {
  VaultBackup,
  VaultDescriptor,
  RootRecord,
} from "../../../shared/vault/types"
const id = z.string().regex(/^[0-9a-f]{32}$/),
  hash = z.string().regex(/^[0-9a-f]{64}$/),
  n = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
const manifestSchema = z
  .object({
    vault_id: id,
    root_revision: n.max(1000000),
    head_hash: hash,
    created_at: n,
    objects: z
      .array(
        z
          .object({
            id: hash,
            kind: z.union([
              z.literal(1),
              z.literal(2),
              z.literal(3),
              z.literal(4),
            ]),
            bytes: n.max(16 * 1024 * 1024),
          })
          .strict(),
      )
      .max(1000000),
  })
  .strict()
/** Owner-selected ciphertext backup directory. No recovery/password/key is ever written here. */
export async function writeVaultBackup(
  backup: VaultBackup,
  destination: string,
): Promise<void> {
  const objects = new Map(backup.objects.map((o) => [o.id, o]))
  await writeVaultBackupStream(backup, destination, async (meta) => {
    const object = objects.get(meta.id)
    if (!object || object.kind !== meta.kind) fail("VAULT_E_OBJECT_ID_MISMATCH")
    return object.bytes
  })
}
/** Writes a final manifest only after every immutable ciphertext object verifies.
 * An interrupted directory has no final manifest and is never a usable backup. */
export async function writeVaultBackupStream(
  backup: Omit<VaultBackup, "objects">,
  destination: string,
  readObject: (
    meta: VaultBackup["manifest"]["objects"][number],
  ) => Promise<Uint8Array>,
  beforePublish?: () => void,
): Promise<void> {
  const manifest = manifestSchema.parse(backup.manifest)
  assertId(manifest.vault_id)
  await mkdir(destination, { recursive: true, mode: 0o700 })
  if ((await readdir(destination)).length !== 0) fail("VAULT_E_CAS_CONFLICT")
  await mkdir(join(destination, "envelopes"), { recursive: true, mode: 0o700 })
  await mkdir(join(destination, "roots"), { recursive: true, mode: 0o700 })
  const write = (path: string, data: Uint8Array | string) =>
    writeFile(path, data, { mode: 0o600, flag: "wx" })
  await write(
    join(destination, "descriptor.json"),
    JSON.stringify(backup.descriptor),
  )
  for (const e of backup.envelopes) {
    checkHeader(e, "GVE1", 160, [7])
    if (
      e.length !== 160 ||
      ![1, 2].includes(e[5]) ||
      hex(e.subarray(8, 24)) !== manifest.vault_id
    )
      fail("VAULT_E_BAD_HEADER")
    await write(
      join(destination, "envelopes", hex(e.subarray(24, 40)) + ".bin"),
      e,
    )
  }
  for (let r = 0; r < backup.roots.length; r++) {
    const root = backup.roots[r],
      h = parseManifestHeader(root.header, "GVR1")
    if (
      h.revision !== r ||
      h.vaultId !== manifest.vault_id ||
      rootHead(root) !== root.head_hash
    )
      fail("VAULT_E_CHAIN_BROKEN")
    await write(
      join(destination, "roots", r + ".json"),
      JSON.stringify({ ...root, header: hex(root.header), ct: null }),
    )
    if (root.ct !== null) {
      if (sha256(root.ct) !== root.ct_sha256) fail("VAULT_E_OBJECT_ID_MISMATCH")
      await write(
        join(destination, "roots", r + ".bin"),
        concat(root.header, root.ct),
      )
    }
  }
  for (const m of manifest.objects) {
    const bytes = await readObject(m)
    if (bytes.length !== m.bytes || sha256(bytes) !== m.id)
      fail("VAULT_E_OBJECT_ID_MISMATCH")
    const path = join(
      destination,
      "objects",
      m.id.slice(0, 2),
      m.id.slice(2, 4),
    )
    await mkdir(path, { recursive: true, mode: 0o700 })
    await write(join(path, m.id), bytes)
  }
  beforePublish?.()
  await write(
    join(destination, "backup-manifest.json"),
    JSON.stringify(manifest),
  )
}
export async function readVaultBackup(source: string): Promise<VaultBackup> {
  let manifest: VaultBackup["manifest"], descriptor: VaultDescriptor
  try {
    manifest = manifestSchema.parse(
      JSON.parse(await readFile(join(source, "backup-manifest.json"), "utf8")),
    )
    descriptor = JSON.parse(
      await readFile(join(source, "descriptor.json"), "utf8"),
    ) as VaultDescriptor
  } catch {
    fail("VAULT_E_BAD_HEADER")
  }
  if (
    descriptor.vault_id !== manifest.vault_id ||
    descriptor.suite !== 1 ||
    descriptor.format !== 1 ||
    !Array.isArray(descriptor.envelopes)
  )
    fail("VAULT_E_BAD_HEADER")
  const envelopes: Uint8Array[] = []
  for (const e of descriptor.envelopes) {
    assertId(e.envelope_id)
    if (e.revoked_at !== null || ![1, 2].includes(e.type)) continue
    envelopes.push(
      await readFile(join(source, "envelopes", e.envelope_id + ".bin")),
    )
  }
  const roots: RootRecord[] = []
  for (let r = 0; r <= manifest.root_revision; r++) {
    const meta = JSON.parse(
      await readFile(join(source, "roots", r + ".json"), "utf8"),
    ) as Omit<RootRecord, "header"> & { header: string }
    const header = unhex(meta.header, 96)
    let ct: Uint8Array | null = null
    try {
      const bytes = await readFile(join(source, "roots", r + ".bin"))
      const proof = proofOf(bytes)
      if (
        hex(proof.header) !== meta.header ||
        proof.ct_sha256 !== meta.ct_sha256
      )
        fail("VAULT_E_OBJECT_ID_MISMATCH")
      ct = new Uint8Array(bytes.subarray(96))
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e
    }
    roots.push({ ...meta, header, ct })
  }
  const objects: VaultBackup["objects"] = []
  for (const m of manifest.objects) {
    const bytes = new Uint8Array(
      await readFile(
        join(source, "objects", m.id.slice(0, 2), m.id.slice(2, 4), m.id),
      ),
    )
    if (bytes.length !== m.bytes || sha256(bytes) !== m.id)
      fail("VAULT_E_OBJECT_ID_MISMATCH")
    objects.push({ id: m.id, kind: m.kind, bytes })
  }
  return { descriptor, envelopes, roots, objects, manifest }
}

/** Bounded-memory clean recovery transport. It reads only requested ciphertext objects from disk. */
export async function openVaultBackup(source: string): Promise<{
  transport: import("../../../shared/vault/types").VaultTransport
  manifest: VaultBackup["manifest"]
  descriptor: VaultDescriptor
}> {
  let manifest: VaultBackup["manifest"], descriptor: VaultDescriptor
  try {
    manifest = manifestSchema.parse(
      JSON.parse(await readFile(join(source, "backup-manifest.json"), "utf8")),
    )
    descriptor = JSON.parse(
      await readFile(join(source, "descriptor.json"), "utf8"),
    ) as VaultDescriptor
  } catch {
    fail("VAULT_E_BAD_HEADER")
  }
  if (descriptor.vault_id !== manifest.vault_id) fail("VAULT_E_BAD_HEADER")
  const { parseDescriptor } = await import("./catalog")
  descriptor = parseDescriptor(descriptor, manifest.vault_id)
  const objects = new Map(manifest.objects.map((o) => [o.id, o]))
  if (objects.size !== manifest.objects.length) fail("VAULT_E_BAD_HEADER")
  const vault = (v: string) => {
    if (v !== manifest.vault_id) fail("VAULT_E_BAD_HEADER")
  }
  const root = async (r: number): Promise<RootRecord> => {
    if (!Number.isSafeInteger(r) || r < 0 || r > manifest.root_revision)
      fail("VAULT_E_BAD_HEADER")
    const meta = JSON.parse(
      await readFile(join(source, "roots", r + ".json"), "utf8"),
    ) as Omit<RootRecord, "header"> & { header: string }
    const header = unhex(meta.header, 96)
    let ct: Uint8Array | null = null
    try {
      const bytes = await readFile(join(source, "roots", r + ".bin")),
        proof = proofOf(bytes)
      if (
        hex(proof.header) !== meta.header ||
        proof.ct_sha256 !== meta.ct_sha256
      )
        fail("VAULT_E_OBJECT_ID_MISMATCH")
      ct = new Uint8Array(bytes.subarray(96))
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e
    }
    return { ...meta, header, ct }
  }
  const unavailable = async (): Promise<never> => fail("VAULT_E_UNAVAILABLE")
  const transport: import("../../../shared/vault/types").VaultTransport = {
    listVaults: async () => [structuredClone(descriptor)],
    createVault: unavailable,
    descriptor: async (v) => {
      vault(v)
      return structuredClone(descriptor)
    },
    envelope: async (v, id) => {
      vault(v)
      assertId(id)
      const e = descriptor.envelopes.find(
        (e) =>
          e.envelope_id === id &&
          e.revoked_at === null &&
          [1, 2].includes(e.type),
      )
      if (!e) fail("VAULT_E_INCOMPLETE")
      return new Uint8Array(
        await readFile(join(source, "envelopes", id + ".bin")),
      )
    },
    putEnvelope: unavailable,
    revokeEnvelope: unavailable,
    markRecoveryVerified: async (v) => {
      vault(v)
      descriptor.recovery_verified_at = Date.now()
    },
    beginUpload: unavailable,
    putObject: unavailable,
    uploadStatus: unavailable,
    uploadObject: unavailable,
    abortUpload: unavailable,
    publishVersion: unavailable,
    putManifest: unavailable,
    object: async (v, id) => {
      vault(v)
      const meta = objects.get(id)
      if (!meta) fail("VAULT_E_INCOMPLETE")
      const bytes = new Uint8Array(
        await readFile(
          join(source, "objects", id.slice(0, 2), id.slice(2, 4), id),
        ),
      )
      if (bytes.length !== meta.bytes || sha256(bytes) !== id)
        fail("VAULT_E_OBJECT_ID_MISMATCH")
      return bytes
    },
    version: unavailable,
    root: async (v) => {
      vault(v)
      return root(manifest.root_revision)
    },
    roots: async (v, from, to) => {
      vault(v)
      if (
        !Number.isInteger(from) ||
        !Number.isInteger(to) ||
        from < 0 ||
        to > manifest.root_revision ||
        to < from
      )
        fail("VAULT_E_BAD_HEADER")
      const proofs = []
      for (let r = from; r <= to; r++) {
        const full = await root(r)
        proofs.push({ header: full.header, ct_sha256: full.ct_sha256 })
      }
      return proofs
    },
    commitRoot: unavailable,
    quota: async (v) => {
      vault(v)
      return {
        used_bytes: manifest.objects.reduce((s, o) => s + o.bytes, 0),
        staged_bytes: 0,
        object_count: manifest.objects.length,
        limit_bytes: null,
      }
    },
  }
  return { transport, manifest, descriptor }
}
