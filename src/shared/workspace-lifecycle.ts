export function isArchivableLegacyHubDuplicate(input: {
  kind: string
}): boolean {
  return input.kind === "hub"
}

export function shouldClearStaleSelectedWorkspace(input: {
  selectedWorkspaceId: string | null
  activeWorkspaceIds: readonly string[]
  activeWorkspacesLoaded: boolean
  /** Created a moment ago: the list may not have caught up yet, so absence from it proves nothing. */
  pendingWorkspaceIds?: readonly string[]
}): boolean {
  return Boolean(
    input.activeWorkspacesLoaded &&
      input.selectedWorkspaceId &&
      !input.activeWorkspaceIds.includes(input.selectedWorkspaceId) &&
      !input.pendingWorkspaceIds?.includes(input.selectedWorkspaceId),
  )
}
