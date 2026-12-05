"use client"

import { atom } from "jotai"
import { atomFamily } from "jotai/utils"
import { appStore } from "../../../lib/jotai-store"
import { isPlanFile, isSettledToolPart, sameToolPart } from "../ui/agent-tool-utils"
import { planFileOpsFromMessages, samePlanFileOps, type PlanFileOp } from "../ui/plan-card-content"

// Types
export interface MessagePart {
  type: string
  text?: string
  toolCallId?: string
  state?: string
  input?: any
  output?: any
  result?: any
  [key: string]: any
}

export interface Message {
  id: string
  role: "user" | "assistant" | "system"
  parts?: MessagePart[]
  metadata?: any
  createdAt?: Date
}

// ============================================================================
// MESSAGE STORE - OPTIMIZED ARCHITECTURE
// ============================================================================
// Key insight: Jotai atomFamily creates INDEPENDENT atoms for each key.
// When we use atomFamily with primitive atoms (not derived), each message
// has its own atom that can be updated without affecting other messages.
//
// Architecture:
// - messageAtomFamily: atomFamily<messageId, Message | null> - INDEPENDENT atoms per message
// - messageIdsAtom: string[] - ordered list of message IDs of the active pane
// - messageIdsPerChatAtom / messageRolesPerChatAtom: per-subChat IDs/roles (split panes)
// - lastMessageIdAtom: derived atom for the last message ID
// - streamingMessageIdAtom: ID of currently streaming message (or null)
//
// During streaming:
// - Only the streaming message's atom is updated
// - Other message atoms remain unchanged → no re-renders
// ============================================================================

// Per-message atom family - each message has its own INDEPENDENT atom
// Key format: "<subChatId>:::<messageId>".
// This guarantees full per-chat isolation even when message IDs overlap across chats.
export const getPerChatMessageKey = (subChatId: string, messageId: string) =>
  `${subChatId}:::${messageId}`

// This is the key optimization: updating one message doesn't affect others.
export const messageAtomFamily = atomFamily((_messageKey: string) =>
  atom<Message | null>(null)
)

// Track active message IDs per subChat for cleanup
const activeMessageIdsByChat = new Map<string, Set<string>>()

// Ordered list of message IDs (for rendering order)
const messageIdsAtom = atom<string[]>([])

// Per-subChat atoms for split-pane rendering. Each pane reads only its own IDs/roles.
const messageIdsPerChatAtom = atomFamily((_subChatId: string) =>
  atom<string[]>([])
)

const messageRolesPerChatAtom = atomFamily((_subChatId: string) =>
  atom<Map<string, "user" | "assistant" | "system">>(new Map())
)

// Currently streaming message ID (null if not streaming)
const streamingMessageIdAtom = atom<string | null>(null)

// The Writes and Edits of plan files in one sub-chat, in message order: a plan card rebuilds the plan of its own
// turn from them. Keeps the same array while nothing that matters changed (text streaming elsewhere).
export const planFileOpsPerChatAtomFamily = atomFamily((subChatId: string) => {
  let previous: PlanFileOp[] = []
  return atom((get) => {
    const ids = get(messageIdsPerChatAtom(subChatId))
    const next = planFileOpsFromMessages(ids.map((id) => get(messageAtomFamily(getPerChatMessageKey(subChatId, id)))), isPlanFile)
    if (samePlanFileOps(previous, next)) return previous
    previous = next
    return next
  })
})

// Global rollback state - prevents multiple rollbacks across all chats
export const isRollingBackAtom = atom<boolean>(false)

// Last message ID - derived (uses stable messageIdsAtom)
const lastMessageIdAtom = atom((get) => {
  const ids = get(messageIdsAtom)
  return ids.length > 0 ? ids[ids.length - 1] : null
})

// ============================================================================
// SELECTORS
// ============================================================================

// Per-subchat version for split panes.
// Key format: "subChatId:messageId"
export const isLastMessagePerChatAtomFamily = atomFamily((key: string) => {
  const sepIdx = key.indexOf(":")
  const subChatId = key.slice(0, sepIdx)
  const messageId = key.slice(sepIdx + 1)
  return atom((get) => {
    const ids = get(messageIdsPerChatAtom(subChatId))
    return ids.length > 0 && ids[ids.length - 1] === messageId
  })
})

// Check if a specific message is currently streaming
export const isMessageStreamingAtomFamily = atomFamily((messageId: string) =>
  atom((get) => {
    const streamingId = get(streamingMessageIdAtom)
    const lastId = get(lastMessageIdAtom)
    // A message is streaming if it's the last message and there's active streaming
    return messageId === lastId && streamingId === messageId
  })
)

