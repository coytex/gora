/** The owner's words for a branch (label, role, purpose): kept in the profile's key/value store, one record per project. */
import { getJson, setJson, type KvSqlite } from "../db/kv"
import { BRANCH_LIMITS, BRANCH_ROLES, type BranchRole } from "../../../shared/project-branches"

export interface BranchMeta {
  label?: string
  purpose?: string
  role?: BranchRole
  updatedAt: number
}
interface MetaState { v: 1; meta: Record<string, BranchMeta> }

export const branchMetaKey = (projectId: string) => `project.branches.v1:${projectId}`

export function loadBranchMeta(projectId: string, sqlite?: KvSqlite): Record<string, BranchMeta> {
  try {
    const raw = getJson<MetaState>(branchMetaKey(projectId), sqlite)
    if (!raw || raw.v !== 1 || typeof raw.meta !== "object" || !raw.meta) return {}
    const out: Record<string, BranchMeta> = {}
    for (const [id, m] of Object.entries(raw.meta)) {
      if (!m || typeof m !== "object") continue
      out[id] = {
        ...(typeof m.label === "string" && m.label ? { label: m.label.slice(0, BRANCH_LIMITS.label) } : {}),
        ...(typeof m.purpose === "string" && m.purpose ? { purpose: m.purpose.slice(0, BRANCH_LIMITS.purpose) } : {}),
        ...(BRANCH_ROLES.includes(m.role as BranchRole) ? { role: m.role as BranchRole } : {}),
        updatedAt: typeof m.updatedAt === "number" ? m.updatedAt : 0,
      }
    }
    return out
  } catch {
    return {}
  }
}

/** `null` clears a field; an omitted field stays. A record with nothing left is dropped. */
export function saveBranchMeta(
  projectId: string,
  id: string,
  patch: { label?: string | null; purpose?: string | null; role?: BranchRole },
  now: number,
  sqlite?: KvSqlite,
): BranchMeta | null {
  const all = loadBranchMeta(projectId, sqlite)
  const cur: BranchMeta = { ...(all[id] ?? { updatedAt: now }) }
  if (patch.label !== undefined) { if (patch.label) cur.label = patch.label; else delete cur.label }
  if (patch.purpose !== undefined) { if (patch.purpose) cur.purpose = patch.purpose; else delete cur.purpose }
  if (patch.role !== undefined) cur.role = patch.role
  cur.updatedAt = now
  const empty = !cur.label && !cur.purpose && !cur.role
  if (empty) delete all[id]
  else all[id] = cur
  setJson(branchMetaKey(projectId), { v: 1, meta: all } satisfies MetaState, sqlite)
  return empty ? null : cur
}

export function dropBranchMeta(projectId: string, id: string, sqlite?: KvSqlite): void {
  const all = loadBranchMeta(projectId, sqlite)
  if (!(id in all)) return
  delete all[id]
  setJson(branchMetaKey(projectId), { v: 1, meta: all } satisfies MetaState, sqlite)
}
