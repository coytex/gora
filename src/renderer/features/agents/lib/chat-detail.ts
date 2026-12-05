import { normalizeCodexToolPart } from "../../../../shared/codex-tool-normalizer"
import { unwrapAcpToolPart } from "../../../../shared/acp-tool-unwrap"
import { trpc, trpcClient } from "../../../lib/trpc"

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyObj = Record<string, any>

/** A chat as `chats.get` returns it (the raw React Query cache shape). */
export type ChatRow = NonNullable<Awaited<ReturnType<typeof trpcClient.chats.get.query>>>
/** A sub-chat row inside it: Drizzle columns, `messages` still JSON text. */
export type SubChatRow = ChatRow["subChats"][number]

const ACP_VERB_MAP: AnyObj = {
  Read: "Read", Run: "Bash", List: "Glob", Search: "Grep",
  Grep: "Grep", Glob: "Glob", Edit: "Edit", Write: "Write",
  Thought: "Thinking", Fetch: "WebFetch",
}

/** DB `state: "result"` → AI SDK output state, keeping `result` reachable as `output`. */
function normalizeToolState(part: AnyObj): AnyObj {
  if (!part.state) return part
  let normalizedState = part.state
  if (part.state === "result") {
    normalizedState = part.result?.success === false ? "output-error" : "output-available"
  }
  return { ...part, state: normalizedState, output: part.output || part.result }
}

/** One persisted message part, migrated to the shape the tool renderers expect. */
export function normalizeMessagePart(part: AnyObj): AnyObj {
  // Migrate old "tool-invocation" type to "tool-{toolName}"
  if (part.type === "tool-invocation" && part.toolName) {
    return {
      ...part,
      type: `tool-${part.toolName}`,
      toolCallId: part.toolCallId || part.toolInvocationId,
      input: part.input || part.args,
    }
  }
  // Normalize Codex MCP wrapper shape (e.g. tool-Tool: notion/notion-search)
  // to canonical tool-mcp__{server}__{tool} so MCP renderer can parse it.
  if (
    part.type?.startsWith("tool-Tool:") ||
    part.toolName?.startsWith("Tool:") ||
    part.input?.toolName?.startsWith("Tool:")
  ) {
    const normalizedMcpPart = normalizeCodexToolPart(part) as AnyObj
    if (normalizedMcpPart !== part) return normalizeToolState(normalizedMcpPart)
  }
  // Normalize ACP/codex tool types (e.g. "tool-Read README.md" → "tool-Read")
  // Detects ACP parts by: title-based type with space, or proxy tool name, or input.toolName present
  if (
    part.type?.startsWith("tool-") &&
    (part.input?.toolName || part.type.includes(" ") || part.type === "tool-acp.acp_provider_agent_dynamic_tool")
  ) {
    let parsedInput: AnyObj = {}
    if (part.input && typeof part.input === "object") {
      parsedInput = part.input as AnyObj
    } else if (typeof part.input === "string") {
      try {
        const parsed = JSON.parse(part.input)
        if (parsed && typeof parsed === "object") parsedInput = parsed as AnyObj
      } catch {
        parsedInput = {}
      }
    }
    const title: string = parsedInput.toolName || part.type.slice(5)
    const args: AnyObj = parsedInput.args && typeof parsedInput.args === "object" ? parsedInput.args : parsedInput
    const spaceIdx = title.indexOf(" ")
    const verb = spaceIdx === -1 ? title : title.slice(0, spaceIdx)
    const detail = spaceIdx === -1 ? "" : title.slice(spaceIdx + 1)
    const toolType = ACP_VERB_MAP[verb]
    if (toolType) {
      const unwrapped: AnyObj = {
        ...part,
        type: `tool-${toolType}`,
        input: { ...args, _acpTitle: title, _acpDetail: detail },
      }
      if (toolType === "Read" && !unwrapped.input.file_path && detail) unwrapped.input.file_path = detail
      if (toolType === "Bash") {
        if (Array.isArray(unwrapped.input.command)) {
          unwrapped.input.command = unwrapped.input.command[unwrapped.input.command.length - 1] || detail
        } else if (!unwrapped.input.command && detail) {
          unwrapped.input.command = detail
        }
      }
      if (toolType === "Grep" && !unwrapped.input.pattern && detail) unwrapped.input.pattern = detail
      if (toolType === "Glob" && !unwrapped.input.pattern && detail) unwrapped.input.pattern = detail
      return normalizeToolState(unwrapped)
    }
    // No verb in the title (OpenCode, Qwen: «ls …», «read», «Shell: …»): the kind and args of the call name the tool.
    const byShape = unwrapAcpToolPart(part)
    if (byShape) return normalizeToolState(byShape)
  }
  // Normalize state field from DB format to AI SDK format
  if (part.type?.startsWith("tool-") && part.state) return normalizeToolState(part)
  return part
}

