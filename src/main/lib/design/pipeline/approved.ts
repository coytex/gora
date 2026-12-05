/**
 * Which screens the owner has approved. The approval is of the whole ux stage (a hash), but it also remembers each file's own hash
 * (approvalSchema.files), so after one screen is edited the others still read as approved and the edited one reads «changed».
 */
import { designFilePath, sha256Hex, type DesignApprovals } from "../../../../shared/design"
import { stageStates } from "../approval"
import type { LoadedDesign } from "../store"

/** approved: as the owner approved it. changed: edited since (or approved before per-file hashes existed and the stage moved on). unapproved: never approved. */
export type ScreenApproval = "approved" | "changed" | "unapproved"

export function screenApprovals(loaded: Pick<LoadedDesign, "files" | "screens">, approvals: DesignApprovals): Map<string, ScreenApproval> {
  const out = new Map<string, ScreenApproval>()
  const stage = stageStates(loaded, approvals).ux
  const recorded = approvals.ux?.files
  const hashOf = new Map(loaded.files.map((f) => [f.path.replace(/^\.?\/+/, "").replace(/^\.gora\/design\//, ""), sha256Hex(f.content)]))
  for (const s of loaded.screens) {
    if (stage.status === "approved") { out.set(s.key, "approved"); continue }
    if (!approvals.ux) { out.set(s.key, "unapproved"); continue }
    const path = designFilePath(s.key)
    if (!recorded || !path) { out.set(s.key, "changed"); continue }
    const was = recorded[path]
    out.set(s.key, was === undefined ? "unapproved" : was === hashOf.get(path) ? "approved" : "changed")
  }
  return out
}
