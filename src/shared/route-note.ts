/**
 * The note a turn carries when the server ran it somewhere other than what the client asked for (the usage-limit fallback, the chat's
 * own choice, Settings → Модели). The server stores it as `metadata.route` of the user message and returns it from `runs.start`
 * (`resolved.routeNote`); every client formats it itself, in its own language.
 */
export type RouteNoteKind = "limit" | "chat" | "purpose" | "default" | "builtin"
export type RouteNoteEnd = { provider: string; model: string | null; label?: string }
export type RouteNoteData = { kind: RouteNoteKind; asked: RouteNoteEnd; ran: RouteNoteEnd; note?: string }

const KINDS: readonly string[] = ["limit", "chat", "purpose", "default", "builtin"]

function parseEnd(value: unknown): RouteNoteEnd | null {
  if (!value || typeof value !== "object") return null
  const { provider, model, label } = value as Record<string, unknown>
  if (typeof provider !== "string" || !provider) return null
  return { provider, model: typeof model === "string" && model ? model : null, ...(typeof label === "string" && label ? { label } : {}) }
}

/** A stored or returned note, validated; null when it is absent or malformed (nothing is shown). */
export function parseRouteNote(value: unknown): RouteNoteData | null {
  if (!value || typeof value !== "object") return null
  const { kind, asked, ran, note } = value as Record<string, unknown>
  const from = parseEnd(asked)
  const to = parseEnd(ran)
  if (typeof kind !== "string" || !KINDS.includes(kind) || !from || !to) return null
  return { kind: kind as RouteNoteKind, asked: from, ran: to, ...(typeof note === "string" && note ? { note } : {}) }
}

const endText = (end: RouteNoteEnd): string => `${end.label ?? end.provider}${end.model ? ` · ${end.model}` : ""}`

/** The i18n key and parameters of a note's line («Claude в лимите — ход выполнил Kimi»). */
export function routeNoteLine(note: RouteNoteData): { key: string; params: { asked: string; ran: string } } {
  return { key: `chat.routeNote.${note.kind}`, params: { asked: note.asked.label ?? note.asked.provider, ran: endText(note.ran) } }
}