// ============================================================================
// USER MESSAGE IDS - For IsolatedMessagesSection
// ============================================================================
// Uses a cache to return stable reference when IDs haven't changed
// Cache is per-subChatId to avoid collisions between different chats
const userMessageIdsPerChatCache = new Map<string, string[]>()
export const userMessageIdsPerChatAtom = atomFamily((subChatId: string) =>
  atom((get) => {
    const ids = get(messageIdsPerChatAtom(subChatId))
    const roles = get(messageRolesPerChatAtom(subChatId))
    const newUserIds = ids.filter((id) => roles.get(id) === "user")

    const cached = userMessageIdsPerChatCache.get(subChatId)
    if (
      cached &&
      newUserIds.length === cached.length &&
      newUserIds.every((id, i) => id === cached[i])
    ) {
      return cached
    }

    userMessageIdsPerChatCache.set(subChatId, newUserIds)
    return newUserIds
  })
)

// ============================================================================
// MESSAGE GROUPS - For rendering structure
// ============================================================================

type MessageGroupType = { userMsgId: string; assistantMsgIds: string[] }

/**
 * Assistant messages that come before the first user message: Gora's note about a background job in a chat the
 * owner has not written to yet (a project's main chat opened from the Structure tab). The groups below are keyed by
 * a user message, so these belong to none of them and are drawn on their own, above the first group.
 */
export function leadingAssistantIds(ids: readonly string[], roles: ReadonlyMap<string, string>): string[] {
  const leading: string[] = []
  for (const id of ids) {
    const role = roles.get(id)
    if (!role) continue
    if (role === "user") break
    if (role === "assistant") leading.push(id)
  }
  return leading
}

const leadingAssistantIdsCache = new Map<string, string[]>()
export const leadingAssistantIdsPerChatAtom = atomFamily((subChatId: string) =>
  atom((get) => {
    const next = leadingAssistantIds(get(messageIdsPerChatAtom(subChatId)), get(messageRolesPerChatAtom(subChatId)))
    const cached = leadingAssistantIdsCache.get(subChatId)
    if (cached && cached.length === next.length && cached.every((id, i) => id === next[i])) return cached
    leadingAssistantIdsCache.set(subChatId, next)
    return next
  })
)

// Per-subchat message groups for split panes
export function buildMessageGroups(ids: string[], roles: Map<string, string>): MessageGroupType[] {
  const groups: MessageGroupType[] = []
  let currentGroup: MessageGroupType | null = null

  for (const id of ids) {
    const role = roles.get(id)
    if (!role) continue

    if (role === "user") {
      if (currentGroup) groups.push(currentGroup)
      currentGroup = { userMsgId: id, assistantMsgIds: [] }
    } else if (currentGroup && role === "assistant") {
      currentGroup.assistantMsgIds.push(id)
    }
  }

  if (currentGroup) groups.push(currentGroup)
  return groups
}

const messageGroupsPerChatCache = new Map<string, MessageGroupType[]>()
const messageGroupsPerChatAtom = atomFamily((subChatId: string) =>
  atom((get) => {
    const ids = get(messageIdsPerChatAtom(subChatId))
    const roles = get(messageRolesPerChatAtom(subChatId))
    const groups = buildMessageGroups(ids, roles as Map<string, string>)

    const cached = messageGroupsPerChatCache.get(subChatId) ?? []
    if (groups.length === cached.length) {
      let allMatch = true
      for (let i = 0; i < groups.length; i++) {
        const newGroup = groups[i]
        const cachedGroup = cached[i]
        if (
          newGroup?.userMsgId !== cachedGroup?.userMsgId ||
          newGroup?.assistantMsgIds.length !== cachedGroup?.assistantMsgIds.length ||
          !newGroup?.assistantMsgIds.every((id, j) => id === cachedGroup?.assistantMsgIds[j])
        ) {
          allMatch = false
          break
        }
      }
      if (allMatch) {
        return cached
      }
    }

    messageGroupsPerChatCache.set(subChatId, groups)
    return groups
  })
)

// ============================================================================
// ASSISTANT IDS FOR USER MESSAGE - For IsolatedMessageGroup
// ============================================================================

