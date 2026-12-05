/** Pure helpers of the branch picker and the branch list: titles, facts as words, the remembered pick. Same input, same text. */
import { MAIN_BRANCH_ID, type BranchMergePreview, type ProjectBranch } from "../../../shared/project-branches"
import { relativeTime } from "./structure-style"

type T = (key: string, params?: Record<string, string | number>) => string

/** What the owner calls the branch: their label, else the git branch, else «папка без ветки». */
export function branchTitle(b: Pick<ProjectBranch, "label" | "branch" | "detached">, t: T): string {
  return b.label || b.branch || t("structure.branches.noBranch")
}

/** The short facts under a branch's name, in the order the owner reads them. Empty facts are left out. */
export function branchFacts(b: ProjectBranch, t: T, locale: string, now: number): string[] {
  const out: string[] = []
  if (!b.isPrimary) {
    if (b.ahead === 0 && b.behind === 0) out.push(t("structure.branches.inSync"))
    else {
      if (b.ahead) out.push(t("structure.branches.ahead", { count: b.ahead }))
      if (b.behind) out.push(t("structure.branches.behind", { count: b.behind }))
    }
  }
  if (b.dirty) out.push(t("structure.branches.dirty"))
  out.push(b.lastCommitAt ? t("structure.branches.lastChange", { time: relativeTime(b.lastCommitAt, now, locale) }) : t("structure.branches.noChange"))
  return out
}

/** Who works in the branch: its task first, else its chat; null when nobody does. */
export function ownerLine(b: Pick<ProjectBranch, "owner">, t: T): string | null {
  if (!b.owner) return null
  if (b.owner.taskTitle) return t("structure.branches.ownerTask", { title: b.owner.taskTitle })
  return b.owner.chatName ? t("structure.branches.ownerChat", { name: b.owner.chatName }) : null
}

/** The picked branch when it still exists, else the main one. */
export function pickedBranch(branches: readonly ProjectBranch[], saved: string | null): string {
  if (saved && branches.some((b) => b.id === saved)) return saved
  return MAIN_BRANCH_ID
}

/** The query argument for a branch: nothing for the main checkout. */
export const branchArg = (id: string): string | undefined => (id === MAIN_BRANCH_ID ? undefined : id)

const KEY = (projectId: string) => `gora:structure:branch:${projectId}`
export function loadBranchPick(projectId: string): string | null {
  try { return window.localStorage.getItem(KEY(projectId)) } catch { return null }
}
export function saveBranchPick(projectId: string, id: string): void {
  try { window.localStorage.setItem(KEY(projectId), id) } catch { /* the pick is only a convenience */ }
}

/** The sentence for a merge preview that cannot go ahead (key and params of the translation); null when it can. */
export function mergeBlock(p: BranchMergePreview): { key: string; params?: Record<string, string> } | null {
  switch (p.code) {
    case "ready": return null
    case "primary": return { key: "structure.branches.merge.primary" }
    case "no-branch": return { key: "structure.branches.merge.noBranch" }
    case "main-dirty": return { key: "structure.branches.merge.mainDirty" }
    case "nothing": return { key: "structure.branches.merge.nothing" }
    case "conflict": return p.conflicts?.length ? { key: "structure.branches.merge.conflict", params: { files: p.conflicts.slice(0, 5).join(", ") } } : { key: "structure.branches.merge.conflictUnknown" }
  }
}

/** The key of the sentence for a refused write (`code` of a failed result). */
export function actionErrorKey(scope: "remove" | "create", code: string): string {
  if (code === "not-found") return "structure.branches.error.notFound"
  if (code === "no-repo") return "structure.branches.error.noRepo"
  if (scope === "remove") {
    if (code === "primary") return "structure.branches.remove.primary"
    if (code === "dirty") return "structure.branches.remove.dirty"
    if (code === "in-use") return "structure.branches.remove.inUse"
    return "structure.branches.remove.failed"
  }
  if (code === "exists") return "structure.branches.create.exists"
  if (code === "invalid") return "structure.branches.create.invalid"
  return "structure.branches.create.failed"
}
