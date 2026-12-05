/**
 * Centralized action system for Agents
 * Actions can be triggered via hotkeys or UI buttons
 */

import { translate } from "../../../lib/i18n"
import type { SettingsTab } from "../../../lib/atoms"
import { DOCK_TAB_SHORTCUTS } from "../../../lib/hotkeys/shortcut-registry"
import type { DockShortcutTab } from "../../../lib/hotkeys/types"
import { appStore } from "../../../lib/jotai-store"
import { dockDispatchAtom, dockScopeAtom, dockStateAtomFamily } from "../../dock/dock-atoms"
import { dockV2CollapseAtom } from "../../dock/dock-v2-runtime"
import {
  DOCK_ELEMENT_SELECTOR,
  RIGHT_DOCK_SELECTOR,
  type DockId,
  type DockView,
  resolveDock,
} from "../../dock/dock-model"
import type { DesktopView } from "../atoms"

// ============================================================================
// TYPES
// ============================================================================

export type AgentActionSource = "hotkey" | "ui_button" | "context-menu"

export type AgentActionCategory = "general" | "navigation" | "chat" | "view"

export interface AgentActionContext {
  // Navigation
  setSelectedChatId?: (id: string | null) => void
  setSelectedDraftId?: (id: string | null) => void
  setShowNewChatForm?: (show: boolean) => void
  setDesktopView?: (view: DesktopView) => void

  // UI states
  setSidebarOpen?: (open: boolean | ((prev: boolean) => boolean)) => void
  setSettingsActiveTab?: (tab: SettingsTab) => void
  setFileSearchDialogOpen?: (open: boolean) => void
  toggleChatSearch?: () => void

  // Data
  selectedChatId?: string | null
}

export interface AgentActionResult {
  success: boolean
  error?: string
}

export type AgentActionHandler = (
  context: AgentActionContext,
  source: AgentActionSource,
) => Promise<AgentActionResult> | AgentActionResult

export interface AgentActionDefinition {
  id: string
  label: string
  description?: string
  category: AgentActionCategory
  hotkey?: string | string[]
  handler: AgentActionHandler
  isAvailable?: (context: AgentActionContext) => boolean
}

// ============================================================================
// ACTION HANDLERS
// ============================================================================

const openShortcutsAction: AgentActionDefinition = {
  id: "open-shortcuts",
  label: "Keyboard shortcuts",
  description: "Show all keyboard shortcuts",
  category: "general",
  hotkey: "?",
  handler: async (context) => {
    // Open settings page on Keyboard tab
    context.setSettingsActiveTab?.("keyboard")
    context.setDesktopView?.("settings")
    context.setSidebarOpen?.(true)
    return { success: true }
  },
}

const createNewAgentAction: AgentActionDefinition = {
  id: "create-new-agent",
  label: "New chat",
  description: "Start a new chat in the current project",
  category: "general",
  hotkey: "cmd+n",
  handler: async (context) => {
    console.log("[Action] create-new-agent handler called")
    // Clear selected chat
    context.setSelectedChatId?.(null)
    // Clear selected draft so form starts empty
    context.setSelectedDraftId?.(null)
    // Explicitly show new chat form
    context.setShowNewChatForm?.(true)
    // Close the settings view
    context.setDesktopView?.(null)
    return { success: true }
  },
}

const openSettingsAction: AgentActionDefinition = {
  id: "open-settings",
  label: "Settings",
  description: "Open settings page",
  category: "general",
  hotkey: ["cmd+,", "ctrl+,"],
  handler: async (context) => {
    context.setSettingsActiveTab?.("preferences")
    context.setDesktopView?.("settings")
    context.setSidebarOpen?.(true)
    return { success: true }
  },
}

const toggleSidebarAction: AgentActionDefinition = {
  id: "toggle-sidebar",
  label: "Toggle sidebar",
  description: "Show/hide left sidebar",
  category: "view",
  hotkey: ["cmd+\\", "ctrl+\\"],
  handler: async (context) => {
    context.setSidebarOpen?.((prev) => !prev)
    return { success: true }
  },
}

const toggleChatSearchAction: AgentActionDefinition = {
  id: "toggle-chat-search",
  label: "Search messages",
  description: "Search through chat history",
  category: "view",
  hotkey: ["cmd+f", "ctrl+f"],
  handler: async (context) => {
    context.toggleChatSearch?.()
    return { success: true }
  },
}

