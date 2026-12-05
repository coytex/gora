/**
 * The server-side net under the composers: a raw secret in an owner message is
 * stored in the vault and replaced by {{secret:NAME}} BEFORE anything persists
 * or reaches a model. Idempotent: the same raw text yields the same rewrite
 * (same name, found by fingerprint), so a lost-ACK retry hashes identically.
 */
import { detectSecrets } from "../../../shared/secrets/detect"
import { canonicalizeTokens, formatToken } from "../../../shared/secrets/token"
import { eq } from "drizzle-orm"
import { getDatabase, subChats } from "../db"
import { projectIdForChat } from "../servers/scope"
import { findByFingerprint, setSecret, visibleSecrets, SecretError, type SecretScope } from "./store"
import { suggestName } from "../../../shared/secrets/detect"

export interface CapturedSecret {
  name: string
  scope: SecretScope
  last4: string
}

export interface CaptureResult {
  text: string
  /** Newly stored by this call (not the ones that already existed). */
  captured: CapturedSecret[]
}

export function captureInText(text: string, ctx: { chatId: string | null }): CaptureResult {
  const canonical = canonicalizeTokens(text)
  const detections = detectSecrets(canonical, { genericWhole: true })
  if (detections.length === 0) return { text: canonical, captured: [] }
  const projectId = ctx.chatId ? projectIdForChat(ctx.chatId) : null
  let taken: Set<string>
  try {
    taken = new Set(visibleSecrets(projectId).map(s => s.name))
  } catch {
    taken = new Set()
  }
  const captured: CapturedSecret[] = []
  let out = canonical
  for (const d of [...detections].reverse()) {
    let name: string
    try {
      const existing = findByFingerprint(d.value, projectId)
      if (existing) name = existing.name
      else {
        const pick = suggestName(d.kind, taken, d.suggestedName)
        const saved = setSecret({
          name: pick,
          value: d.value,
          scope: projectId ? "project" : "global",
          projectId,
          chatId: ctx.chatId,
          tool: "safety-net",
        })
        taken.add(pick)
        name = saved.name
        captured.unshift({ name: saved.name, scope: saved.scope, last4: saved.last4 })
      }
    } catch (error) {
      // Never let a value through because the vault failed: mask it instead.
      // Only the error class is logged: its message could in principle carry input.
      console.warn("[secrets] vault refused a captured value:", error instanceof SecretError ? error.code : "unexpected error")
      out = out.slice(0, d.start) + "[secret removed]" + out.slice(d.end)
      continue
    }
    out = out.slice(0, d.start) + formatToken(name) + out.slice(d.end)
  }
  return { text: out, captured }
}

export function capturedPart(captured: CapturedSecret[]): { type: "data-secret-captured"; data: { names: CapturedSecret[] } } | null {
  return captured.length ? { type: "data-secret-captured", data: { names: captured } } : null
}

function walkStrings(value: unknown, fn: (s: string) => string, depth = 0): unknown {
  if (typeof value === "string") return fn(value)
  if (depth > 20 || value === null || typeof value !== "object") return value
  if (Array.isArray(value)) return value.map(v => walkStrings(v, fn, depth + 1))
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = walkStrings(v, fn, depth + 1)
  return out
}

/**
 * The owner's answer to a question of the agent (AskUserQuestion, ACP questions) goes to the model outside
 * startEngineRun: same net, no notice part.
 */
export function captureInDecision<T extends { message?: string; updatedInput?: unknown }>(subChatId: string, decision: T): T {
  let chatId: string | null = null
  try {
    chatId = getDatabase().select({ chatId: subChats.chatId }).from(subChats).where(eq(subChats.id, subChatId)).get()?.chatId ?? null
  } catch { /* unknown chat: globals only */ }
  const apply = (s: string) => captureInText(s, { chatId }).text
  return {
    ...decision,
    ...(typeof decision.message === "string" ? { message: apply(decision.message) } : {}),
    ...(decision.updatedInput !== undefined ? { updatedInput: walkStrings(decision.updatedInput, apply) } : {}),
  }
}
