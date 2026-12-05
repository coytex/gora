// The Files tab's lazy tree: one listed level per folder (files.listDir), a pure model apart from React.

export interface FileTreeNode {
  id: string
  name: string
  type: "file" | "folder"
  path: string
  /** A formerly ignored entry (build output, binary, log): shown dimmed. */
  muted?: boolean
  children?: FileTreeNode[]
}

/** One level of a folder as `files.listDir` returns it. */
export interface DirEntry {
  name: string
  path: string
  type: "file" | "folder"
  muted?: boolean
  link?: boolean
}

/**
 * The tree of the folders listed so far: a folder whose level is not loaded yet has no children (it is
 * fetched when the folder opens), so every folder of a huge project shows from the first listing.
 */
export function buildLazyTree(dirs: ReadonlyMap<string, readonly DirEntry[]>, dir = ""): FileTreeNode[] {
  return (dirs.get(dir) ?? []).map((entry) =>
    entry.type === "folder"
      ? { id: entry.path, name: entry.name, type: "folder", path: entry.path, muted: entry.muted, children: dirs.has(entry.path) ? buildLazyTree(dirs, entry.path) : [] }
      : { id: entry.path, name: entry.name, type: "file", path: entry.path, muted: entry.muted },
  )
}

/** At most this many folder levels are listed at once (the persisted expanded set can name thousands). */
const MAX_LOADED_DIRS = 300

/**
 * The folder levels to list: the root, then every expanded folder reached through levels that are already
 * listed (a stale expanded path of a folder that no longer exists is never asked for).
 */
export function dirsToList(dirs: ReadonlyMap<string, readonly DirEntry[]>, expanded: ReadonlySet<string>): string[] {
  const out = [""]
  for (let i = 0; i < out.length && out.length < MAX_LOADED_DIRS; i++) {
    for (const entry of dirs.get(out[i]!) ?? []) {
      if (entry.type === "folder" && expanded.has(entry.path) && out.length < MAX_LOADED_DIRS) out.push(entry.path)
    }
  }
  return out
}

/**
 * What the tree area shows: «loading» only until the root level is listed. A root that listed no entries is an
 * empty (or non-git) project folder, a finished listing; a root that could not be read is a failure.
 */
export function treeListingState(dirs: ReadonlyMap<string, readonly DirEntry[]>, rootFailed: boolean): "loading" | "empty" | "failed" | "ready" {
  if ((dirs.get("")?.length ?? 0) > 0) return "ready"
  if (dirs.has("")) return "empty"
  return rootFailed ? "failed" : "loading"
}
