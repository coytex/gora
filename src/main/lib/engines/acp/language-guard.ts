/**
 * A reply in the wrong script. Kimi answered the owner in Chinese twice on
 * Nov 8 (a resumed session, then a fresh one with another prompt): the model
 * drifts after long tool runs. A cheap guard on what the owner sees: when the
 * text of a reply is mostly CJK while the owner writes Cyrillic or Latin, the
 * turn is stopped before that text reaches the chat and runs once more with an
 * explicit reminder (adapter.ts).
 */
import type { UIMessageChunk } from "../../claude/types"

const LETTER = /\p{L}/gu
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu
const CYRILLIC = /\p{Script=Cyrillic}/gu

/** Letters the share is measured over before a text part is let through. */
export const GUARD_MIN_LETTERS = 24
/** Above this share of CJK letters a text is "in Chinese". */
const CJK_SHARE = 0.5
/** A message of the owner counts as non-CJK writing below this share. */
const OWNER_CJK_SHARE = 0.2
const OWNER_MIN_LETTERS = 4

const count = (text: string, pattern: RegExp) => text.match(pattern)?.length ?? 0

/** Share of CJK among the letters of a text (0 for a text without letters). */
export function cjkShare(text: string): number {
  const letters = count(text, LETTER)
  return letters === 0 ? 0 : count(text, CJK) / letters
}

export const isMostlyCjk = (text: string) => cjkShare(text) > CJK_SHARE

/** A request names Chinese as something to produce ("переведи на китайский", "reply in Chinese"), not as a complaint. */
// i18n-ignore: pattern over the owner's own words (Russian, English), not interface text
const WANTS_CHINESE = /(?:^|[^\p{L}])(?:переведи|перевод|напиши|ответь|скажи|выведи|translate|write|reply|answer|say|give|use)(?![\p{L}])[^.?!\n]{0,60}(?:китайск|chinese|mandarin)|по-китайски|(?:^|[^\p{L}])(?:in|into)\s+(?:simplified\s+|traditional\s+)?chinese/iu
// i18n-ignore: pattern over the owner's own words (Russian, English), not interface text
const NEGATION = /(?:^|[^\p{L}])(?:не|зачем|почему|хватит|перестань|don'?t|stop|why|quit|never)(?![\p{L}])/iu

/**
 * The owner writes in a script that is not CJK: the guard may act. It does not when the owner
 * writes any CJK themselves, or their last message asks for Chinese (a translation, a reply in
 * Chinese): that text is wanted, not drift.
 */
export function ownerWritesNonCjk(recentOwnerText: string, lastOwnerMessage = ""): boolean {
  if (count(recentOwnerText, CJK) > 0) return false
  if (WANTS_CHINESE.test(lastOwnerMessage) && !NEGATION.test(lastOwnerMessage)) return false
  return count(recentOwnerText, LETTER) >= OWNER_MIN_LETTERS && cjkShare(recentOwnerText) < OWNER_CJK_SHARE
}

/** How the reminder names the owner's language: by script when it is Cyrillic, else by their own words. */
export function ownerLanguageHint(recentOwnerText: string): string {
  return count(recentOwnerText, CYRILLIC) > count(recentOwnerText, LETTER) / 2 ? "Russian (Cyrillic)" : "the language of the owner's messages"
}

/** The prompt of the second try. The tool work of the first one is done and must not be repeated. */
export function languageRetryPrompt(recentOwnerText: string, lastOwnerMessage: string): string {
  return [
    `[Gora] Your previous reply in this turn was written in Chinese by mistake. The owner writes in ${ownerLanguageHint(recentOwnerText)}.`,
    "Everything you already did in this turn stays done: do not repeat tool calls or actions.",
    "Answer the owner's last message again now, in the owner's language only, no Chinese.",
    `The owner's last message: ${lastOwnerMessage.trim().slice(0, 400)}`,
  ].join("\n")
}

type Chunk = UIMessageChunk & { id?: string; delta?: string }

/**
 * Holds the chunks from the start of a text part until its first sentence is
 * known to be in the owner's language, then lets them through. Everything
 * else passes at once while no text part is pending. `push` returns the
 * chunks to emit, or "wrong" when the text part is in Chinese; nothing of it
 * has been emitted then.
 */
export class ReplyLanguageGuard {
  private held: Chunk[] = []
  private text = ""
  private partId: string | null = null

  constructor(private readonly enabled: boolean) {}

  push(chunk: Chunk): Chunk[] | "wrong" {
    if (!this.enabled) return [chunk]
    if (this.partId === null) {
      if (chunk.type !== "text-start") return [chunk]
      this.partId = chunk.id ?? ""
      this.text = ""
      this.held = [chunk]
      return []
    }
    this.held.push(chunk)
    if (chunk.type === "text-delta" && chunk.id === this.partId) this.text += chunk.delta ?? ""
    const ended = chunk.type === "text-end" && chunk.id === this.partId
    if (count(this.text, LETTER) < GUARD_MIN_LETTERS && !ended) return []
    if (isMostlyCjk(this.text)) {
      this.reset()
      return "wrong"
    }
    const released = this.held
    this.reset()
    return released
  }

  /** The stream ended with a text part still undecided: judge what there is. */
  flush(): Chunk[] | "wrong" {
    if (!this.enabled || this.partId === null) return []
    if (isMostlyCjk(this.text)) {
      this.reset()
      return "wrong"
    }
    const released = this.held
    this.reset()
    return released
  }

  private reset() {
    this.held = []
    this.text = ""
    this.partId = null
  }
}

const textOf = (message: any): string =>
  (Array.isArray(message?.parts) ? message.parts : [])
    .filter((part: any) => part?.type === "text" && typeof part.text === "string")
    .map((part: any) => part.text)
    .join("\n")

/** What the owner wrote lately: their last three messages. */
export function recentOwnerText(messages: any[]): string {
  return messages.filter((m) => m?.role === "user").slice(-3).map(textOf).join("\n")
}

export function lastOwnerText(messages: any[]): string {
  return textOf([...messages].reverse().find((m) => m?.role === "user"))
}
