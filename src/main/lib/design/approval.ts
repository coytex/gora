/**
 * Approval by content hash. The owner approves a stage (brand = brand.json + components, ux = screens + journeys); the profile
 * stores `{stage, hash, at}`. Whatever the files say now is hashed again on every read: any edit after approval, even a space,
 * gives another hash and the stage reads «предложено» (proposed). Agents have no way to call `approveStage`: it is used only by
 * the owner's tRPC procedure (trpc/routers/design.ts).
 */
import {
  approvalStatus, APPROVAL_STAGES, sha256Hex, stageContentHash, stageOfPath, type ApprovalStage, type DesignApprovals,
} from "../../../shared/design"
import type { KvSqlite } from "../db/kv"
import { clearApproval, loadApprovals, saveApproval } from "./profile-store"
import type { LoadedDesign } from "./store"

export interface StageState {
  stage: ApprovalStage
  status: "approved" | "proposed"
  /** The hash of what the files say now. */
  hash: string
  /** Files of the stage that were read. */
  files: number
  /** When the owner approved the content that is there now; absent when proposed. */
  approvedAt?: number
  /** An approval exists but the content changed since. */
  changedSinceApproval: boolean
}

export const stageFiles = (loaded: Pick<LoadedDesign, "files">, stage: ApprovalStage) => loaded.files.filter((f) => stageOfPath(f.path) === stage)

export function stageStates(loaded: Pick<LoadedDesign, "files">, approvals: DesignApprovals): Record<ApprovalStage, StageState> {
  const out = {} as Record<ApprovalStage, StageState>
  for (const stage of APPROVAL_STAGES) {
    const hash = stageContentHash(stage, loaded.files)
    const status = approvalStatus(approvals, stage, hash)
    out[stage] = {
      stage, status, hash, files: stageFiles(loaded, stage).length,
      ...(status === "approved" && approvals[stage] ? { approvedAt: approvals[stage]!.at } : {}),
      changedSinceApproval: status === "proposed" && !!approvals[stage],
    }
  }
  return out
}

export type ApproveResult = { ok: true; approvals: DesignApprovals; hash: string } | { ok: false; error: string }

/** Record the owner's approval of the stage as it is now. Refused for an empty stage or while a file of it is invalid. */
export function approveStage(projectId: string, stage: ApprovalStage, loaded: LoadedDesign, now: number, sqlite?: KvSqlite): ApproveResult {
  if (stageFiles(loaded, stage).length === 0) return { ok: false, error: "There is nothing to approve in this stage yet" }
  const bad = loaded.gaps.filter((g) => stageOfPath(g.path) === stage)
  if (bad.length > 0) return { ok: false, error: `Fix the invalid files first: ${bad.slice(0, 5).map((g) => `${g.path}${g.line ? `:${g.line}` : ""}`).join(", ")}` }
  const hash = stageContentHash(stage, loaded.files)
  // the ux stage also remembers each file's own hash: after a later edit of one screen the others still read as approved
  const files = stage === "ux" ? Object.fromEntries(stageFiles(loaded, stage).map((f) => [f.path.replace(/^\.?\/+/, "").replace(/^\.gora\/design\//, ""), sha256Hex(f.content)])) : undefined
  return { ok: true, hash, approvals: saveApproval(projectId, stage, hash, now, sqlite, files) }
}

/** Take the approval back: the stage reads «предложено» again. Touches no file. */
export const revokeStage = (projectId: string, stage: ApprovalStage, sqlite?: KvSqlite): DesignApprovals => clearApproval(projectId, stage, sqlite)

export { loadApprovals }
