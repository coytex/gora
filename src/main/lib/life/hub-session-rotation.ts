/**
 * When the Home chat's agent session is started over.
 *
 * An ACP agent (Kimi, Codex, Cursor, …) keeps one session per chat and
 * re-reads all of it on every turn. The Home chat lives for months, so its
 * session only grows: on 8 Nov 2026 it held about 162k tokens, and after a
 * pause (the provider's prompt cache cold) a one-word greeting took 22–31 s.
 * Past a size threshold the next turn starts a fresh session. The hub system
 * prompt then goes out again in full (personality, today digest, memory
 * recall — a fresh ACP session reads it), followed by the last exchanges of
 * the chat, so the conversation continues. The owner's transcript is not
 * touched; only the agent's working context starts over.
 *
 * The size is estimated from the chat's transcript — the answers this session
 * produced and the requests they answered — because ACP agents do not report
 * token usage to Gora. Measured on that Home chat: 407k transcript characters
 * for the 162k-token session, about 2.5 characters per token.
 */

/** Transcript characters of one agent session past which it is started over (about 60k tokens). */
export const HUB_SESSION_ROTATE_CHARS = 150_000
/** The exchanges carried into the fresh session: how many, and how much of each. */
const CARRY_EXCHANGES = 6
const CARRY_USER_CHARS = 600
const CARRY_ASSISTANT_CHARS = 900
const CARRY_TOTAL_CHARS = 6_000

interface StoredMessage {
  role?: unknown
  parts?: unknown
  metadata?: { provider?: unknown; sessionId?: unknown } | null
}

const length = (value: unknown): number => {
  if (value == null) return 0
  if (typeof value === "string") return value.length
  try {
    return JSON.stringify(value)?.length ?? 0
  } catch {
    return 0
  }
}

/** What a stored message adds to an agent session: text, reasoning, tool calls with their results, inlined files. Image bytes are not text. */
function messageChars(message: StoredMessage): number {
  if (!Array.isArray(message.parts)) return 0
  let total = 0
  for (const part of message.parts as Array<Record<string, unknown>>) {
    const type = typeof part?.type === "string" ? part.type : ""
    if (type === "text" || type === "reasoning") total += length(part.text)
    else if (type === "file-content") total += length(part.content)
    else if (type.startsWith("tool-") || type === "dynamic-tool") total += length(part.input) + length(part.output) + length(part.errorText)
  }
  return total
}

function visibleText(message: StoredMessage): string {
  if (!Array.isArray(message.parts)) return ""
  return (message.parts as Array<Record<string, unknown>>)
    .filter((part) => part?.type === "text" && typeof part.text === "string")
    .map((part) => (part.text as string).trim())
    .filter(Boolean)
    .join("\n")
}

const sessionOf = (message: StoredMessage, provider: string): string | null =>
  message.role === "assistant" && message.metadata?.provider === provider && typeof message.metadata.sessionId === "string" && message.metadata.sessionId
    ? message.metadata.sessionId
    : null

/** The agent session the next turn of `provider` would resume: the one of its latest answer in this chat. */
export function latestProviderSession(messages: readonly StoredMessage[], provider: string): string | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const sessionId = sessionOf(messages[index]!, provider)
    if (sessionId) return sessionId
  }
  return null
}

/** Transcript characters held by one agent session: its answers and the requests right before each. */
export function providerSessionChars(messages: readonly StoredMessage[], provider: string, sessionId: string): number {
  let total = 0
  let request = 0
  for (const message of messages) {
    if (message.role === "user") {
      request += messageChars(message)
      continue
    }
    if (sessionOf(message, provider) === sessionId) total += request + messageChars(message)
    request = 0
  }
  return total
}

const clip = (text: string, max: number) => (text.length <= max ? text : `${text.slice(0, max).trimEnd()}…`)

/**
 * The last exchanges of the chat for a fresh agent session, oldest first;
 * null when there is nothing to carry. Not a model-written summary (that
 * would add a turn of its own): the owner's requests and the visible answers,
 * clipped.
 */
export function recentExchangesBlock(messages: readonly StoredMessage[]): string | null {
  const lines: string[] = []
  let total = 0
  let exchanges = 0
  for (let index = messages.length - 1; index >= 0 && exchanges < CARRY_EXCHANGES; index -= 1) {
    const message = messages[index]!
    const text = visibleText(message)
    if (!text) continue
    const line = message.role === "user" ? `Owner: ${clip(text, CARRY_USER_CHARS)}` : message.role === "assistant" ? `Assistant: ${clip(text, CARRY_ASSISTANT_CHARS)}` : null
    if (!line) continue
    if (total + line.length > CARRY_TOTAL_CHARS) break
    lines.unshift(line)
    total += line.length
    if (message.role === "user") exchanges += 1
  }
  if (lines.length === 0) return null
  return [
    "## Conversation so far",
    "This chat continues in a new agent session: the previous one had grown too large to answer quickly. The owner still sees the whole chat, so carry on from it without announcing the restart. The latest exchanges, oldest first (long ones are cut with …):",
    "",
    lines.join("\n\n"),
  ].join("\n")
}

export interface HubSessionRotation {
  /** The session that is left behind. */
  sessionId: string
  /** Its estimated size in transcript characters. */
  chars: number
  /** Text for the fresh session's system prompt; null when the chat has no visible exchange. */
  carryOver: string | null
}

/**
 * Whether this Home turn of `provider` starts a fresh agent session.
 * `history` is the transcript without this turn's own request.
 */
export function planHubSessionRotation(input: {
  history: readonly StoredMessage[]
  provider: string
  thresholdChars?: number
}): HubSessionRotation | null {
  const sessionId = latestProviderSession(input.history, input.provider)
  if (!sessionId) return null
  const chars = providerSessionChars(input.history, input.provider, sessionId)
  if (chars < (input.thresholdChars ?? HUB_SESSION_ROTATE_CHARS)) return null
  return { sessionId, chars, carryOver: recentExchangesBlock(input.history) }
}
