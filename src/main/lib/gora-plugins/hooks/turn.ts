/** Small pieces an engine adapter needs around the hook session of a turn. */
import type { ModelMessage } from "ai"

/** `text` added after the last user message of a model history (a hook's added context). */
export function withPromptContext(history: ModelMessage[], text: string): ModelMessage[] {
  if (!text.trim()) return history
  const at = history.map((message) => message.role).lastIndexOf("user")
  if (at < 0) return history
  const message = history[at] as Extract<ModelMessage, { role: "user" }>
  const content = typeof message.content === "string" ? `${message.content}\n\n${text}` : [...message.content, { type: "text" as const, text: `\n\n${text}` }]
  return history.map((item, index) => (index === at ? { ...message, content } : item))
}

/** A complete quiet text part for the chat stream (hook notices). */
export function quietNoticeChunks(text: string): Array<Record<string, unknown>> {
  const id = `hook-${crypto.randomUUID()}`
  return [{ type: "text-start", id }, { type: "text-delta", id, delta: `\n\n_${text}_\n\n` }, { type: "text-end", id }]
}
