/**
 * The channel-independent guards over the model's answer and its cost: link vetting, the fixed hand-over
 * acknowledgement, and the hourly model-call caps. Both channels run the same code, so the same guarantees hold.
 */
import { localeFromTag } from "../../../../shared/i18n"
import type { AgentAnswer } from "./prompt"
import type { BusinessSettings } from "./settings"
import { bizTexts } from "./texts"

export const MINUTE = 60_000
export const HOUR = 60 * MINUTE
export const DAY = 24 * HOUR
export const MODEL_CALLS_PER_HOUR_CONNECTION = 60
export const MODEL_CALLS_PER_HOUR_TOTAL = 200

// i18n-ignore: patterns over model output (links and bare domains), not interface text
const LINK = /\b(?:https?:\/\/|www\.)[^\s<>"')\]]+|\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|ru|org|net|io|me|ly|app|dev|xyz|top|info|biz|co|ua|by|kz|su|рф|shop|store|site|online|link|page|cc|tk|ml|ga|cf|gq)\b(?:\/[^\s<>"')\]]*)?/gi

/** Does the reply contain a link or domain that the owner's own text does not contain? */
export function hasForeignLink(reply: string, allowedText: string): boolean {
  const plain = (value: string) => value.toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/[.,;:!?»"']+$/, "").replace(/\/$/, "")
  const allowed = allowedText.toLowerCase().replace(/https?:\/\//g, "").replace(/www\./g, "")
  return (reply.match(LINK) ?? []).some((link) => !allowed.includes(plain(link)))
}

export const oneLine = (text: string, max: number): string => text.replace(/\s+/g, " ").trim().slice(0, max)

/**
 * The code's own rules over the model's answer, whatever the model was talked into: a hand-over sends only the fixed
 * acknowledgement (never the model's words), and a reply with a link that is not in the owner's instruction or
 * knowledge text is not sent, the customer gets the acknowledgement and the owner a hand-over card.
 */
export function vetAnswer(answer: AgentAnswer, settings: Pick<BusinessSettings, "knowledge" | "instruction">, language: string | undefined): AgentAnswer {
  if (!answer.reply) return answer
  const ack = bizTexts(localeFromTag(language))("ack")
  if (answer.handover) return { ...answer, reply: ack }
  if (hasForeignLink(answer.reply, `${settings.knowledge}\n${settings.instruction}`)) return { ...answer, reply: ack, handover: true, flaw: "link" }
  return answer
}

/** A model call may start only under the hourly cap of one connection and of the whole service. */
export class ModelCallCap {
  private readonly calls = new Map<string, number[]>()
  constructor(private readonly now: () => number) {}
  take(connectionId: string): boolean {
    const now = this.now()
    const recent = (key: string) => (this.calls.get(key) ?? []).filter((at) => now - at < HOUR)
    const mine = recent(connectionId)
    const all = recent("*")
    if (mine.length >= MODEL_CALLS_PER_HOUR_CONNECTION || all.length >= MODEL_CALLS_PER_HOUR_TOTAL) return false
    this.calls.set(connectionId, [...mine, now])
    this.calls.set("*", [...all, now])
    return true
  }
}
