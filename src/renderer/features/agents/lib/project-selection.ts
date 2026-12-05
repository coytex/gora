/** Existence keeps app bootstrap alive; only visible projects may receive code work. */
export function resolveNewWorkspaceProject<T extends { id: string }>(
  selected: T | null,
  selectable: readonly { id: string }[] | undefined,
  registered: readonly { id: string }[] | undefined,
): { project: T | null; clearSelection: boolean } {
  const project = selected && selectable?.some(project => project.id === selected.id) ? selected : null
  return {
    project,
    clearSelection: Boolean(selected && !project && registered && !registered.some(project => project.id === selected.id)),
  }
}

/** What the new-chat form remembers about the project the owner picked (the shape of `selectedProjectAtom`). */
export function selectedProjectFrom(project: {
  id: string
  name: string
  path: string
  gitRemoteUrl?: string | null
  gitProvider?: string | null
  gitOwner?: string | null
  gitRepo?: string | null
}): { id: string; name: string; path: string; gitRemoteUrl?: string | null; gitProvider?: "github" | "gitlab" | "bitbucket" | null; gitOwner?: string | null; gitRepo?: string | null } {
  return {
    id: project.id,
    name: project.name,
    path: project.path,
    gitRemoteUrl: project.gitRemoteUrl,
    gitProvider: project.gitProvider as "github" | "gitlab" | "bitbucket" | null,
    gitOwner: project.gitOwner,
    gitRepo: project.gitRepo,
  }
}
