import type { CatalogNode } from "../../../shared/vault/types"
export function vaultBreadcrumbs(
  nodes: CatalogNode[],
  parent: string | null,
): CatalogNode[] {
  const result: CatalogNode[] = [],
    seen = new Set<string>()
  while (parent) {
    if (seen.has(parent)) break
    seen.add(parent)
    const node = nodes.find((n) => n.id === parent)
    if (!node) break
    result.unshift(node)
    parent = node.parent
  }
  return result
}
export function visibleVaultNodes(
  nodes: CatalogNode[],
  filter: {
    parent: string | null
    trash: boolean
    query: string
    matches?: Set<string>
  },
): CatalogNode[] {
  const trashed = new Set(
    nodes.filter((n) => n.trashed_at !== null).map((n) => n.id),
  )
  for (let pass = 0; pass < nodes.length; pass++) {
    let added = false
    for (const node of nodes)
      if (node.parent && trashed.has(node.parent) && !trashed.has(node.id)) {
        trashed.add(node.id)
        added = true
      }
    if (!added) break
  }
  const q = filter.query.trim().toLocaleLowerCase()
  return nodes
    .filter((node) =>
      filter.trash ? node.trashed_at !== null : !trashed.has(node.id),
    )
    .filter((node) =>
      q
        ? node.name.toLocaleLowerCase().includes(q) ||
          filter.matches?.has(node.id)
        : filter.trash || node.parent === filter.parent,
    )
    .sort(
      (a, b) =>
        (a.kind === b.kind ? 0 : a.kind === "folder" ? -1 : 1) ||
        a.name.localeCompare(b.name),
    )
}
export function vaultBytes(value: number): string {
  if (value < 1024) return `${value} B`
  if (value < 1024 ** 2) return `${(value / 1024).toFixed(1)} KiB`
  if (value < 1024 ** 3) return `${(value / 1024 ** 2).toFixed(1)} MiB`
  return `${(value / 1024 ** 3).toFixed(1)} GiB`
}
