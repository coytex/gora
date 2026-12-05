import type { VaultClient } from "../vault/client"
import type { PrivateEntry } from "./private-dav"
import type { VaultFinderTarget } from "./private-writeback"

/** Translate only inside trusted main. No vault secrets, plaintext, or sessions cross IPC. */
export function createVaultFinderBackend(client: VaultClient): VaultFinderTarget {
  const list = (): PrivateEntry[] => {
    client.assertUnlocked()
    const nodes = client.list(), excluded = new Set(nodes.filter((node) => node.trashed_at !== null).map((node) => node.id))
    // Trash of a folder hides the complete subtree even if descendants have
    // individual trashed_at=null in the catalog.
    for (let pass = 0; pass < nodes.length; pass++) {
      let changed = false
      for (const node of nodes) if (node.parent && excluded.has(node.parent) && !excluded.has(node.id)) { excluded.add(node.id); changed = true }
      if (!changed) break
    }
    return nodes.filter((node) => !excluded.has(node.id)).map((node) => ({ id: node.id, parentId: node.parent, name: node.name, kind: node.kind, version: node.current_version, size: node.size ?? 0, modifiedAt: node.modified_at, mime: node.mime }))
  }
  return {
    isUnlocked: () => client.status().state === "unlocked" && !client.status().needsHeadTrust,
    list: async () => list(),
    read: (entry, range) => client.exportBytes(entry.id, entry.version, range),
    /** Streams segment by segment from the Finder queue spool (constant memory). */
    async upload(input) {
      const current = list().find((entry) => input.fileId ? entry.id === input.fileId : entry.parentId === input.parentId && entry.name === input.name)
      if ((input.fileId && current?.version !== input.expectedVersion) || (!input.fileId && current)) throw Object.assign(new Error("The vault file changed"), { code: "VAULT_E_CAS_CONFLICT" })
      await client.importSource(input.source, { fileId: input.fileId ?? input.newFileId, name: input.name, parent: input.parentId, mime: input.mime ?? current?.mime, resumeVersionId: input.resumeVersionId, onVersion: input.onVersion, ...(input.fileId && input.expectedVersion !== null ? { expectedVersion: input.expectedVersion } : {}) })
    },
    async mkdir(name, parentId) { await client.createFolder(name, parentId) },
    async move(entry, parentId, name) { await client.move(entry.id, parentId, name) },
    async remove(entry) { await client.trash(entry.id) },
  }
}
