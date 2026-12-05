import type { UIMessageChunk } from "../claude/types"
import {
  isVerifiedPrivateAttestation,
  type PrivateExecutionAttestation,
} from "../private-execution/attestation"
export interface PrivateDisclosureAdmission {
  runId: string
  providerId: string
  mode: "claude-no-session-persistence" | "codex-exec-ephemeral"
  /** Opaque retained evidence reference for an actual no-session-log canary. */
  proofId: string
  redactsGoraPersistence: true
  attestation: PrivateExecutionAttestation
}
const admissions = new Map<string, PrivateDisclosureAdmission>()
/** Trusted engine composition only, BEFORE the provider turn starts. No
 * renderer, tool or device API exposes this. Ordinary durable turns retain
 * their normal session behavior and are never automatically upgraded. */
export function admitPrivateDisclosureExecution(
  admission: PrivateDisclosureAdmission,
): () => void {
  if (
    !admission.runId ||
    !admission.providerId ||
    !admission.proofId ||
    admission.redactsGoraPersistence !== true ||
    !isVerifiedPrivateAttestation(admission.attestation) ||
    admission.attestation.providerId !== admission.providerId ||
    admission.attestation.mode !== admission.mode ||
    admission.attestation.proofId !== admission.proofId ||
    !["claude-no-session-persistence", "codex-exec-ephemeral"].includes(
      admission.mode,
    )
  )
    throw new Error("PRIVATE_DISCLOSURE_UNSUPPORTED")
  const bound = Object.freeze({ ...admission })
  admissions.set(admission.runId, bound)
  return () => {
    if (admissions.get(admission.runId) === bound)
      admissions.delete(admission.runId)
  }
}
export function privateDisclosureExecutionAdmitted(
  runId: string,
  providerId: string,
): boolean {
  return admissions.get(runId)?.providerId === providerId
}
export function endPrivateDisclosureExecution(runId: string): void {
  admissions.delete(runId)
}
export const isPrivateDisclosureToolName = (name: string) =>
  name === "vault_disclosed_read" || name.endsWith("__vault_disclosed_read")
export const PRIVATE_DISCLOSURE_REDACTED = Object.freeze({
  privateDisclosureRedacted: true,
  notice:
    "Exact approved private bytes were sent only to the admitted ephemeral provider context; they are excluded from Gora history and replay.",
})
/** Apply at the common event sink BEFORE either persistence or fanout. Tool
 * output contains the actual bytes solely on the provider side of this bound.
 * Native provider session persistence must independently be disabled/proved. */
export function createPrivateToolResultRedactor() {
  const calls = new Set<string>()
  return (chunk: UIMessageChunk): UIMessageChunk => {
    if (
      (chunk.type === "tool-input-start" ||
        chunk.type === "tool-input-available") &&
      isPrivateDisclosureToolName(chunk.toolName)
    )
      calls.add(chunk.toolCallId)
    if (chunk.type === "tool-output-available" && calls.has(chunk.toolCallId))
      return { ...chunk, output: PRIVATE_DISCLOSURE_REDACTED }
    if (chunk.type === "tool-output-error" && calls.has(chunk.toolCallId))
      return {
        ...chunk,
        errorText: "Private disclosure tool failed; details withheld",
      }
    return chunk
  }
}
/** Engine transcript writers use this before saving AI SDK / Claude messages.
 * It removes only tool payloads; owner-requested generated outputs are retained.
 */
export function redactPrivateDisclosureMessages<T>(messages: T): T {
  const privateCalls = new Set<string>()
  function visit(value: unknown, collect: boolean): unknown {
    if (Array.isArray(value)) return value.map((v) => visit(v, collect))
    if (!value || typeof value !== "object") return value
    const item = value as Record<string, unknown>,
      toolName = String(item.toolName ?? item.name ?? "")
    const isPrivate =
      isPrivateDisclosureToolName(toolName) ||
      String(item.type ?? "").endsWith("vault_disclosed_read")
    const callId = item.toolCallId ?? item.tool_use_id ?? item.id
    if (collect) {
      if (isPrivate && typeof callId === "string") privateCalls.add(callId)
      for (const child of Object.values(item)) visit(child, true)
      return value
    }
    if (
      isPrivate ||
      (typeof callId === "string" &&
        privateCalls.has(callId) &&
        ["tool_result", "tool-result", "tool-output-available"].includes(
          String(item.type),
        ))
    ) {
      const safe = { ...item }
      for (const key of [
        "output",
        "result",
        "content",
        "errorText",
        "outputText",
      ])
        if (key in safe) safe[key] = PRIVATE_DISCLOSURE_REDACTED
      return safe
    }
    return Object.fromEntries(
      Object.entries(item).map(([key, v]) => [key, visit(v, false)]),
    )
  }
  visit(messages, true)
  return visit(messages, false) as T
}
