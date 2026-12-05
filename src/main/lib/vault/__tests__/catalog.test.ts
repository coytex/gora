import { expect, it } from "vitest"
import { applyOps, rebaseOps } from "../catalog"
import type { Catalog, CatalogNode } from "../../../../shared/vault/types"
const folder: CatalogNode = {
  id: "01".repeat(16),
  kind: "folder",
  parent: null,
  name: "one",
  created_at: 1,
  modified_at: 1,
  trashed_at: null,
  trash_origin: null,
}
const empty: Catalog = { v: 1, revision: 0, nodes: [], counters: {} }
it("rejects unknown operations, duplicate sibling names and cycles", () => {
  expect(() =>
    applyOps(empty, [{ op: "trash", node: folder.id, at: 1 }], 1),
  ).toThrow("VAULT_E_CATALOG_INVALID")
  const c = applyOps(empty, [{ op: "upsert_node", node: folder }], 1)
  expect(() =>
    applyOps(
      c,
      [{ op: "upsert_node", node: { ...folder, id: "02".repeat(16) } }],
      2,
    ),
  ).toThrow("VAULT_E_CATALOG_INVALID")
  expect(() =>
    applyOps(
      c,
      [{ op: "move", node: folder.id, parent: folder.id, name: "cycle" }],
      2,
    ),
  ).toThrow("VAULT_E_CATALOG_INVALID")
})
it("drops destructive purge when a remote subtree changed", () => {
  const c = applyOps(empty, [{ op: "upsert_node", node: folder }], 1),
    remote = applyOps(
      c,
      [{ op: "move", node: folder.id, parent: null, name: "changed" }],
      2,
    )
  expect(rebaseOps([{ op: "purge_node", node: folder.id }], c, remote)).toEqual(
    { ops: [], notices: ["purge-node-dropped"] },
  )
})
it("retains the local rename in history and resolves sibling creation names", () => {
  const c = applyOps(empty, [{ op: "upsert_node", node: folder }], 1),
    remote = applyOps(
      c,
      [{ op: "move", node: folder.id, parent: null, name: "remote" }],
      2,
    )
  expect(
    rebaseOps(
      [{ op: "move", node: folder.id, parent: null, name: "local" }],
      c,
      remote,
    ).notices,
  ).toContain("rename-collision")
  expect(
    rebaseOps(
      [
        {
          op: "upsert_node",
          node: { ...folder, id: "02".repeat(16), name: "remote" },
        },
      ],
      c,
      remote,
    ).ops[0],
  ).toMatchObject({ node: { name: "remote (2)" } })
})
