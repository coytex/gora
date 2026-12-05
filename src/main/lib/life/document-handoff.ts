import { isContextExcluded, isRunErrorNote } from "../../../shared/chat-context"

/** Text-only source data for a fresh provider; never include tool payloads or metadata. */
export function documentConversationExcerpt(serialized: string | null): string {
  let messages: unknown
  try { messages = JSON.parse(serialized ?? "[]") } catch { return "" }
  if (!Array.isArray(messages)) return ""
  const rows: Array<{role:string;text:string}> = []
  let budget = 12000
  for (let i = messages.length - 1; i >= 0 && rows.length < 24 && budget > 0; i--) {
    const message = messages[i]
    if (!message || (message.role !== "user" && message.role !== "assistant")) continue
    // The owner took it out of the context (chat-history)
    if (isContextExcluded(message) || isRunErrorNote(message)) continue
    const parts = Array.isArray(message.parts) ? message.parts : Array.isArray(message.content) ? message.content : []
    const text = typeof message.content === "string" ? message.content : parts
      .filter((part: any) => part?.type === "text" && typeof part.text === "string")
      .map((part: any) => part.text).join("\n")
    if (!text) continue
    const excerpt = text.slice(-Math.min(budget, 4000))
    // Budget serialized bytes too: escaped control characters can expand sixfold.
    const row = {role:message.role,text:excerpt}
    const cost = JSON.stringify(row).length
    if (cost > budget) continue
    rows.unshift(row); budget -= cost
  }
  return rows.length ? JSON.stringify(rows) : ""
}
