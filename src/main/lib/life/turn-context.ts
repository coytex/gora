/**
 * The per-turn time/device context of a hub turn (see `formatTurnContextBlock`).
 * Built fresh for every turn and prepended to the user message, so a resumed
 * session never takes an earlier turn's time as "now".
 */
import { desc, isNotNull } from "drizzle-orm"
import { formatTurnContextBlock, isVoiceTurn, VOICE_REPLY_BLOCK, VOICE_REPLY_REMINDER, type DeviceContext } from "../../../shared/device-context"
import { noteVoiceTurn } from "../voice/voice-turns"
import { withHubRuntimeIdentity, wrapUserPrompt } from "./hub-role"
import { getDatabase, getSqlite, reminders } from "../db"
import { pronunciationTurnBlock } from "../voice/pronunciation-context"
import { rememberOwnerLocation } from "./owner-location"
import { setOwnerZoneProvider } from "./zoned-dates"

let lastDeviceTimeZone: string | null = null

/** The owner's zone only where Gora really knows it: the latest phone zone or a reminder's zone (never the server's own). */
export function knownOwnerTimeZone(deviceContext?: DeviceContext | null): string | null {
  if (deviceContext?.timeZone) {
    lastDeviceTimeZone = deviceContext.timeZone
    return deviceContext.timeZone
  }
  if (lastDeviceTimeZone) return lastDeviceTimeZone
  try {
    const row = getDatabase()
      .select({ timeZone: reminders.timeZone })
      .from(reminders)
      .where(isNotNull(reminders.timeZone))
      .orderBy(desc(reminders.updatedAt))
      .limit(1)
      .get()
    if (row?.timeZone) return row.timeZone
  } catch {
    // No database (tests, early startup): not known.
  }
  return null
}

/** The owner's zone when a turn carries none: the latest phone zone, a reminder's zone, the server TZ. */
export function ownerTimeZone(deviceContext?: DeviceContext | null): string | null {
  const known = knownOwnerTimeZone(deviceContext)
  if (known) return known
  return process.env.TZ || Intl.DateTimeFormat().resolvedOptions().timeZone || null
}

export function buildHubTurnContext(deviceContext?: DeviceContext | null, now: Date = new Date(), subChatId?: string | null): string {
  rememberOwnerLocation(deviceContext?.location)
  const block = formatTurnContextBlock({ now, deviceContext, fallbackTimeZone: ownerTimeZone(deviceContext) })
  const practice = pronunciationTurnBlock(deviceContext, getSqlite, subChatId)
  return practice ? `${block}\n\n${practice}` : block
}

/**
 * The model-facing prompt of one turn. Hub: identity + this turn's context
 * block before the request (+ the voice reminder after it). Other chats: only
 * the voice rules, when the reply will be heard. Also marks the sub-chat's
 * voice turn so the persisted reply gets the overflow guard.
 */
export function prepareTurnPrompt(prompt: string, input: TurnPromptInput): string
export function prepareTurnPrompt(prompt: AsyncIterable<any>, input: TurnPromptInput): AsyncIterable<any>
export function prepareTurnPrompt(prompt: string | AsyncIterable<any>, input: TurnPromptInput): string | AsyncIterable<any>
export function prepareTurnPrompt(prompt: string | AsyncIterable<any>, input: TurnPromptInput): string | AsyncIterable<any> {
  const voice = isVoiceTurn(input.deviceContext)
  noteVoiceTurn(input.subChatId, voice)
  if (input.hub) {
    const context = buildHubTurnContext(input.deviceContext, input.now, input.subChatId)
    const extra = input.extra?.trim()
    return withHubRuntimeIdentity(prompt, extra ? `${context}\n\n${extra}` : context, voice ? VOICE_REPLY_REMINDER : undefined)
  }
  return voice ? wrapUserPrompt(prompt, `${VOICE_REPLY_BLOCK}\n\n`, `\n\n${VOICE_REPLY_REMINDER}`) : prompt
}

/** For engines that rebuild messages each turn: text before/after the latest user message (null = none). */
export function turnMessageWrap(input: TurnPromptInput): { before: string; after: string } | null {
  const voice = isVoiceTurn(input.deviceContext)
  noteVoiceTurn(input.subChatId, voice)
  const after = voice ? VOICE_REPLY_REMINDER : ""
  if (input.hub) return { before: buildHubTurnContext(input.deviceContext, input.now, input.subChatId), after }
  return voice ? { before: VOICE_REPLY_BLOCK, after } : null
}

export interface TurnPromptInput {
  deviceContext?: DeviceContext | null
  subChatId?: string | null
  hub: boolean
  now?: Date
  /**
   * Hub only: host context for a running agent session, after the turn's
   * context block and before the request (ACP engines: the personality and
   * the hub context the session has not been told yet; see hub-acp-turn-state).
   */
  extra?: string | null
}

/** Test hook. */
export function resetTurnContextZoneForTests(): void {
  lastDeviceTimeZone = null
}

// Searches and daily pages count the owner's days in the owner's zone.
setOwnerZoneProvider(() => ownerTimeZone())
