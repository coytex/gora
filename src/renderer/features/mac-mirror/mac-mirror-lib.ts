/**
 * «Зеркало Mac»: small decisions of the cards and the badge, kept out of the components so they can be tested. Keys and
 * numbers only; the pack (chat.macMirror.*) words them.
 */
import { toolResultObjects } from "../../../shared/agent-toolsets"
import type { MacApplyConflict, MacApplyView, MacWaitReason, MirrorRequestView, RefusedReason } from "../../../shared/mac-mirror"

export type MirrorTone = "muted" | "normal" | "alert"

/** The one line that says where the apply to the Mac stands (key, params, how loud). */
export function applyHeadline(view: Pick<MacApplyView, "state" | "done" | "conflicts" | "waitReason" | "message">): { key: string; params?: Record<string, number>; tone: MirrorTone } {
  switch (view.state) {
    case "applying":
      return { key: "chat.macMirror.apply.applying", tone: "muted" }
    case "waiting":
      return { key: waitKey(view.waitReason), tone: "muted" }
    case "conflict":
      return { key: "chat.macMirror.apply.conflict", params: { count: view.conflicts.length }, tone: "alert" }
    case "undone":
      return { key: "chat.macMirror.apply.undone", tone: "muted" }
    case "failed":
      return { key: view.message === "private-project" ? "chat.macMirror.apply.privateProject" : view.message === "mac-outdated" ? "chat.macMirror.apply.macOutdated" : view.message === "incomplete" ? "chat.macMirror.apply.incomplete" : "chat.macMirror.apply.failed", tone: "alert" }
    default:
      return view.done > 0 ? { key: "chat.macMirror.apply.applied", params: { done: view.done }, tone: "normal" } : { key: "chat.macMirror.apply.appliedNone", tone: "muted" }
  }
}

export function waitKey(reason: MacWaitReason | null): string {
  if (reason === "no-access") return "chat.macMirror.apply.waitNoAccess"
  if (reason === "stopped") return "chat.macMirror.apply.waitStopped"
  return "chat.macMirror.apply.waitOffline"
}

export function conflictLine(conflict: Pick<MacApplyConflict, "kind" | "path">): { key: string; params: { path: string } } {
  const key = conflict.kind === "exists-on-mac" ? "existsOnMac" : conflict.kind === "missing-on-mac" ? "missingOnMac" : "changedOnMac"
  return { key: `chat.macMirror.apply.${key}`, params: { path: conflict.path } }
}

const REFUSED_KEYS: Record<RefusedReason, string> = {
  secret: "refusedSecret",
  outside: "refusedOutside",
  internal: "refusedInternal",
  symlink: "refusedSymlink",
  special: "refusedSpecial",
  "too-large": "refusedTooLarge",
  autorun: "refusedAutorun",
  "not-copied": "refusedNotCopied",
}
export const refusedKey = (reason: RefusedReason): string => `chat.macMirror.apply.${REFUSED_KEYS[reason]}`

/** What the waiting apply can offer: access to the folder when it is missing, otherwise «Продолжить». */
export function waitingAction(reason: MacWaitReason | null): "grant" | "retry" {
  return reason === "no-access" ? "grant" : "retry"
}

export type RequestPhase = "scanning" | "ready" | "working" | "done" | "declined" | "failed"

export function requestPhase(view: Pick<MirrorRequestView, "status" | "scan">): RequestPhase {
  switch (view.status) {
    case "working":
      return "working"
    case "done":
      return "done"
    case "declined":
      return "declined"
    case "failed":
      return "failed"
    default:
      return view.scan ? "ready" : "scanning"
  }
}

/** How many secret-like names the card lists before «и ещё N». */
export const SECRETS_SHOWN = 20

/**
 * The request id in the answer of a `project_manager` call with `action: "mirror_mac_folder"` (null for any other call).
 * The answer is read through every engine's wrapping (plain object, JSON text, MCP content).
 */
export function mirrorRequestIdOf(input: unknown, output: unknown): string | null {
  const args = input && typeof input === "object" ? (input as { action?: unknown }) : null
  if (args?.action !== "mirror_mac_folder") return null
  for (const value of toolResultObjects(output)) {
    if (typeof value.requestId === "string" && value.requestId) return value.requestId
  }
  return null
}
