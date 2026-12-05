/**
 * Why a project task (or a chat) wants the owner's attention, as one short
 * line in the owner's language. Shared by the main process (API `attention` field, read by the
 * desktop renderer and the mobile app) and the renderer, so every surface —
 * task list, chat header, sidebar tooltip — says the same thing.
 */
import { translateRu } from "./i18n/default-translate"
import type { Translate } from "./i18n"

export type TaskAttentionKind = "failed" | "stalled" | "needs_input"

export interface TaskAttention {
  kind: TaskAttentionKind
  /** One line, lower-case, in the owner's language, e.g. "error: model unavailable". */
  reason: string
  /** Epoch ms the state began (best evidence available). */
  since: number
  /** One-line error of the failing run or the task (failed only). */
  error: string | null
  /** The failure is a model that the provider no longer offers. */
  modelUnavailable: boolean
}

/** The lower-case reason lines, in the interface language. */
export function attentionReasons(t: Translate = translateRu) {
  return {
    modelUnavailable: t("shared.attention.reason.modelUnavailable"),
    failed: t("shared.attention.reason.failed"),
    waitingForOwner: t("shared.attention.reason.waitingForOwner"),
  }
}

const LABEL_KEYS: Record<TaskAttentionKind, string> = { failed: "failed", stalled: "stalled", needs_input: "needsInput" }
/** Short state label for the task list / header. */
export function attentionLabel(kind: TaskAttentionKind, t: Translate = translateRu): string {
  return t(`shared.attention.label.${LABEL_KEYS[kind]}`)
}

const MODEL_UNAVAILABLE = [
  /\bmodel\b[^\n]{0,200}?\b(?:is not available|not available|unavailable|is not supported|not supported|does not exist|not found|no longer available)\b/i,
  /\bunknown model\b/i,
  /\bmodel_not_found\b/i,
  /модель[^\n]{0,80}?недоступна/i, // i18n-ignore: matches Russian error text
]

export function isModelUnavailableError(text: string | null | undefined): boolean {
  if (!text) return false
  return MODEL_UNAVAILABLE.some((pattern) => pattern.test(text))
}

/** First non-empty line, whitespace-collapsed, capped. */
export function firstLine(text: string | null | undefined, max = 160): string {
  if (!text) return ""
  const line = text.split(/\r?\n/).map((part) => part.trim()).find(Boolean) ?? ""
  const collapsed = line.replace(/\s+/g, " ")
  return collapsed.length > max ? `${collapsed.slice(0, max - 1)}…` : collapsed
}

/** "no activity for 60 min" (minutes, at least 1). */
export function stalledReason(idleMs: number, t: Translate = translateRu): string {
  return t("shared.attention.reason.stalled", { minutes: Math.max(1, Math.round(idleMs / 60_000)) })
}

export interface TaskAttentionInput {
  status: string
  /** Error of the failing run, else the task's lastError. */
  error?: string | null
  lastActivityAt?: number | null
  updatedAt: number
  finishedAt?: number | null
}

/** null when the task needs nothing from the owner (running, queued, final). */
export function taskAttention(input: TaskAttentionInput, now = Date.now(), t: Translate = translateRu): TaskAttention | null {
  const reasons = attentionReasons(t)
  switch (input.status) {
    case "failed": {
      const modelUnavailable = isModelUnavailableError(input.error)
      const error = firstLine(input.error) || null
      return {
        kind: "failed",
        reason: modelUnavailable
          ? reasons.modelUnavailable
          : error ? `${reasons.failed}: ${error}` : reasons.failed,
        since: input.finishedAt ?? input.updatedAt,
        error,
        modelUnavailable,
      }
    }
    case "stalled": {
      const since = input.lastActivityAt ?? input.updatedAt
      return { kind: "stalled", reason: stalledReason(now - since, t), since, error: null, modelUnavailable: false }
    }
    case "needs_input":
      return {
        kind: "needs_input",
        reason: reasons.waitingForOwner,
        since: input.updatedAt,
        error: null,
        modelUnavailable: false,
      }
    default:
      return null
  }
}

/** "Error: model unavailable" — the reason as a sentence-start label. */
export function capitalizeReason(reason: string): string {
  return reason ? reason[0].toLocaleUpperCase() + reason.slice(1) : reason
}