// Per-subchat versions for split panes
// Key format: "subChatId:userMsgId"
const assistantIdsPerChatCache = new Map<string, string[]>()
export const assistantIdsPerChatAtomFamily = atomFamily((key: string) => {
  const sepIdx = key.indexOf(":")
  const subChatId = key.slice(0, sepIdx)
  const userMsgId = key.slice(sepIdx + 1)
  return atom((get) => {
    const groups = get(messageGroupsPerChatAtom(subChatId))
    const group = groups.find((g) => g.userMsgId === userMsgId)
    const newIds = group?.assistantMsgIds ?? []
    const cached = assistantIdsPerChatCache.get(key)

    if (
      cached &&
      cached.length === newIds.length &&
      cached.every((id, i) => id === newIds[i])
    ) {
      return cached
    }

    assistantIdsPerChatCache.set(key, newIds)
    return newIds
  })
})

export const isLastUserMessagePerChatAtomFamily = atomFamily((key: string) => {
  const sepIdx = key.indexOf(":")
  const subChatId = key.slice(0, sepIdx)
  const userMsgId = key.slice(sepIdx + 1)
  return atom((get) => {
    const userIds = get(userMessageIdsPerChatAtom(subChatId))
    return userIds[userIds.length - 1] === userMsgId
  })
})

type RollbackLookupMessage = {
  role: "user" | "assistant" | "system"
  metadata?: any
  parts?: MessagePart[]
}

function hasCompactToolUsePart(parts?: MessagePart[]): boolean {
  return !!parts?.some((part) => part.type === "tool-Compact")
}

// Shared rollback target lookup used by both UI visibility and rollback action.
export function findRollbackTargetSdkUuidForUserIndex(
  userMsgIndex: number,
  totalMessageCount: number,
  getMessageAt: (index: number) => RollbackLookupMessage | null | undefined,
): string | null {
  if (userMsgIndex <= 0 || totalMessageCount <= 0) return null

  // 1) Pick the first assistant before this user message.
  let targetAssistantIndex = -1
  let targetAssistantMessage: RollbackLookupMessage | null | undefined = null
  for (let i = userMsgIndex - 1; i >= 0; i--) {
    const message = getMessageAt(i)
    if (!message || message.role !== "assistant") continue
    targetAssistantIndex = i
    targetAssistantMessage = message
    break
  }

  if (targetAssistantIndex === -1 || !targetAssistantMessage) return null

  // 2) Any compact after that assistant (up to the end of the dialog) means
  // this assistant is already behind compact and cannot be a rollback target.
  for (let i = targetAssistantIndex; i < totalMessageCount; i++) {
    const message = getMessageAt(i)
    if (!message || message.role !== "assistant") continue
    if (hasCompactToolUsePart(message.parts)) {
      return null
    }
  }

  // 3) No compact after target assistant: allow rollback only if target has SDK UUID.
  const sdkUuid = (targetAssistantMessage.metadata as any)?.sdkMessageUuid
  return typeof sdkUuid === "string" && sdkUuid.length > 0 ? sdkUuid : null
}

// Per-subchat rollback target for split panes.
// Key format: "subChatId:userMsgId"
export const rollbackTargetPerChatAtomFamily = atomFamily((key: string) => {
  const sepIdx = key.indexOf(":")
  const subChatId = key.slice(0, sepIdx)
  const userMsgId = key.slice(sepIdx + 1)
  return atom((get) => {
    const ids = get(messageIdsPerChatAtom(subChatId))
    const roles = get(messageRolesPerChatAtom(subChatId))
    const userMsgIndex = ids.indexOf(userMsgId)

    if (userMsgIndex <= 0) return null

    return findRollbackTargetSdkUuidForUserIndex(userMsgIndex, ids.length, (index) => {
      const messageId = ids[index]
      if (!messageId) return null

      const role = roles.get(messageId)
      if (!role) return null

      if (role !== "assistant") {
        return { role }
      }

      return get(messageAtomFamily(getPerChatMessageKey(subChatId, messageId)))
    })
  })
})

// ============================================================================
// SYNC WITH STATUS - Main sync function
// ============================================================================
// This is called from useChat to sync messages to the store.
// Key optimization: Only updates atoms for messages that actually changed.
// ============================================================================

