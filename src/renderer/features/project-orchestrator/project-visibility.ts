/** Private projects (stage 1): hidden from the main agent and from other projects, shown apart in the owner's UI. */
export type ProjectVisibility = "normal" | "private"

export function isPrivateProject(project: { visibility?: string | null }): boolean {
  return project.visibility === "private"
}

/** Splits any project-like list into the normal ones and the private ones, keeping the order of each. */
export function splitByVisibility<T>(items: readonly T[], visibilityOf: (item: T) => string | null | undefined): { normal: T[]; private: T[] } {
  const normal: T[] = []
  const hidden: T[] = []
  for (const item of items) (visibilityOf(item) === "private" ? hidden : normal).push(item)
  return { normal, private: hidden }
}
