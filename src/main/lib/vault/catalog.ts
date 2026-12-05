import { z } from "zod"
import { fail } from "../../../shared/vault/errors"
import type {
  Catalog,
  CatalogNode,
  CatalogOp,
  RootBody,
  DeltaBody,
  VersionRecord,
  VaultDescriptor,
} from "../../../shared/vault/types"
const id = z.string().regex(/^[0-9a-f]{32}$/),
  hash = z.string().regex(/^[0-9a-f]{64}$/),
  time = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
const version = z
  .object({
    id,
    size: time,
    created_at: time,
    device_id: id,
    vrec: hash,
    ct_bytes: time,
    conflict_of: id.nullable(),
    source_changed: z.boolean(),
  })
  .strict()
const node = z
  .object({
    id,
    kind: z.enum(["folder", "file"]),
    parent: id.nullable(),
    name: z.string().min(1).max(1024),
    created_at: time,
    modified_at: time,
    trashed_at: time.nullable(),
    trash_origin: z
      .object({ parent: id.nullable(), name: z.string() })
      .strict()
      .nullable(),
    mime: z.string().max(1024).optional(),
    size: time.optional(),
    current_version: id.optional(),
    versions: z.array(version).optional(),
  })
  .strict()
const op = z.discriminatedUnion("op", [
  z.object({ op: z.literal("upsert_node"), node }),
  z.object({
    op: z.literal("move"),
    node: id,
    parent: id.nullable(),
    name: z.string().min(1).max(1024),
  }),
  z.object({ op: z.literal("add_version"), file: id, version }),
  z.object({ op: z.literal("set_current"), file: id, version: id }),
  z.object({ op: z.literal("set_vrec"), file: id, version: id, vrec: hash }),
  z.object({ op: z.literal("trash"), node: id, at: time }),
  z.object({ op: z.literal("restore"), node: id }),
  z.object({ op: z.literal("purge_node"), node: id }),
  z.object({ op: z.literal("purge_version"), file: id, version: id }),
  z.object({ op: z.literal("set_index"), generation: id, vrec: hash }),
])
const catalogSchema = z
  .object({
    v: z.literal(1),
    revision: time,
    nodes: z.array(node),
    counters: z.record(time),
  })
  .strict()
const rootSchema = z
  .object({
    v: z.literal(1),
    snapshot: z.object({ id: hash, revision: time }).strict(),
    deltas: z.array(hash).max(65),
    index: z.object({ generation: id, vrec: hash }).strict().nullable(),
    device_id: id,
    created_at: time,
    note: z.string().max(4096),
  })
  .strict()
const deltaSchema = z
  .object({
    v: z.literal(1),
    revision: time,
    base_revision: time,
    ops: z.array(op),
  })
  .strict()
const vrecSchema = z
  .object({
    v: z.literal(1),
    created_at: time,
    device_id: id,
    source: z
      .object({
        mime: z.string().max(1024),
        name: z.string().max(1024),
        mtime: time.nullable(),
      })
      .strict(),
    streams: z
      .array(
        z
          .object({
            kind: z.union([z.literal(0), z.literal(1), z.literal(2)]),
            wdk: z.string().regex(/^[0-9a-f]{288}$/),
            segment_size: z.number().int().min(4096).max(8388608),
            length: time.max(2 ** 36),
            plain_hash: hash,
            segments: z
              .array(z.object({ id: hash, ct_len: time }).strict())
              .min(1)
              .max(65536),
          })
          .strict(),
      )
      .min(1)
      .max(3),
    source_changed_during_upload: z.boolean(),
  })
  .strict()
export function parseJson<T>(bytes: Uint8Array, schema: z.ZodTypeAny): T {
  try {
    return schema.parse(
      JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)),
    ) as T
  } catch {
    fail("VAULT_E_CATALOG_INVALID")
  }
}
export function encodeJson(value: unknown): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(value))
}
export const parseRoot = (b: Uint8Array) => parseJson<RootBody>(b, rootSchema)
export const parseDelta = (b: Uint8Array) =>
  parseJson<DeltaBody>(b, deltaSchema)