/** Persisted sub-chat messages (JSON text or an array) → UI messages. Unparsable text → []. */
export function normalizeSubChatMessages(raw: unknown, subChatId?: string): AnyObj[] {
  try {
    const parsed = typeof raw === "string" ? (raw ? JSON.parse(raw) : []) : Array.isArray(raw) ? raw : []
    if (!Array.isArray(parsed)) return []
    return parsed.map((msg: AnyObj) => (msg?.parts ? { ...msg, parts: msg.parts.map(normalizeMessagePart) } : msg))
  } catch {
    console.warn("[chat-detail] Failed to parse messages for subChat:", subChatId)
    return []
  }
}

// Every observer of a chat runs `select` on its own, and a transcript can be tens of
// megabytes of JSON: parse each (sub-chat, revision) once and share the result.
const PARSED_CACHE_LIMIT = 16
const parsedMessages = new Map<string, { revision: number; length: number; messages: AnyObj[] }>()
let parseCount = 0

/** How many transcripts were really parsed (tests). */
export const parsedTranscriptCount = (): number => parseCount
export const clearParsedTranscripts = (): void => { parsedMessages.clear(); parseCount = 0 }

/**
 * `normalizeSubChatMessages` for a stored row, shared by all observers: the
 * result is keyed by sub-chat id and `messageRevision` (the text's length
 * guards a row whose revision did not move). Rows without a numeric revision are not cached.
 */
export function parseSubChatMessagesShared(sc: Pick<SubChatRow, "id" | "messages" | "messageRevision">): AnyObj[] {
  const raw = sc.messages
  const revision = sc.messageRevision
  if (typeof raw !== "string" || typeof revision !== "number") {
    parseCount++
    return normalizeSubChatMessages(raw, sc.id)
  }
  const hit = parsedMessages.get(sc.id)
  if (hit && hit.revision === revision && hit.length === raw.length) {
    parsedMessages.delete(sc.id)
    parsedMessages.set(sc.id, hit) // most recently used last
    return hit.messages
  }
  parseCount++
  const messages = normalizeSubChatMessages(raw, sc.id)
  parsedMessages.delete(sc.id)
  parsedMessages.set(sc.id, { revision, length: raw.length, messages })
  if (parsedMessages.size > PARSED_CACHE_LIMIT) parsedMessages.delete(parsedMessages.keys().next().value as string)
  return messages
}

export function normalizeSubChat(sc: SubChatRow) {
  return {
    ...sc,
    created_at: sc.createdAt,
    updated_at: sc.updatedAt,
    messages: parseSubChatMessagesShared(sc),
    // Both durable run UUIDs and legacy headless pointers resume viewers.
    stream_id: typeof sc.streamId === "string" && sc.streamId.length > 0 ? sc.streamId : null,
  }
}

/** `chats.get` → the shape the chat UI reads (React Query `select`; the cache keeps the raw row). */
export function normalizeChatDetail(chat: ChatRow | null | undefined) {
  if (!chat) return null
  return {
    ...chat,
    meta: null as null,
    subChats: (chat.subChats ?? []).map(normalizeSubChat),
  }
}

export type ChatDetail = NonNullable<ReturnType<typeof normalizeChatDetail>>
export type SubChatDetail = ChatDetail["subChats"][number]

/** The chat detail query every chat surface shares: fresh on mount, kept 30s after unmount. */
export function useChatDetail(chatId: string | null | undefined, options?: { enabled?: boolean }) {
  return trpc.chats.get.useQuery(
    { id: chatId! },
    {
      enabled: !!chatId && options?.enabled !== false,
      staleTime: 0,
      gcTime: 30_000,
      select: normalizeChatDetail,
    },
  )
}

/** A raw sub-chat row for an optimistic cache insert (a row the server has or will have). */
export function placeholderSubChatRow(input: {
  id: string
  chatId: string
  name?: string | null
  mode?: "plan" | "agent"
  provider?: string | null
}): SubChatRow {
  const now = new Date()
  return {
    id: input.id,
    chatId: input.chatId,
    name: input.name ?? "New Chat",
    sessionId: null,
    streamId: null,
    mode: input.mode ?? "agent",
    messages: "[]",
    messageRevision: 0,
    workingDir: null,
    provider: input.provider ?? null,
    model: null,
    createdAt: now,
    updatedAt: now,
  }
}
