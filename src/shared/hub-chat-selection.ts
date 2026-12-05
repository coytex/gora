type TimestampValue = Date | number | string | null | undefined

export interface HubSubChatCandidate {
  id: string
  messages?: unknown
  createdAt?: TimestampValue
  created_at?: TimestampValue
  updatedAt?: TimestampValue
  updated_at?: TimestampValue
}

export interface HubChatCandidate<
  TSubChat extends HubSubChatCandidate = HubSubChatCandidate,
> {
  id: string
  subChats?: readonly TSubChat[]
  createdAt?: TimestampValue
  created_at?: TimestampValue
  updatedAt?: TimestampValue
  updated_at?: TimestampValue
}

function timestamp(value: TimestampValue): number {
  if (value instanceof Date) return value.getTime()
  if (typeof value === "number" && Number.isFinite(value)) return value
  if (typeof value === "string") {
    const parsed = Date.parse(value)
    return Number.isFinite(parsed) ? parsed : 0
  }
  return 0
}

function createdAt(candidate: HubSubChatCandidate | HubChatCandidate): number {
  return timestamp(candidate.createdAt ?? candidate.created_at)
}

function updatedAt(candidate: HubSubChatCandidate | HubChatCandidate): number {
  return timestamp(candidate.updatedAt ?? candidate.updated_at)
}

export function getStoredMessageCount(messages: unknown): number {
  if (Array.isArray(messages)) return messages.length
  if (typeof messages !== "string") return 0

  try {
    const parsed = JSON.parse(messages)
    return Array.isArray(parsed) ? parsed.length : 0
  } catch {
    return 0
  }
}

function storedTranscriptRank(messages: unknown): number {
  if (Array.isArray(messages)) return messages.length > 0 ? 2 : 0
  if (typeof messages !== "string") return 0

  try {
    const parsed = JSON.parse(messages)
    if (Array.isArray(parsed)) return parsed.length > 0 ? 2 : 0
    return 1
  } catch {
    // Malformed legacy payloads are protected as recoverable data, but a
    // renderable message array must remain preferable when both exist.
    return messages.trim().length > 0 ? 1 : 0
  }
}

export function hasStoredTranscriptData(messages: unknown): boolean {
  return storedTranscriptRank(messages) > 0
}

function compareIds(left: { id: string }, right: { id: string }): number {
  if (left.id === right.id) return 0
  return left.id < right.id ? -1 : 1
}

/**
 * The Hub has no visible sub-chat selector, so an empty persisted tab must not
 * hide an existing transcript. Prefer the most recently used history-bearing
 * row, then use stable tie-breakers.
 */
export function compareHubSubChats(
  left: HubSubChatCandidate,
  right: HubSubChatCandidate,
): number {
  const leftCount = getStoredMessageCount(left.messages)
  const rightCount = getStoredMessageCount(right.messages)
  const historyDifference =
    storedTranscriptRank(right.messages) - storedTranscriptRank(left.messages)
  if (historyDifference !== 0) return historyDifference

  const updatedDifference = updatedAt(right) - updatedAt(left)
  if (updatedDifference !== 0) return updatedDifference

  const countDifference = rightCount - leftCount
  if (countDifference !== 0) return countDifference

  const createdDifference = createdAt(left) - createdAt(right)
  if (createdDifference !== 0) return createdDifference

  return compareIds(left, right)
}

export function selectCanonicalHubSubChat<
  TSubChat extends HubSubChatCandidate,
>(subChats: readonly TSubChat[]): TSubChat | null {
  return [...subChats].sort(compareHubSubChats)[0] ?? null
}

export function orderHubSubChats<
  TSubChat extends HubSubChatCandidate,
>(subChats: readonly TSubChat[]): TSubChat[] {
  return [...subChats].sort(compareHubSubChats)
}

function hubChatRank(candidate: HubChatCandidate) {
  const subChats = candidate.subChats ?? []
  const canonicalSubChat = selectCanonicalHubSubChat(subChats)
  const canonicalCount = getStoredMessageCount(canonicalSubChat?.messages)
  const totalMessages = subChats.reduce(
    (total, subChat) => total + getStoredMessageCount(subChat.messages),
    0,
  )

  return {
    historyRank: canonicalSubChat
      ? storedTranscriptRank(canonicalSubChat.messages)
      : 0,
    historyUpdatedAt: canonicalSubChat ? updatedAt(canonicalSubChat) : 0,
    totalMessages,
    chatUpdatedAt: updatedAt(candidate),
    chatCreatedAt: createdAt(candidate),
  }
}

/**
 * Prefer a Hub chat that physically owns history over a newer empty duplicate.
 * This is selection only; startup reconciliation archives only duplicates
 * proven to have no transcript messages.
 */
export function compareHubChats(
  left: HubChatCandidate,
  right: HubChatCandidate,
): number {
  const leftRank = hubChatRank(left)
  const rightRank = hubChatRank(right)

  const historyDifference = rightRank.historyRank - leftRank.historyRank
  if (historyDifference !== 0) return historyDifference

  const historyUpdatedDifference =
    rightRank.historyUpdatedAt - leftRank.historyUpdatedAt
  if (historyUpdatedDifference !== 0) return historyUpdatedDifference

  const messageDifference = rightRank.totalMessages - leftRank.totalMessages
  if (messageDifference !== 0) return messageDifference

  const updatedDifference = rightRank.chatUpdatedAt - leftRank.chatUpdatedAt
  if (updatedDifference !== 0) return updatedDifference

  const createdDifference = leftRank.chatCreatedAt - rightRank.chatCreatedAt
  if (createdDifference !== 0) return createdDifference

  return compareIds(left, right)
}

export function selectCanonicalHubChat<TChat extends HubChatCandidate>(
  chats: readonly TChat[],
): TChat | null {
  return [...chats].sort(compareHubChats)[0] ?? null
}
