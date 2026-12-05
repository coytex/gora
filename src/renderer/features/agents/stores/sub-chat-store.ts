import { create } from "zustand"
import { useMessageQueueStore } from "./message-queue-store"
import { agentChatStore } from "./agent-chat-store"
import { isLocalProfile } from "../../../lib/runtime-target"
import { windowLegacyStorageKey, windowProfileStorageKey } from "../../../lib/window-storage"
import { clearTaskSnapshotCache } from "../ui/agent-task-tools"
import { clearSubChatRuntimeCaches } from "./sub-chat-runtime-cleanup"
import { getDefaultRatios, addPaneRatio, removePaneRatio } from "../atoms"

const MAX_SPLIT_PANES = 4

/**
 * Per-window sub-chat navigation state: which chat is shown, which tabs are
 * open, active, pinned or split. Sub-chat names, modes and timestamps are not
 * here — the `chats.get` React Query cache is their single source
 * (lib/sub-chat-state).
 */
interface AgentSubChatStore {
  // Current parent chat context
  chatId: string | null

  // State
  activeSubChatId: string | null // Currently selected tab
  openSubChatIds: string[] // Open tabs (preserves order)
  pinnedSubChatIds: string[] // Pinned sub-chats
  splitPaneIds: string[] // Ordered IDs of panes in split group (empty = no split)
  splitRatios: number[] // Per-pane width ratios summing to 1.0

  // Actions
  setChatId: (chatId: string | null) => void
  setActiveSubChat: (subChatId: string) => void
  setOpenSubChats: (subChatIds: string[]) => void
  addToOpenSubChats: (subChatId: string) => void
  removeFromOpenSubChats: (subChatId: string) => void
  togglePinSubChat: (subChatId: string) => void
  addToSplit: (subChatId: string) => void
  removeFromSplit: (subChatId: string) => void
  closeSplit: () => void
  setSplitRatios: (ratios: number[]) => void
  initSplitFromWindow: (paneIds: string[]) => void
  reset: () => void
}

// localStorage helpers - store open tabs, active tab, and pinned tabs
// Prefixed with windowId and profile key (`${windowId}:${profileKey}:…`) to
// isolate state per Electron window and per runtime profile (server-runtime S10)
type SubChatStorageType = "open" | "active" | "pinned" | "split" | "splitOrigin" | "splitPanes" | "splitRatios"

const getStorageKey = (chatId: string, type: SubChatStorageType) =>
  windowProfileStorageKey(`agent-${type}-sub-chats-${chatId}`)

// Pre-namespacing key (`${windowId}:agent-…`), migrated once for the local profile
const getLegacyWindowStorageKey = (chatId: string, type: SubChatStorageType) =>
  windowLegacyStorageKey(`agent-${type}-sub-chats-${chatId}`)

const getLegacyStorageKey = (chatId: string, type: SubChatStorageType) =>
  `agent-${type}-sub-chats-${chatId}`

// Custom event for notifying other components when open sub-chats change
export const OPEN_SUB_CHATS_CHANGE_EVENT = "open-sub-chats-change"

// Debounce timer to avoid rapid-fire events
let openSubChatsChangeTimer: ReturnType<typeof setTimeout> | null = null

const saveToLS = (chatId: string, type: SubChatStorageType, value: unknown) => {
  if (typeof window === "undefined") return
  localStorage.setItem(getStorageKey(chatId, type), JSON.stringify(value))
  // A legacy value that was never read must not resurface on a later read.
  if (isLocalProfile()) localStorage.removeItem(getLegacyWindowStorageKey(chatId, type))
  // Dispatch debounced event when open sub-chats change so sidebar can update
  if (type === "open") {
    if (openSubChatsChangeTimer) clearTimeout(openSubChatsChangeTimer)
    openSubChatsChangeTimer = setTimeout(() => {
      window.dispatchEvent(new CustomEvent(OPEN_SUB_CHATS_CHANGE_EVENT))
      openSubChatsChangeTimer = null
    }, 50)
  }
}

