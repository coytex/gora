import { and, eq } from "drizzle-orm"
import { getDatabase, serverSecrets } from "../db"
import { getRuntime } from "../../runtime"
import type { ServerSecretKind, ServerSecretReadResult, ServerSecretsApi } from "./types"

/**
 * server_secrets through getRuntime().secrets. The ONLY module that touches
 * ciphertext; plaintext leaves here solely via get() for the SSH pool.
 * No router or agent tool may call get().
 */
export const serverSecretStore = {
  put(serverId: string, kind: ServerSecretKind, plaintext: string): void {
    const store = getRuntime().secrets
    if (!store.isAvailable()) throw new Error("Secret storage is unavailable on this runtime")
    const ciphertext = store.encryptString(plaintext)
    const db = getDatabase()
    const row = { serverId, kind, ciphertext, backend: store.backend, createdAt: Date.now() }
    db.insert(serverSecrets)
      .values(row)
      .onConflictDoUpdate({
        target: [serverSecrets.serverId, serverSecrets.kind],
        set: { ciphertext: row.ciphertext, backend: row.backend, createdAt: row.createdAt },
      })
      .run()
  },

  get(serverId: string, kind: ServerSecretKind): ServerSecretReadResult {
    const row = getDatabase()
      .select({ ciphertext: serverSecrets.ciphertext, backend: serverSecrets.backend })
      .from(serverSecrets)
      .where(and(eq(serverSecrets.serverId, serverId), eq(serverSecrets.kind, kind)))
      .get()
    if (!row) return { ok: false, reason: "missing" }
    const store = getRuntime().secrets
    if (row.backend !== store.backend) return { ok: false, reason: "backend-mismatch" }
    try {
      return { ok: true, value: store.decryptString(row.ciphertext) }
    } catch {
      // Never include the error text: it could carry key-store internals.
      return { ok: false, reason: "decrypt-failed" }
    }
  },

  has(serverId: string, kind: ServerSecretKind): boolean {
    return !!getDatabase()
      .select({ kind: serverSecrets.kind })
      .from(serverSecrets)
      .where(and(eq(serverSecrets.serverId, serverId), eq(serverSecrets.kind, kind)))
      .get()
  },

  delete(serverId: string, kind: ServerSecretKind): void {
    getDatabase()
      .delete(serverSecrets)
      .where(and(eq(serverSecrets.serverId, serverId), eq(serverSecrets.kind, kind)))
      .run()
  },
}

export const secretsApi: ServerSecretsApi = serverSecretStore
