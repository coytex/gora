import { z } from "zod"
import { TRPCError } from "@trpc/server"
import { router, publicProcedure, type Context } from ".."
import type { SqliteVaultStore } from "../../../../server/vault/store"
import type { VaultTransport } from "../../../../shared/vault/types"
const id = z.string().regex(/^[0-9a-f]{32}$/),
  hash = z.string().regex(/^[0-9a-f]{64}$/),
  v = z.object({ vaultId: id }).strict(),
  bytes = z.instanceof(Uint8Array)
/** Ciphertext storage only. Password/unlock/export APIs intentionally have no server route. */
export function createVaultStoreRouter(options: {
  store: SqliteVaultStore | (() => SqliteVaultStore)
}) {
  function transport(ctx: Context): VaultTransport {
    const identity = ctx.identity
    const device =
      identity.kind === "device"
        ? identity.deviceId
        : identity.kind === "internal" && identity.source === "vault-client"
          ? "trusted-main"
          : null
    if (!device)
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "Vault storage requires an authenticated device",
      })
    const store =
      typeof options.store === "function" ? options.store() : options.store
    return store.transport(device)
  }
  const p = publicProcedure
  return router({
    list: p.query(({ ctx }) => transport(ctx).listVaults()),
    createVault: p
      .input(
        z
          .object({
            vault_id: id,
            created_at: z.number().int().nonnegative(),
            vrk_check: hash,
            envelopes: z.array(bytes).length(2),
            root: bytes,
            snapshot: bytes,
          })
          .strict(),
      )
      .mutation(({ ctx, input }) => transport(ctx).createVault(input)),
    descriptor: p
      .input(v)
      .query(({ ctx, input }) => transport(ctx).descriptor(input.vaultId)),
    envelope: p
      .input(v.extend({ envelopeId: id }))
      .query(({ ctx, input }) =>
        transport(ctx).envelope(input.vaultId, input.envelopeId),
      ),
    putEnvelope: p
      .input(v.extend({ bytes, supersedes: id.optional() }))
      .mutation(({ ctx, input }) =>
        transport(ctx).putEnvelope(
          input.vaultId,
          input.bytes,
          input.supersedes,
        ),
      ),
    revokeEnvelope: p
      .input(v.extend({ envelopeId: id }))
      .mutation(({ ctx, input }) =>
        transport(ctx).revokeEnvelope(input.vaultId, input.envelopeId),
      ),
    markRecoveryVerified: p
      .input(v)
      .mutation(({ ctx, input }) =>
        transport(ctx).markRecoveryVerified(input.vaultId),
      ),
    beginUpload: p
      .input(
        v.extend({
          version_id: id,
          streams: z
            .array(
              z.object({
                kind: z.union([z.literal(0), z.literal(1), z.literal(2)]),
                segment_count: z.number().int().min(1).max(65536),
                ct_bytes: z.number().int().nonnegative(),
              }),
            )
            .min(1)
            .max(3),
        }),
      )
      .mutation(({ ctx, input }) =>
        transport(ctx).beginUpload(input.vaultId, input),
      ),
    putObject: p
      .input(
        v.extend({
          sessionId: id,
          id: hash,
          bytes,
          kind: z.union([z.literal(1), z.literal(2)]),
        }),
      )
      .mutation(({ ctx, input }) =>
        transport(ctx).putObject(
          input.vaultId,
          input.sessionId,
          input.id,
          input.bytes,
          input.kind,
        ),
      ),
    uploadStatus: p
      .input(v.extend({ sessionId: id }))
      .query(({ ctx, input }) =>
        transport(ctx).uploadStatus(input.vaultId, input.sessionId),
      ),
    uploadObject: p
      .input(v.extend({ sessionId: id, id: hash }))
      .query(({ ctx, input }) =>
        transport(ctx).uploadObject(input.vaultId, input.sessionId, input.id),
      ),
    abortUpload: p
      .input(v.extend({ sessionId: id }))
      .mutation(({ ctx, input }) =>
        transport(ctx).abortUpload(input.vaultId, input.sessionId),
      ),
    publishVersion: p
      .input(
        v.extend({
          version_id: id,
          session_id: id,
          vrec: hash,
          streams: z
            .array(
              z.object({
                kind: z.union([z.literal(0), z.literal(1), z.literal(2)]),
                segments: z.array(hash).min(1).max(65536),
              }),
            )
            .min(1)
            .max(3),
        }),
      )
      .mutation(({ ctx, input }) =>
        transport(ctx).publishVersion(input.vaultId, input),
      ),
    putManifest: p
      .input(
        v.extend({
          id: hash,
          bytes,
          kind: z.union([z.literal(3), z.literal(4)]),
        }),
      )
      .mutation(({ ctx, input }) =>
        transport(ctx).putManifest(
          input.vaultId,
          input.id,
          input.bytes,
          input.kind,
        ),
      ),
    object: p
      .input(v.extend({ id: hash }))
      .query(({ ctx, input }) =>
        transport(ctx).object(input.vaultId, input.id),
      ),
    version: p
      .input(v.extend({ versionId: id }))
      .query(({ ctx, input }) =>
        transport(ctx).version(input.vaultId, input.versionId),
      ),
    root: p
      .input(v)
      .query(({ ctx, input }) => transport(ctx).root(input.vaultId)),
    roots: p
      .input(
        v.extend({
          from: z.number().int().nonnegative(),
          to: z.number().int().nonnegative(),
        }),
      )
      .query(({ ctx, input }) =>
        transport(ctx).roots(input.vaultId, input.from, input.to),
      ),
    commitRoot: p
      .input(
        v.extend({
          root: bytes,
          expected_revision: z.number().int().nonnegative(),
          refs: z
            .object({
              add_versions: z.array(id),
              retire_versions: z.array(id),
              manifest_objects: z.array(hash),
            })
            .strict(),
        }),
      )
      .mutation(({ ctx, input }) =>
        transport(ctx).commitRoot(input.vaultId, input),
      ),
    quota: p
      .input(v)
      .query(({ ctx, input }) => transport(ctx).quota(input.vaultId)),
    backup: p.input(v).query(({ ctx, input }) => {
      const t = transport(ctx)
      if (!t.backup) throw new TRPCError({ code: "PRECONDITION_FAILED" })
      return t.backup(input.vaultId)
    }),
    backupManifest: p.input(v).query(({ ctx, input }) => {
      const t = transport(ctx)
      if (!t.backupManifest)
        throw new TRPCError({ code: "PRECONDITION_FAILED" })
      return t.backupManifest(input.vaultId)
    }),
  })
}
let configuredStore: (() => SqliteVaultStore) | null = null
export function configureVaultStore(store: () => SqliteVaultStore): void {
  configuredStore = store
}
export const vaultStoreRouter = createVaultStoreRouter({
  store: () => {
    if (!configuredStore)
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: "Vault storage unavailable",
      })
    return configuredStore()
  },
})
