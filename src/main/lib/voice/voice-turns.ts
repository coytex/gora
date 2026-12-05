/**
 * Which sub-chats are in a voice turn right now, so the persisted reply gets
 * the overflow guard (`guardVoiceReply`) whatever engine wrote it. Every
 * engine persists through `appendSubChatMessages`; the turn's start marks
 * the sub-chat (`noteVoiceTurn`), a text turn clears it.
 */
import { guardVoiceReply } from "../../../shared/device-context"

const VOICE_TURN_TTL_MS = 60 * 60_000
const voiceTurns = new Map<string, number>()

export function noteVoiceTurn(subChatId: string | null | undefined, voice: boolean, now = Date.now()): void {
  if (!subChatId) return
  if (voice) voiceTurns.set(subChatId, now)
  else voiceTurns.delete(subChatId)
}

export function isVoiceSubChat(subChatId: string, now = Date.now()): boolean {
  const at = voiceTurns.get(subChatId)
  if (at === undefined) return false
  if (now - at > VOICE_TURN_TTL_MS) {
    voiceTurns.delete(subChatId)
    return false
  }
  return true
}

/** The assistant message with its final text part guarded; anything else unchanged. */
export function guardVoiceAssistantMessage<T>(message: T): T {
  const candidate = message as { role?: unknown; parts?: Array<{ type?: unknown; text?: unknown }> }
  if (candidate?.role !== "assistant" || !Array.isArray(candidate.parts)) return message
  let last = -1
  candidate.parts.forEach((part, i) => { if (part?.type === "text" && typeof part.text === "string" && part.text.trim()) last = i })
  if (last < 0) return message
  const part = candidate.parts[last]!
  const guarded = guardVoiceReply(part.text as string)
  if (guarded === part.text) return message
  const parts = candidate.parts.map((p, i) => (i === last ? { ...p, text: guarded } : p))
  return { ...(message as object), parts } as T
}

export function resetVoiceTurnsForTests(): void {
  voiceTurns.clear()
}