const openKanbanAction: AgentActionDefinition = {
  id: "open-kanban",
  label: "Open Kanban board",
  description: "Open the Kanban board view",
  category: "view",
  hotkey: "cmd+shift+k",
  handler: async (context) => {
    // Clear selected chat, draft, and new form state to show Kanban view
    context.setSelectedChatId?.(null)
    context.setSelectedDraftId?.(null)
    context.setShowNewChatForm?.(false)
    // Close the settings view
    context.setDesktopView?.(null)
    return { success: true }
  },
}

const openInEditorAction: AgentActionDefinition = {
  id: "open-in-editor",
  label: "Open in editor",
  description: "Open worktree in preferred editor",
  category: "general",
  hotkey: "cmd+o",
  handler: async () => {
    // Handled by the info-section component via event dispatch
    window.dispatchEvent(new CustomEvent("open-in-editor"))
    return { success: true }
  },
}

const openFileInEditorAction: AgentActionDefinition = {
  id: "open-file-in-editor",
  label: "Open file in editor",
  description: "Open currently previewed file in preferred editor",
  category: "general",
  hotkey: "cmd+shift+o",
  handler: async () => {
    window.dispatchEvent(new CustomEvent("open-file-in-editor"))
    return { success: true }
  },
}

const fileSearchAction: AgentActionDefinition = {
  id: "file-search",
  label: "Go to file",
  description: "Search and open a file in the project",
  category: "navigation",
  hotkey: "cmd+p",
  handler: async (context) => {
    context.setFileSearchDialogOpen?.(true)
    return { success: true }
  },
}

/**
 * ⌘J: the «Терминал» section of the right dock of the chat on screen (spec section 4): expands it, opening the dock
 * when it is closed, or collapses it when it is on screen. The hotkey manager runs it for the shortcut-registry id
 * "toggle-terminal", so the key can be reassigned; no component listens to the key itself.
 */
const toggleTerminalAction: AgentActionDefinition = {
  id: "toggle-terminal",
  label: "Toggle terminal",
  description: "Show/hide the terminal in the right dock",
  category: "view",
  hotkey: "cmd+j",
  handler: async (context) => {
    if (!context.selectedChatId) return { success: false, error: "No chat selected" }
    appStore.set(dockDispatchAtom, { type: "toggle", tab: "terminal" })
    return { success: true }
  },
}

/** ⌘⇧\: the right dock of the chat on screen. Runs through the registry id "toggle-details". */
const toggleDetailsAction: AgentActionDefinition = {
  id: "toggle-details",
  get label() { return translate("chat.dock.rightPanel") },
  description: "Show/hide the right dock",
  category: "view",
  hotkey: "cmd+shift+\\",
  handler: async () => {
    appStore.set(dockDispatchAtom, { type: "toggleDock", dock: "right" })
    return { success: true }
  },
}

/**
 * Rule 12: Esc stops the stream only with the focus in the chat (its messages, input, header) or on the page itself
 * (a click on message text leaves the focus there). The docks, the projects list and the titlebar keep their Esc.
 */
export function isChatEscapeTarget(
  target: EventTarget | null,
  doc: Document | null = typeof document === "undefined" ? null : document,
): boolean {
  if (!target) return true
  if (doc && (target === doc || target === doc.body || target === doc.documentElement)) return true
  if (typeof window !== "undefined" && target === window) return true
  if (!(target instanceof Element)) return false
  if (target.closest(DOCK_ELEMENT_SELECTOR)) return false
  return !!target.closest("[data-dock-chat]")
}

/** The dock that holds the focus, if any. */
export function focusedDock(doc: Document | null = typeof document === "undefined" ? null : document): DockId | null {
  const active = doc?.activeElement
  if (!(active instanceof Element)) return null
  if (active.closest(RIGHT_DOCK_SELECTOR)) return "right"
  return null
}

/**
 * Which dock ⌘⇧↩ toggles: the maximized one back, else the right dock (maximizing a closed one opens it); it is the
 * only dock. Pure.
 */
export function dockMaximizeTarget(view: Pick<DockView, "maximized">, _focused: DockId | null): DockId {
  return view.maximized ?? "right"
}

