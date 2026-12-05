export type NavigationFolder = {
  id: string
  spaceId: string
  parentId: string | null
}

export function resolveWorkspaceDestination(input: {
  spaceId: string
  folderId: string | null
  folders: readonly NavigationFolder[]
}): { spaceId: string; folderId: string | null } {
  const folder = input.folders.find(item => item.id === input.folderId)
  const spaceId = input.spaceId === "*"
    ? folder?.spaceId ?? "diary-default"
    : input.spaceId || "diary-default"
  return { spaceId, folderId: folder?.spaceId === spaceId ? folder.id : null }
}

export function closestTabAfterClose(
  tabs: readonly string[], closedId: string, activeId: string | null,
): string | null {
  const remaining = tabs.filter(id => id !== closedId)
  if (activeId !== closedId && activeId && remaining.includes(activeId)) return activeId
  const index = tabs.indexOf(closedId)
  return remaining[Math.max(0, index)] ?? remaining[remaining.length - 1] ?? null
}

export function folderAncestorIds(folders: readonly NavigationFolder[], folderId: string): string[] {
  const byId = new Map(folders.map(folder => [folder.id, folder]))
  const seen = new Set([folderId])
  const ancestors: string[] = []
  let parentId = byId.get(folderId)?.parentId
  while (parentId && !seen.has(parentId) && byId.has(parentId)) {
    seen.add(parentId)
    ancestors.push(parentId)
    parentId = byId.get(parentId)?.parentId
  }
  return ancestors
}

export type TabCloseMode = "close" | "others" | "right" | "all"

export function tabCloseTargets(tabs: readonly string[], anchor: string | null, mode: TabCloseMode): string[] {
  if (mode === "all") return [...tabs]
  const index = anchor ? tabs.indexOf(anchor) : -1
  if (index < 0) return []
  if (mode === "close") return [anchor!]
  if (mode === "others") return tabs.filter(id => id !== anchor)
  return tabs.slice(index + 1)
}

export function tabsAfterClose(tabs: readonly string[], closed: readonly string[], activeId: string | null) {
  const removed = new Set(closed)
  const remaining = tabs.filter(id => !removed.has(id))
  if (!activeId || !removed.has(activeId)) return { tabs: remaining, activeId }
  const index = tabs.indexOf(activeId)
  const next = tabs.slice(index + 1).find(id => !removed.has(id))
    ?? tabs.slice(0, index).reverse().find(id => !removed.has(id))
    ?? null
  return { tabs: remaining, activeId: next }
}

/** One close batch at a time; a failed save never commits a partial tab removal. */
export function createTabCloseBatch() {
  let active: Promise<void> | null = null
  return {
    get pending() { return active !== null },
    run(
      requested: readonly string[],
      flush: (id: string) => Promise<unknown>,
      commit: (ids: string[]) => void | Promise<void>,
      needsFlush: (id: string) => boolean = () => false,
    ): Promise<void> {
      if (active) return active
      const ids = [...new Set(requested)]
      if (!ids.length) return Promise.resolve()
      active = (async () => {
        try {
          for (;;) {
            const saves = ids.map(id => {
              try { return Promise.resolve(flush(id)) } catch (error) { return Promise.reject(error) }
            })
            const results = await Promise.allSettled(saves)
            const failed = results.find((result): result is PromiseRejectedResult => result.status === "rejected")
            if (failed) throw failed.reason
            // A previously saved tab may be edited while a sibling save is pending.
            if (ids.some(needsFlush)) continue
            await commit(ids)
            break
          }
        } finally { active = null }
      })()
      return active
    },
  }
}
