/**
 * Per-project workspace settings kept in the profile key/value store (hub_runtime, key `workspace.settings`):
 *  - baseBranch: the local branch new task worktrees start from (the project's live branch when it is not main);
 *  - hold: auto-apply is paused for the project (a rollout from the main checkout is running). A timed hold ends by itself (max 7 days);
 *    an "until cleared" hold (indefinite) stays until release, and the orchestrator context reminds about it every turn.
 * Nothing here imports the result feed or the orchestrator, so both can read it.
 */
import { getJson, setJson } from "../db/kv"

const KEY = "workspace.settings"

export const HOLD_DEFAULT_MINUTES = 60
export const HOLD_MAX_MINUTES = 7 * 24 * 60
/** `until` of an indefinite hold: the largest valid Date, so existing `until` comparisons keep working. */
export const HOLD_FOREVER_UNTIL = 8_640_000_000_000_000

export interface ApplyHold {
  reason: string
  /** ms */
  since: number
  /** ms; the hold ends by itself then (HOLD_FOREVER_UNTIL when indefinite). */
  until: number
  /** True: no expiry, lifted only by release. */
  indefinite?: boolean
}

export interface ProjectWorkspaceSettings {
  baseBranch?: string
  hold?: ApplyHold
}

type Store = Record<string, ProjectWorkspaceSettings>

function readStore(): Store {
  try {
    const raw = getJson<Store>(KEY)
    return raw && typeof raw === "object" ? raw : {}
  } catch {
    return {}
  }
}

function writeProject(projectId: string, next: ProjectWorkspaceSettings): void {
  const store = readStore()
  if (next.baseBranch || next.hold) store[projectId] = next
  else delete store[projectId]
  setJson(KEY, store)
}

export function getWorkspaceSettings(projectId: string): ProjectWorkspaceSettings {
  const own = readStore()[projectId]
  return own && typeof own === "object" ? own : {}
}

/** The branch the owner or the orchestrator set for new task worktrees; null when none. */
export function getProjectBaseBranch(projectId: string): string | null {
  const branch = getWorkspaceSettings(projectId).baseBranch
  return typeof branch === "string" && branch.trim() ? branch.trim() : null
}

/** Set (or with null clear) the project's base branch. */
export function setProjectBaseBranch(projectId: string, branch: string | null): void {
  const current = getWorkspaceSettings(projectId)
  const { baseBranch: _old, ...rest } = current
  writeProject(projectId, branch?.trim() ? { ...rest, baseBranch: branch.trim() } : rest)
}

/** The active hold of a project, or null (none, or it ran out). */
export function activeApplyHold(projectId: string, now = Date.now()): ApplyHold | null {
  try {
    const hold = getWorkspaceSettings(projectId).hold
    if (!hold || typeof hold.until !== "number" || hold.until <= now) return null
    return hold
  } catch {
    return null
  }
}

export function isApplyHeld(projectId: string, now = Date.now()): boolean {
  return activeApplyHold(projectId, now) !== null
}

/** `minutes: null` holds until cleared (no expiry). */
export function holdAutoApply(projectId: string, reason: string, minutes: number | null = HOLD_DEFAULT_MINUTES, now = Date.now()): ApplyHold {
  const text = reason.trim().slice(0, 300) || "rollout"
  let hold: ApplyHold
  if (minutes === null) hold = { reason: text, since: now, until: HOLD_FOREVER_UNTIL, indefinite: true }
  else {
    const clamped = Math.min(HOLD_MAX_MINUTES, Math.max(1, Math.floor(minutes) || HOLD_DEFAULT_MINUTES))
    hold = { reason: text, since: now, until: now + clamped * 60_000 }
  }
  writeProject(projectId, { ...getWorkspaceSettings(projectId), hold })
  return hold
}

/** Lift the hold; true when there was an active one. */
export function releaseAutoApply(projectId: string, now = Date.now()): boolean {
  const had = isApplyHeld(projectId, now)
  const { hold: _hold, ...rest } = getWorkspaceSettings(projectId)
  writeProject(projectId, rest)
  return had
}

/** One reminder section for the orchestrator context while a hold is active; "" otherwise. */
export function applyHoldReminder(projectId: string, now = Date.now()): string {
  const hold = activeApplyHold(projectId, now)
  if (!hold) return ""
  const when = hold.indefinite
    ? "until cleared (no expiry): nothing finished is added to the main site until you call project_workspace release"
    : `until ${new Date(hold.until).toISOString()} (or project_workspace release)`
  return `# Auto-apply is HELD\nFinished work is queued, not added to the main site: "${hold.reason}", ${when}. Release it when the rollout is done.`
}