// Find data from old numeric window IDs (e.g., "1:agent-open-sub-chats-xxx")
const findNumericWindowIdValue = (legacyKey: string, targetKey: string): string | null => {
  // Only migrate for "main" window
  if (!targetKey.startsWith("main:")) return null

  for (let i = 0; i < localStorage.length; i++) {
    const storageKey = localStorage.key(i)
    if (!storageKey) continue

    // Check if this key matches pattern: <number>:<legacyKey>
    const match = storageKey.match(/^(\d+):(.+)$/)
    if (match && match[2] === legacyKey) {
      const value = localStorage.getItem(storageKey)
      if (value !== null) {
        console.log(`[SubChatStore] Migrated from numeric ID: ${storageKey} to ${targetKey}`)
        return value
      }
    }
  }
  return null
}

/**
 * Local profile only: the value a key had before profile namespacing — the
 * window-scoped key (moved, so this runs once), else the older numeric-window
 * and un-prefixed keys. Server profiles never read legacy keys.
 */
const loadLegacyFromLS = (chatId: string, type: SubChatStorageType, key: string): string | null => {
  if (!isLocalProfile()) return null
  const legacyWindowKey = getLegacyWindowStorageKey(chatId, type)
  const windowStored = localStorage.getItem(legacyWindowKey)
  if (windowStored !== null) {
    localStorage.setItem(key, windowStored)
    localStorage.removeItem(legacyWindowKey)
    console.log(`[SubChatStore] Migrated ${legacyWindowKey} to ${key}`)
    return windowStored
  }

  const legacyKey = getLegacyStorageKey(chatId, type)
  // Migration 1: check for old numeric window ID keys
  const numericValue = findNumericWindowIdValue(legacyKey, legacyWindowKey)
  if (numericValue !== null) {
    localStorage.setItem(key, numericValue)
    return numericValue
  }

  // Migration 2: check legacy key without any window prefix
  const legacyStored = localStorage.getItem(legacyKey)
  if (legacyStored !== null) {
    localStorage.setItem(key, legacyStored)
    console.log(`[SubChatStore] Migrated ${legacyKey} to ${key}`)
    return legacyStored
  }
  return null
}

const loadFromLS = <T>(chatId: string, type: SubChatStorageType, fallback: T): T => {
  if (typeof window === "undefined") return fallback
  try {
    const key = getStorageKey(chatId, type)
    let stored = localStorage.getItem(key)
    if (stored === null) stored = loadLegacyFromLS(chatId, type, key)
    return stored ? JSON.parse(stored) : fallback
  } catch {
    return fallback
  }
}

/**
 * Open sub-chat ids persisted for a chat (same key scheme and migration as the
 * store), for the sidebar / kanban "open tabs" indicators.
 */
export const readOpenSubChatIds = (chatId: string): string[] => {
  const ids = loadFromLS<unknown>(chatId, "open", [])
  return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : []
}

/** The sub-chat a chat last had shown (same key scheme as the store), for warming the cache before the chat opens. */
export const readActiveSubChatId = (chatId: string): string | null => {
  const id = loadFromLS<unknown>(chatId, "active", null)
  return typeof id === "string" ? id : null
}

