/** The pure part of the «Файлы» tab: paths. */

/** A path inside the worktree, relative to it. Null for a path outside. */
export function relativeToWorktree(path: string, worktreePath: string): string | null {
  const prefix = worktreePath.endsWith("/") ? worktreePath : `${worktreePath}/`
  return path.startsWith(prefix) ? path.slice(prefix.length) : null
}

/** Reveals may carry a path relative to the worktree; the tree and the viewer work with absolute ones. */
export function absoluteInWorktree(path: string, worktreePath: string): string {
  if (path.startsWith("/")) return path
  return `${worktreePath.endsWith("/") ? worktreePath.slice(0, -1) : worktreePath}/${path}`
}