/** ⌘⌥<digit> shows the tab, or hides its container (the dock, or the tab's section) when it is on screen (rule 4). */
function dockTabAction(tab: DockShortcutTab): AgentActionDefinition {
  const ids = DOCK_TAB_SHORTCUTS[tab]
  return {
    id: ids.open,
    label: `Toggle dock tab ${tab}`,
    category: "view",
    handler: async () => {
      appStore.set(dockDispatchAtom, { type: "toggle", tab })
      return { success: true }
    },
  }
}

const DOCK_SHORTCUT_TAB_IDS = Object.keys(DOCK_TAB_SHORTCUTS) as DockShortcutTab[]

const dockTabActions: AgentActionDefinition[] = DOCK_SHORTCUT_TAB_IDS.map((tab) => dockTabAction(tab))

/** ⌘⇧↩: maximize the dock in use, or bring the maximized one back (spec section 2, «Развёрнуто»). */
const dockMaximizeAction: AgentActionDefinition = {
  id: "dock-maximize",
  label: "Maximize dock",
  description: "Maximize the dock or bring it back",
  category: "view",
  handler: async () => {
    const scope = appStore.get(dockScopeAtom)
    const view = resolveDock(appStore.get(dockStateAtomFamily(scope.projectKey)), scope.ctx)
    appStore.set(dockDispatchAtom, { type: "toggleMaximize", dock: dockMaximizeTarget(view, focusedDock()) })
    return { success: true }
  },
}

/** ⌘⌥P: «Превью», the letter key next to ⌘⌥5. Shows the tab, or hides the dock when it is on screen. */
const dockPreviewQuickAction: AgentActionDefinition = {
  id: "dock-preview-quick",
  label: "Toggle dock tab preview",
  category: "view",
  handler: async () => {
    appStore.set(dockDispatchAtom, { type: "toggle", tab: "preview" })
    return { success: true }
  },
}

/** ⌘⌥\\: fold the focused group of the dock to an icon rail (the engine finds the group). */
const dockCollapseGroupAction: AgentActionDefinition = {
  id: "dock-collapse-group",
  label: "Fold dock group to a rail",
  category: "view",
  handler: async () => {
    const scope = appStore.get(dockScopeAtom)
    appStore.set(dockV2CollapseAtom, { projectKey: scope.projectKey, nonce: Date.now() })
    return { success: true }
  },
}

/** Every dock action; the hotkey manager runs them for the registry ids of the same name (remappable keys). */
export const DOCK_ACTION_IDS: ReadonlySet<string> = new Set([
  "toggle-terminal",
  "toggle-details",
  "dock-maximize",
  "dock-preview-quick",
  "dock-collapse-group",
  ...dockTabActions.map((a) => a.id),
])

// ============================================================================
// ACTION REGISTRY
// ============================================================================

export const AGENT_ACTIONS: Record<string, AgentActionDefinition> = {
  "open-shortcuts": openShortcutsAction,
  "create-new-agent": createNewAgentAction,
  "open-settings": openSettingsAction,
  "toggle-sidebar": toggleSidebarAction,
  "toggle-chat-search": toggleChatSearchAction,
  "open-kanban": openKanbanAction,
  "open-in-editor": openInEditorAction,
  "open-file-in-editor": openFileInEditorAction,
  "file-search": fileSearchAction,
  "toggle-terminal": toggleTerminalAction,
  "toggle-details": toggleDetailsAction,
  "dock-maximize": dockMaximizeAction,
  "dock-preview-quick": dockPreviewQuickAction,
  "dock-collapse-group": dockCollapseGroupAction,
  ...Object.fromEntries(dockTabActions.map((a) => [a.id, a])),
}

export function getAgentAction(id: string): AgentActionDefinition | undefined {
  return AGENT_ACTIONS[id]
}

export function getAvailableAgentActions(
  context: AgentActionContext,
): AgentActionDefinition[] {
  return Object.values(AGENT_ACTIONS).filter((action) => {
    if (action.isAvailable) {
      return action.isAvailable(context)
    }
    return true
  })
}

export async function executeAgentAction(
  actionId: string,
  context: AgentActionContext,
  source: AgentActionSource,
): Promise<AgentActionResult> {
  const action = AGENT_ACTIONS[actionId]

  if (!action) {
    return { success: false, error: `Action ${actionId} not found` }
  }

  if (action.isAvailable && !action.isAvailable(context)) {
    return { success: false, error: `Action ${actionId} not available` }
  }

  try {
    return await action.handler(context, source)
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : "Unknown error",
    }
  }
}