export const useAgentSubChatStore = create<AgentSubChatStore>((set, get) => ({
  chatId: null,
  activeSubChatId: null,
  openSubChatIds: [],
  pinnedSubChatIds: [],
  splitPaneIds: [],
  splitRatios: [],

  setChatId: (chatId) => {
    if (!chatId) {
      set({
        chatId: null,
        activeSubChatId: null,
        openSubChatIds: [],
        pinnedSubChatIds: [],
        splitPaneIds: [],
        splitRatios: [],
      })
      return
    }

    // Load open/active/pinned IDs from localStorage
    const openSubChatIds = loadFromLS<string[]>(chatId, "open", [])
    const activeSubChatId = loadFromLS<string | null>(chatId, "active", null)
    const pinnedSubChatIds = loadFromLS<string[]>(chatId, "pinned", [])

    // Load split panes — migrate from old splitSubChatId/splitOriginId if needed
    let splitPaneIds = loadFromLS<string[]>(chatId, "splitPanes", [])
    if (splitPaneIds.length === 0) {
      const oldSplit = loadFromLS<string | null>(chatId, "split", null)
      const oldOrigin = loadFromLS<string | null>(chatId, "splitOrigin", null)
      if (oldSplit && oldOrigin) {
        splitPaneIds = [oldOrigin, oldSplit]
        saveToLS(chatId, "splitPanes", splitPaneIds)
      }
    }

    // Validate splitPaneIds against openSubChatIds and pane cap
    splitPaneIds = splitPaneIds
      .filter(id => openSubChatIds.includes(id))
      .slice(0, MAX_SPLIT_PANES)
    if (splitPaneIds.length < 2) splitPaneIds = []

    // Load per-chat ratios, reset if length doesn't match pane count
    let splitRatios = loadFromLS<number[]>(chatId, "splitRatios", [])
    if (splitRatios.length !== splitPaneIds.length) {
      splitRatios = getDefaultRatios(splitPaneIds.length)
    }

    set({ chatId, openSubChatIds, activeSubChatId, pinnedSubChatIds, splitPaneIds, splitRatios })
  },

  setActiveSubChat: (subChatId) => {
    const { chatId } = get()
    // Split group is independent — navigating tabs never touches it.
    // Split view shows automatically when active tab is part of the group.
    set({ activeSubChatId: subChatId })
    if (chatId) saveToLS(chatId, "active", subChatId)
  },

  setOpenSubChats: (subChatIds) => {
    const { chatId } = get()
    set({ openSubChatIds: subChatIds })
    if (chatId) saveToLS(chatId, "open", subChatIds)
  },

  addToOpenSubChats: (subChatId) => {
    const { openSubChatIds, chatId } = get()
    if (openSubChatIds.includes(subChatId)) return
    const newIds = [...openSubChatIds, subChatId]
    set({ openSubChatIds: newIds })
    if (chatId) saveToLS(chatId, "open", newIds)
  },

  removeFromOpenSubChats: (subChatId) => {
    const { openSubChatIds, activeSubChatId, chatId, splitPaneIds, splitRatios } = get()
    const newIds = openSubChatIds.filter((id) => id !== subChatId)

    // If closing active tab, switch to last remaining tab
    let newActive = activeSubChatId
    if (activeSubChatId === subChatId) {
      newActive = newIds[newIds.length - 1] || null
    }

    // If closing a tab in the split group, remove it and update ratios
    let newSplitPaneIds = splitPaneIds
    let newRatios = splitRatios
    if (splitPaneIds.includes(subChatId)) {
      const removeIdx = splitPaneIds.indexOf(subChatId)
      newSplitPaneIds = splitPaneIds.filter((id) => id !== subChatId)
      newRatios = removePaneRatio(splitRatios, removeIdx)
      if (newSplitPaneIds.length < 2) { newSplitPaneIds = []; newRatios = [] }
    }

    set({ openSubChatIds: newIds, activeSubChatId: newActive, splitPaneIds: newSplitPaneIds, splitRatios: newRatios })
    if (chatId) {
      saveToLS(chatId, "open", newIds)
      saveToLS(chatId, "active", newActive)
      if (newSplitPaneIds !== splitPaneIds) {
        saveToLS(chatId, "splitPanes", newSplitPaneIds)
        saveToLS(chatId, "splitRatios", newRatios)
      }
    }

    // Cleanup queue, Chat instance (which drops its status record), and task
    // snapshot cache to prevent memory leaks and race conditions
    // (QueueProcessor sending to closed subChat)
    useMessageQueueStore.getState().clearQueue(subChatId)
    clearSubChatRuntimeCaches(subChatId)
    agentChatStore.delete(subChatId)
    clearTaskSnapshotCache(subChatId)
  },

  togglePinSubChat: (subChatId) => {
    const { pinnedSubChatIds, chatId } = get()
    const newPinnedIds = pinnedSubChatIds.includes(subChatId)
      ? pinnedSubChatIds.filter((id) => id !== subChatId)
      : [...pinnedSubChatIds, subChatId]

    set({ pinnedSubChatIds: newPinnedIds })
    if (chatId) saveToLS(chatId, "pinned", newPinnedIds)
  },

  addToSplit: (subChatId) => {
    const { chatId, activeSubChatId, splitPaneIds, splitRatios, openSubChatIds } = get()
    if (subChatId === activeSubChatId) return
    if (splitPaneIds.includes(subChatId)) return

    let newPaneIds: string[]
    let newRatios: number[]
    if (splitPaneIds.length === 0) {
      // Start new split group: [active, new]
      if (!activeSubChatId) return
      newPaneIds = [activeSubChatId, subChatId]
      newRatios = getDefaultRatios(2)
    } else if (splitPaneIds.length < MAX_SPLIT_PANES) {
      newPaneIds = [...splitPaneIds, subChatId]
      newRatios = addPaneRatio(splitRatios.length === splitPaneIds.length ? splitRatios : getDefaultRatios(splitPaneIds.length))
    } else {
      return // Max split panes reached
    }

    // Ensure the new pane is in open tabs
    let newOpenIds = openSubChatIds
    if (!openSubChatIds.includes(subChatId)) {
      newOpenIds = [...openSubChatIds, subChatId]
    }

    set({ splitPaneIds: newPaneIds, splitRatios: newRatios, openSubChatIds: newOpenIds })
    if (chatId) {
      saveToLS(chatId, "splitPanes", newPaneIds)
      saveToLS(chatId, "splitRatios", newRatios)
      if (newOpenIds !== openSubChatIds) saveToLS(chatId, "open", newOpenIds)
    }
  },

  removeFromSplit: (subChatId) => {
    const { chatId, splitPaneIds, splitRatios } = get()
    if (!splitPaneIds.includes(subChatId)) return

    const removeIdx = splitPaneIds.indexOf(subChatId)
    let newPaneIds = splitPaneIds.filter((id) => id !== subChatId)
    let newRatios = removePaneRatio(splitRatios, removeIdx)
    if (newPaneIds.length < 2) { newPaneIds = []; newRatios = [] }

    set({ splitPaneIds: newPaneIds, splitRatios: newRatios })
    if (chatId) {
      saveToLS(chatId, "splitPanes", newPaneIds)
      saveToLS(chatId, "splitRatios", newRatios)
    }
  },

  closeSplit: () => {
    const { chatId } = get()
    set({ splitPaneIds: [], splitRatios: [] })
    if (chatId) {
      saveToLS(chatId, "splitPanes", [])
      saveToLS(chatId, "splitRatios", [])
    }
  },

  setSplitRatios: (ratios) => {
    const { chatId } = get()
    set({ splitRatios: ratios })
    if (chatId) saveToLS(chatId, "splitRatios", ratios)
  },

  initSplitFromWindow: (paneIds) => {
    if (paneIds.length < 2) return
    const normalizedPaneIds = paneIds.slice(0, MAX_SPLIT_PANES)
    const { chatId, openSubChatIds } = get()
    // Add all pane IDs to open tabs
    const newOpenIds = [...openSubChatIds]
    for (const id of normalizedPaneIds) {
      if (!newOpenIds.includes(id)) newOpenIds.push(id)
    }
    const ratios = getDefaultRatios(normalizedPaneIds.length)
    set({
      openSubChatIds: newOpenIds,
      activeSubChatId: normalizedPaneIds[0],
      splitPaneIds: normalizedPaneIds,
      splitRatios: ratios,
    })
    if (chatId) {
      saveToLS(chatId, "open", newOpenIds)
      saveToLS(chatId, "active", normalizedPaneIds[0])
      saveToLS(chatId, "splitPanes", normalizedPaneIds)
      saveToLS(chatId, "splitRatios", ratios)
    }
  },

  reset: () => {
    set({
      chatId: null,
      activeSubChatId: null,
      openSubChatIds: [],
      pinnedSubChatIds: [],
      splitPaneIds: [],
      splitRatios: [],
    })
  },
}))