// Track previous message state to detect changes
// Key format: "subChatId:msgId" to isolate per chat
//
// NOTE: This is a simplified change detection optimized for streaming performance.
// It only checks the LAST part (partsLength + lastPartText + lastPartState).
// During streaming, only the last part changes, so this is sufficient and fast.
//
// Compare with messages-list.tsx which uses a more thorough check (all parts'
// textLengths[] and partStates[]) for useSyncExternalStore. That approach is
// more comprehensive but slightly slower. Both are correct for their use cases:
// - This (message-store): Jotai atom updates during high-frequency streaming
// - messages-list.tsx: External store subscription for React render triggering
const previousMessageState = new Map<string, {
  // The message object this state was read from. The AI SDK replaces the message it streams into
  // with a fresh snapshot on every chunk and leaves the others alone, so the same object again
  // means nothing to look at.
  source: Message
  partsLength: number
  lastPartText: string | undefined
  lastPartState: string | undefined
  lastPartInputJson: string | undefined
  metadataJson: string | undefined
}>()

function hasMessageChanged(subChatId: string, msgId: string, msg: Message): boolean {
  const cacheKey = `${subChatId}:${msgId}`
  const prev = previousMessageState.get(cacheKey)
  if (prev && prev.source === msg) return false
  const parts = msg.parts || []
  const lastPart = parts[parts.length - 1]

  const current = {
    source: msg,
    partsLength: parts.length,
    lastPartText: lastPart?.text,
    lastPartState: lastPart?.state,
    lastPartInputJson: lastPart?.input ? JSON.stringify(lastPart.input) : undefined,
    // Include metadata in change detection to ensure token usage, costs, etc.
    // appear after stream completion (fixes race condition on fast streams)
    metadataJson: msg.metadata ? JSON.stringify(msg.metadata) : undefined,
  }

  if (!prev) {
    previousMessageState.set(cacheKey, current)
    return true
  }

  const changed =
    prev.partsLength !== current.partsLength ||
    prev.lastPartText !== current.lastPartText ||
    prev.lastPartState !== current.lastPartState ||
    prev.lastPartInputJson !== current.lastPartInputJson ||
    prev.metadataJson !== current.metadataJson

  if (changed) {
    previousMessageState.set(cacheKey, current)
  } else {
    prev.source = msg
  }

  return changed
}

/**
 * The part objects of a message as the store holds them. A tool part that has its outcome keeps
 * the object it already has: every tool component is memoised on its part, so during a long turn
 * the finished tools cost one identity check per render tick instead of a comparison of their
 * inputs and outputs. Everything else gets a new object, as before.
 */
function storedParts(parts: MessagePart[] | undefined, kept: MessagePart[] | undefined): MessagePart[] | undefined {
  return parts?.map((part: any, index) => {
    const keptPart = kept?.[index]
    if (keptPart && isSettledToolPart(part) && isSettledToolPart(keptPart) && sameToolPart(keptPart, part)) {
      return keptPart
    }
    return { ...part, input: part.input ? { ...part.input } : undefined }
  })
}

// What the last sync of each sub-chat saw (a shallow copy of the message array: the SDK may push into its own).
// While a turn streams only the last message is replaced, so the next sync can find what changed by comparing
// object identities instead of rebuilding the id list, the role map and a key per message.
const lastSyncedByChat = new Map<string, { messages: Message[]; updateGlobal: boolean }>()

/** Indices of the messages that are not the same object as at the last sync; null when ids/roles/length differ (full sync). */
export function changedMessageIndices(prev: readonly Message[], next: readonly Message[]): number[] | null {
  if (prev.length !== next.length) return null
  const changed: number[] = []
  for (let i = 0; i < next.length; i++) {
    const a = prev[i]
    const b = next[i]
    if (a === b) continue
    if (a.id !== b.id || a.role !== b.role) return null
    changed.push(i)
  }
  return changed
}

function refreshMessageAtom(get: any, set: any, subChatId: string, msg: Message, isLastMessage: boolean) {
  const messageKey = getPerChatMessageKey(subChatId, msg.id)
  const currentAtomValue = get(messageAtomFamily(messageKey)) as Message | null
  if (isLastMessage || !currentAtomValue || hasMessageChanged(subChatId, msg.id, msg)) {
    set(messageAtomFamily(messageKey), { ...msg, parts: storedParts(msg.parts, currentAtomValue?.parts) })
  }
}

