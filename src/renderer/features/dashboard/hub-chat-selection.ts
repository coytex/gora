import {
  getStoredMessageCount,
  hasStoredTranscriptData,
  selectCanonicalHubSubChat,
  type HubSubChatCandidate,
} from "../../../shared/hub-chat-selection"

export function resolveHubHydrationSubChatId(input: {
  canonicalSubChatId?: string | null
  persistedActiveSubChatId?: string | null
  subChats: readonly HubSubChatCandidate[]
}): string | null {
  const knownIds = new Set(input.subChats.map((subChat) => subChat.id))
  const persistedActive = input.persistedActiveSubChatId
    ? input.subChats.find(
        (subChat) => subChat.id === input.persistedActiveSubChatId,
      )
    : null
  if (
    persistedActive &&
    getStoredMessageCount(persistedActive.messages) > 0
  ) {
    return persistedActive.id
  }

  const selected = selectCanonicalHubSubChat(input.subChats)
  if (selected && hasStoredTranscriptData(selected.messages)) {
    return selected.id
  }
  if (
    input.canonicalSubChatId &&
    knownIds.has(input.canonicalSubChatId)
  ) {
    return input.canonicalSubChatId
  }
  if (selected) return selected.id
  if (
    input.persistedActiveSubChatId &&
    knownIds.has(input.persistedActiveSubChatId)
  ) {
    return input.persistedActiveSubChatId
  }
  return null
}

/**
 * The Hub tab to show after ensureMain answers. The Hub has no tab selector, so a remembered tab that is empty
 * (made by Cmd+T or /clear, or by another device) must never hide the conversation that holds the history.
 */
export function resolveHubOpenSubChatId(input: {
  pinnedSubChatId?: string | null
  canonicalSubChatId?: string | null
  persistedActiveSubChatId?: string | null
  subChats: readonly HubSubChatCandidate[]
}): string | null {
  const pinned = input.pinnedSubChatId ? input.subChats.find((subChat) => subChat.id === input.pinnedSubChatId) : undefined
  const anyHistory = input.subChats.some((subChat) => getStoredMessageCount(subChat.messages) > 0)
  if (pinned && (getStoredMessageCount(pinned.messages) > 0 || !anyHistory)) return pinned.id
  return resolveHubHydrationSubChatId(input)
}