export function parseCatalog(b: Uint8Array): Catalog {
  const c = parseJson<Catalog>(b, catalogSchema)
  validateCatalog(c)
  return c
}
export function parseVrec(b: Uint8Array): VersionRecord {
  const v = parseJson<VersionRecord>(b, vrecSchema)
  if (new Set(v.streams.map((s) => s.kind)).size !== v.streams.length)
    fail("VAULT_E_CATALOG_INVALID")
  for (const s of v.streams) {
    if (
      (s.segment_size & (s.segment_size - 1)) !== 0 ||
      s.segments.length !== Math.max(1, Math.ceil(s.length / s.segment_size))
    )
      fail("VAULT_E_CATALOG_INVALID")
    s.segments.forEach((seg, i) => {
      if (
        seg.ct_len !==
        Math.min(s.segment_size, Math.max(0, s.length - i * s.segment_size)) +
          16
      )
        fail("VAULT_E_CATALOG_INVALID")
    })
  }
  return v
}
export function validateCatalog(c: Catalog): void {
  if (!catalogSchema.safeParse(c).success) fail("VAULT_E_CATALOG_INVALID")
  const map = new Map(c.nodes.map((n) => [n.id, n]))
  if (map.size !== c.nodes.length) fail("VAULT_E_CATALOG_INVALID")
  const names = new Set<string>()
  for (const n of c.nodes) {
    if (
      n.name !== n.name.normalize("NFC") ||
      /[\x00/]/.test(n.name) ||
      n.name === "." ||
      n.name === ".."
    )
      fail("VAULT_E_CATALOG_INVALID")
    if (n.parent !== null && map.get(n.parent)?.kind !== "folder")
      fail("VAULT_E_CATALOG_INVALID")
    const seen = new Set([n.id])
    let p = n.parent
    while (p !== null) {
      if (seen.has(p)) fail("VAULT_E_CATALOG_INVALID")
      seen.add(p)
      p = map.get(p)!.parent
    }
    if (n.trashed_at === null) {
      const k = (n.parent ?? "root") + "\0" + n.name
      if (names.has(k)) fail("VAULT_E_CATALOG_INVALID")
      names.add(k)
    }
    if (n.kind === "file") {
      if (
        !n.versions?.length ||
        !n.current_version ||
        n.size === undefined ||
        !n.mime ||
        !n.versions.some((v) => v.id === n.current_version) ||
        new Set(n.versions.map((v) => v.id)).size !== n.versions.length
      )
        fail("VAULT_E_CATALOG_INVALID")
    } else if (n.versions || n.current_version) fail("VAULT_E_CATALOG_INVALID")
  }
}
function descendants(nodes: CatalogNode[], id: string): Set<string> {
  const ids = new Set([id])
  let changed = true
  while (changed) {
    changed = false
    for (const n of nodes)
      if (n.parent && ids.has(n.parent) && !ids.has(n.id)) {
        ids.add(n.id)
        changed = true
      }
  }
  return ids
}
export function applyOps(
  catalog: Catalog,
  ops: CatalogOp[],
  revision: number,
): Catalog {
  const c = structuredClone(catalog)
  for (const o of ops) {
    if (o.op === "set_index") continue
    if (o.op === "upsert_node") {
      const i = c.nodes.findIndex((n) => n.id === o.node.id)
      if (i < 0) c.nodes.push(structuredClone(o.node))
      else c.nodes[i] = structuredClone(o.node)
      continue
    }
    const id = "file" in o ? o.file : o.node
    const n = c.nodes.find((n) => n.id === id)
    if (!n) fail("VAULT_E_CATALOG_INVALID")
    switch (o.op) {
      case "move":
        n.parent = o.parent
        n.name = o.name.normalize("NFC")
        break
      case "add_version":
        if (n.kind !== "file" || !n.versions) fail("VAULT_E_CATALOG_INVALID")
        if (n.versions.some((v) => v.id === o.version.id))
          fail("VAULT_E_CATALOG_INVALID")
        n.versions.push(structuredClone(o.version))
        n.versions.sort((a, b) => a.created_at - b.created_at)
        if (!o.version.conflict_of) {
          n.current_version = o.version.id
          n.size = o.version.size
        }
        n.trashed_at = null
        break
      case "set_current": {
        const v = n.versions?.find((v) => v.id === o.version)
        if (!v) fail("VAULT_E_CATALOG_INVALID")
        n.current_version = v.id
        n.size = v.size
        break
      }
      case "set_vrec": {
        const v = n.versions?.find((v) => v.id === o.version)
        if (!v) fail("VAULT_E_CATALOG_INVALID")
        v.vrec = o.vrec
        break
      }
      case "trash":
        n.trash_origin = { parent: n.parent, name: n.name }
        n.trashed_at = o.at
        break
      case "restore":
        n.trashed_at = null
        if (n.trash_origin) {
          n.parent = n.trash_origin.parent
          n.name = n.trash_origin.name
          n.trash_origin = null
        }
        break
      case "purge_node": {
        const ids = descendants(c.nodes, n.id)
        c.nodes = c.nodes.filter((x) => !ids.has(x.id))
        break
      }
      case "purge_version":
        if (
          n.current_version === o.version ||
          n.versions?.some((v) => v.conflict_of === o.version)
        )
          fail("VAULT_E_CATALOG_INVALID")
        if (!n.versions?.some((v) => v.id === o.version))
          fail("VAULT_E_CATALOG_INVALID")
        n.versions = n.versions.filter((v) => v.id !== o.version)
        break
    }
  }
  c.revision = revision
  validateCatalog(c)
  return c
}
/** Rebase preserves immutable versions and refuses destructive operations after remote changes. */
export function rebaseOps(
  ops: CatalogOp[],
  base: Catalog,
  remote: Catalog,
): { ops: CatalogOp[]; notices: string[] } {
  const out: CatalogOp[] = [],
    notices: string[] = []
  for (const original of ops) {
    const o = structuredClone(original)
    if (o.op === "set_index") {
      notices.push("index-rebuild")
      continue
    }
    const id =
      o.op === "upsert_node" ? o.node.id : "file" in o ? o.file : o.node
    const before = base.nodes.find((n) => n.id === id),
      after = remote.nodes.find((n) => n.id === id)
    if (o.op === "add_version" && after) {
      if (after.current_version !== before?.current_version) {
        o.version.conflict_of = after.current_version ?? null
        notices.push("version-conflict")
      }
      if (after.trashed_at !== null) {
        out.push({ op: "restore", node: id })
        notices.push("edit-restored-trash")
      }
    }
    if (
      o.op === "purge_version" &&
      (after?.current_version === o.version ||
        after?.versions?.some((v) => v.conflict_of === o.version))
    ) {
      notices.push("purge-version-dropped")
      continue
    }
    if (o.op === "purge_node") {
      const affected = descendants(remote.nodes, id)
      if (
        remote.nodes.some(
          (n) =>
            affected.has(n.id) &&
            JSON.stringify(n) !==
              JSON.stringify(base.nodes.find((b) => b.id === n.id)),
        )
      ) {
        notices.push("purge-node-dropped")
        continue
      }
    }
    if (o.op === "upsert_node" && !before) {
      const names = new Set(
        remote.nodes
          .filter((n) => n.parent === o.node.parent && n.trashed_at === null)
          .map((n) => n.name),
      )
      const name = o.node.name
      let i = 2
      while (names.has(o.node.name)) o.node.name = `${name} (${i++})`
      if (o.node.name !== name) notices.push("sibling-renamed")
    }
    if (
      o.op === "move" &&
      after &&
      (before?.name !== after.name || before?.parent !== after.parent)
    )
      notices.push("rename-collision")
    if (!after && o.op !== "upsert_node") fail("VAULT_E_CAS_CONFLICT")
    out.push(o)
  }
  return { ops: out, notices }
}

const descriptorSchema = z
  .object({
    vault_id: id,
    suite: z.literal(1),
    format: z.literal(1),
    created_at: time,
    vrk_check: hash,
    envelopes: z
      .array(
        z
          .object({
            envelope_id: id,
            type: z.union([z.literal(1), z.literal(2), z.literal(3)]),
            created_at: time,
            superseded_by: id.nullable(),
            revoked_at: time.nullable(),
          })
          .strict(),
      )
      .max(1024),
    head_revision: time,
    head_hash: hash,
    recovery_verified_at: time.nullable(),
  })
  .strict()
export function parseDescriptor(
  value: unknown,
  vaultId: string,
): VaultDescriptor {
  const result = descriptorSchema.safeParse(value)
  if (!result.success || result.data.vault_id !== vaultId)
    fail("VAULT_E_BAD_HEADER")
  return result.data as VaultDescriptor
}
