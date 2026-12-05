interface ClaudeCatalogCache {
  cancel: () => Promise<void>
  invalidate: () => Promise<void>
}

export async function refreshClaudeModelCatalog(cache: ClaudeCatalogCache): Promise<void> {
  // Invalidating alone reuses an initial request when it has no cached data.
  // Cancel first so a late response from the previous account cannot win.
  await cache.cancel()
  await cache.invalidate()
}
