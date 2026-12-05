/**
 * The project's branches: every git checkout of a project (its main checkout, linked worktrees, other clones of
 * its repositories) as one list, joined with the chats and tasks that work in them. Generic: it knows git and Gora's
 * own records, nothing about any particular project.
 */
import { z } from "zod"

export const BRANCH_ROLES = ["main", "feature", "experiment", "archive", "unknown"] as const
export type BranchRole = (typeof BRANCH_ROLES)[number]

export const BRANCH_LIMITS = { label: 60, purpose: 280, name: 80 } as const

/** A chat or task that works in a branch. */
export interface BranchOwner {
  chatId: string
  chatName: string | null
  taskId: string | null
  taskTitle: string | null
  taskStatus: string | null
}

export interface ProjectBranch {
  /** Stable: «main» for the project's main checkout; else made from the folder. */
  id: string
  /** The repository the checkout belongs to: the folder of its main checkout relative to the project ("" = the project folder). */
  repo: string
  /** Absolute folder of the checkout. */
  dir: string
  /** The folder relative to the project when inside it; else the absolute folder. */
  relDir: string
  branch: string | null
  /** Short commit id. */
  head: string | null
  detached: boolean
  /** The main checkout of its repository. */
  isPrimary: boolean
  role: BranchRole
  /** The owner's name for it («дизайн», «старая версия»). */
  label: string | null
  purpose: string | null
  owner: BranchOwner | null
  /** Its chat's work was added to the main site («В сайте»). */
  applied: boolean
  /** Commits it has that the main checkout of its repository does not / the other way round; null for a main checkout or when unknown. */
  ahead: number | null
  behind: number | null
  dirty: boolean
  /** Files that differ from the main checkout (committed and not), capped. */
  changedFiles: number
  lastCommitAt: number | null
  /** A structure snapshot of this branch exists, and when it was read. */
  snapshotAt: number | null
}

export interface ProjectBranchList {
  /** False when the project holds no git repository at all. */
  hasRepo: boolean
  /** The folder git runs in for the main site. */
  repoRoot: string | null
  /** Branch of the main checkout, when it is on one. */
  mainBranch: string | null
  branches: ProjectBranch[]
}

export interface StructureDelta {
  added: number
  removed: number
  changed: number
}

export interface BranchCompare {
  id: string
  ahead: number | null
  behind: number | null
  files: number
  /** Null until both branches have been read by the structure scan. */
  structure: { endpoints: StructureDelta; tables: StructureDelta } | null
  /** Which side is missing a scan: «main», this branch, both or none. */
  unread: ("main" | "branch")[]
}

export interface BranchMergePreview {
  /** What the merge would do, in git terms; the client words it. */
  ok: boolean
  code: "ready" | "primary" | "no-branch" | "main-dirty" | "nothing" | "conflict"
  into: string | null
  branch: string | null
  files: string[]
  /** The branch's folder has changes that are not committed: they are saved on the branch first. */
  uncommitted: boolean
  /** For «conflict»: the files both sides changed. */
  conflicts?: string[]
  /** The project's checks (typecheck, lint, test) that run after the merge; empty when the project has none. */
  checks?: string[]
}

export type BranchActionError = "no-repo" | "not-found" | "primary" | "dirty" | "in-use" | "exists" | "invalid" | "failed" | "unconfirmed"

const id = z.string().min(1).max(80)
const projectId = z.string().min(1).max(200)

export const branchInputs = {
  list: z.object({ projectId }).strict(),
  setMeta: z.object({
    projectId, id,
    label: z.string().trim().max(BRANCH_LIMITS.label).nullable().optional(),
    purpose: z.string().trim().max(BRANCH_LIMITS.purpose).nullable().optional(),
    role: z.enum(BRANCH_ROLES).optional(),
  }).strict(),
  create: z.object({
    projectId,
    name: z.string().trim().min(1).max(BRANCH_LIMITS.name),
    /** A branch (or commit) to start from; default: the main checkout's branch. */
    from: z.string().trim().min(1).max(200).optional(),
    label: z.string().trim().max(BRANCH_LIMITS.label).optional(),
    purpose: z.string().trim().max(BRANCH_LIMITS.purpose).optional(),
  }).strict(),
  remove: z.object({ projectId, id, confirm: z.boolean() }).strict(),
  compare: z.object({ projectId, id }).strict(),
  mergePreview: z.object({ projectId, id }).strict(),
  merge: z.object({ projectId, id, confirm: z.boolean() }).strict(),
}

/** The id of the project's main checkout. */
export const MAIN_BRANCH_ID = "main"
/** The structure snapshot source of a branch: the main checkout is the project's «main» snapshot, any other is `br:<id>`. */
export const BRANCH_SOURCE_PREFIX = "br:"
export const branchSource = (id: string | null | undefined): string => (!id || id === MAIN_BRANCH_ID ? "main" : `${BRANCH_SOURCE_PREFIX}${id}`)
export const isBranchSource = (source: string): boolean => source.startsWith(BRANCH_SOURCE_PREFIX)