export const syncMessagesWithStatusAtom = atom(
  null,
  (get, set, payload: { messages: Message[]; status: string; subChatId: string; updateGlobal?: boolean }) => {
    const { messages, status, subChatId: currentSubChatId, updateGlobal = true } = payload

    // Fast path (a streamed chunk): same length, ids and roles, same pane role. Work is O(changed messages).
    const synced = lastSyncedByChat.get(currentSubChatId)
    // The memo is module-wide, the atoms live in a store: a store that was not filled by that sync (another
    // store, atoms removed) must take the full path, so check that this store holds the same ids.
    const changedIndices = synced && synced.updateGlobal === updateGlobal && messages.length > 0 &&
      get(messageIdsPerChatAtom(currentSubChatId)).length === messages.length &&
      get(messageAtomFamily(getPerChatMessageKey(currentSubChatId, messages[0].id))) !== null &&
      get(messageAtomFamily(getPerChatMessageKey(currentSubChatId, messages[messages.length - 1].id))) !== null
      ? changedMessageIndices(synced.messages, messages)
      : null
    if (changedIndices) {
      const lastIndex = messages.length - 1
      for (const index of changedIndices) refreshMessageAtom(get, set, currentSubChatId, messages[index], index === lastIndex)
      // The last message is always refreshed (the SDK can change its non-last parts in place).
      if (lastIndex >= 0 && changedIndices[changedIndices.length - 1] !== lastIndex) {
        refreshMessageAtom(get, set, currentSubChatId, messages[lastIndex], true)
      }
      synced!.messages = messages.slice()
      if (updateGlobal) {
        set(streamingMessageIdAtom, status === "streaming" || status === "submitted" ? (messages[lastIndex]?.id ?? null) : null)
      }
      return
    }

    // Build new IDs list and roles map
    const newIds = messages.map((m) => m.id)
    const newRoles = new Map<string, "user" | "assistant" | "system">()

    for (const msg of messages) {
      newRoles.set(msg.id, msg.role)
    }

    if (updateGlobal) {
      const currentIds = get(messageIdsAtom)

      // Check if IDs changed (new message added or removed)
      const globalIdsChanged =
        newIds.length !== currentIds.length ||
        newIds.some((id, i) => id !== currentIds[i])

      if (globalIdsChanged) {
        set(messageIdsAtom, newIds)
      }
    }

    // Always update per-subchat atoms so split panes can render independently.
    const perChatIds = get(messageIdsPerChatAtom(currentSubChatId))
    const perChatIdsChanged =
      newIds.length !== perChatIds.length ||
      newIds.some((id, i) => id !== perChatIds[i])

    if (perChatIdsChanged) {
      set(messageIdsPerChatAtom(currentSubChatId), newIds)
    }

    const perChatRoles = get(messageRolesPerChatAtom(currentSubChatId))
    let perChatRolesChanged = newRoles.size !== perChatRoles.size
    if (!perChatRolesChanged) {
      for (const [id, role] of newRoles) {
        if (perChatRoles.get(id) !== role) {
          perChatRolesChanged = true
          break
        }
      }
    }

    if (perChatRolesChanged) {
      set(messageRolesPerChatAtom(currentSubChatId), newRoles)
    }

    // Update individual message atoms ONLY if they changed
    // This is the key optimization - only changed messages trigger re-renders
    // CRITICAL: AI SDK mutates objects in-place, so we MUST create a new reference
    // for Jotai to detect the change (it uses Object.is() for comparison)
    // We need to deep clone the message because:
    // 1. msg object itself is mutated in-place
    // 2. msg.parts array is mutated in-place
    // 3. Individual part objects inside parts are mutated in-place
    const lastMessageId = newIds[newIds.length - 1] ?? null
    for (const msg of messages) {
      const messageKey = getPerChatMessageKey(currentSubChatId, msg.id)
      const currentAtomValue = get(messageAtomFamily(messageKey))
      const isLastMessage = msg.id === lastMessageId

      // CRITICAL FIX: Also update if atom is null (not yet populated)
      // Always refresh the last message because AI SDK can mutate non-last parts
      // of the current streaming assistant message without changing the last part.
      // (It is refreshed whatever the check says, so the check and its serialising are skipped for it.)
      if (isLastMessage || !currentAtomValue || hasMessageChanged(currentSubChatId, msg.id, msg)) {
        // New message object and parts array; new part objects except settled tool parts
        const clonedMsg = {
          ...msg,
          parts: storedParts(msg.parts, currentAtomValue?.parts),
        }
        set(messageAtomFamily(messageKey), clonedMsg)
      }
    }

    // Cleanup removed message atoms to prevent memory leaks
    const newIdsSet = new Set(newIds)
    const previousIds = activeMessageIdsByChat.get(currentSubChatId) ?? new Set()
    for (const oldId of previousIds) {
      if (!newIdsSet.has(oldId)) {
        // Message was removed - cleanup its atom and caches
        messageAtomFamily.remove(getPerChatMessageKey(currentSubChatId, oldId))
        previousMessageState.delete(`${currentSubChatId}:${oldId}`)
        assistantIdsPerChatCache.delete(`${currentSubChatId}:${oldId}`)
        isLastMessagePerChatAtomFamily.remove(`${currentSubChatId}:${oldId}`)
        assistantIdsPerChatAtomFamily.remove(`${currentSubChatId}:${oldId}`)
        isLastUserMessagePerChatAtomFamily.remove(`${currentSubChatId}:${oldId}`)
        rollbackTargetPerChatAtomFamily.remove(`${currentSubChatId}:${oldId}`)
      }
    }

    // Update active IDs tracking
    activeMessageIdsByChat.set(currentSubChatId, newIdsSet)
    lastSyncedByChat.set(currentSubChatId, { messages: messages.slice(), updateGlobal })

    // Legacy global streaming state: update only for active pane.
    if (updateGlobal) {
      if (status === "streaming" || status === "submitted") {
        const lastId = newIds[newIds.length - 1] ?? null
        set(streamingMessageIdAtom, lastId)
      } else {
        set(streamingMessageIdAtom, null)
      }
    }

  }
)

