/**
 * The first line of a prompt that came from Telegram (written by authorHeader in src/main/lib/telegram/bot.ts):
 *   [Telegram · private chat · from Anna (owner, id 1)]
 *   [Telegram · group «Team» (several people write here: address each by name) · from Eve (member, id 7)]
 * It is for the model. The UI hides it and shows a small badge instead; the stored text is never changed.
 * The numeric id is parsed only to be skipped: it is never returned.
 */
export interface TelegramOrigin {
  chatType: "private" | "group"
  /** Group title; empty for a private chat. */
  chatTitle: string
  sender: string
  role: string
}

const HEADER = /^\[Telegram · (?:(private chat)|group «([^»]*)»(?: \([^)]*\))?) · from (.+) \(([a-z]+), id -?\d+\)\]$/

/** Splits a leading Telegram header off a message; text without one comes back as it is. */
export function splitTelegramHeader(text: string): { origin: TelegramOrigin | null; body: string } {
  if (!text.startsWith("[Telegram")) return { origin: null, body: text }
  const newline = text.indexOf("\n")
  const first = newline === -1 ? text : text.slice(0, newline)
  const match = HEADER.exec(first)
  if (!match) return { origin: null, body: text }
  return {
    origin: { chatType: match[1] ? "private" : "group", chatTitle: match[2] ?? "", sender: match[3]!.trim(), role: match[4]! },
    body: newline === -1 ? "" : text.slice(newline + 1).replace(/^\n+/, ""),
  }
}