// ============================================================================
// CLEANUP - For clearing store when switching chats
// ============================================================================

// Clear all caches for a specific subChat (call when unmounting/switching)
export function clearSubChatCaches(subChatId: string): {
  messageIds: string[]
  toolCallIds: string[]
} {
  const clearedMessageIds: string[] = []
  const clearedToolCallIds = new Set<string>()

  // Clear message atoms
  const activeIds = activeMessageIdsByChat.get(subChatId)
  if (activeIds) {
    for (const id of activeIds) {
      const messageKey = getPerChatMessageKey(subChatId, id)
      const message = appStore.get(messageAtomFamily(messageKey))
      clearedMessageIds.push(id)

      for (const part of message?.parts || []) {
        if (typeof part?.toolCallId === "string" && part.toolCallId.length > 0) {
          clearedToolCallIds.add(part.toolCallId)
        }
      }

      messageAtomFamily.remove(messageKey)
      previousMessageState.delete(`${subChatId}:${id}`)
      assistantIdsPerChatCache.delete(`${subChatId}:${id}`)
      isLastMessagePerChatAtomFamily.remove(`${subChatId}:${id}`)
      assistantIdsPerChatAtomFamily.remove(`${subChatId}:${id}`)
      isLastUserMessagePerChatAtomFamily.remove(`${subChatId}:${id}`)
      rollbackTargetPerChatAtomFamily.remove(`${subChatId}:${id}`)
    }
    activeMessageIdsByChat.delete(subChatId)
  }

  lastSyncedByChat.delete(subChatId)

  // Clear other caches
  planFileOpsPerChatAtomFamily.remove(subChatId)
  userMessageIdsPerChatCache.delete(subChatId)
  leadingAssistantIdsCache.delete(subChatId)
  messageGroupsPerChatCache.delete(subChatId)

  return {
    messageIds: clearedMessageIds,
    toolCallIds: Array.from(clearedToolCallIds),
  }
}

// Clear all caches (call on app reset/logout)
export function clearAllCaches() {
  for (const subChatId of activeMessageIdsByChat.keys()) {
    clearSubChatCaches(subChatId)
  }
}

// ============================================================================
// TTS PLAYBACK RATE - For PlayButton
// ============================================================================
// Stored in localStorage and accessible via Jotai atom.
// This allows PlayButton to manage its own state without passing callbacks
// through props (which would break memoization).

export const PLAYBACK_SPEEDS = [1, 2, 3] as const
export type PlaybackSpeed = (typeof PLAYBACK_SPEEDS)[number]

// Atom with localStorage persistence
export const ttsPlaybackRateAtom = atom<PlaybackSpeed>(
  // Initial value from localStorage
  (() => {
    if (typeof window !== "undefined") {
      const saved = localStorage.getItem("tts-playback-rate")
      if (saved && PLAYBACK_SPEEDS.includes(Number(saved) as PlaybackSpeed)) {
        return Number(saved) as PlaybackSpeed
      }
    }
    return 1
  })()
)

// Write atom that also persists to localStorage
export const setTtsPlaybackRateAtom = atom(
  null,
  (_get, set, rate: PlaybackSpeed) => {
    set(ttsPlaybackRateAtom, rate)
    if (typeof window !== "undefined") {
      localStorage.setItem("tts-playback-rate", String(rate))
    }
  }
)
