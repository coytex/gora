/**
 * One-time migration of the pre-dock panel keys into `gora:dock:v1`
 * (spec section 6). Pure over an injected IO so it can be tested without
 * localStorage; the browser IO lives in dock-atoms.ts.
 *
 * - `overview:sidebarOpen` → the right dock is open;
 * - `overview:sidebarTab` → the active tab of the upper half;
 * - `backgroundTasks:open` → the «Фоновые задачи» section is expanded;
 * - `terminal-sidebar-open-by-chat` → the «Терминал» section is expanded and
 *   the right dock open (for the chat that was selected in this window);
 * - widths and heights carry over (`overview:sidebarWidth`, `terminal-bottom-height`
 *   becomes the height of the «Терминал» section);
 * - display-mode (`*DisplayMode`) and widget keys are dropped.
 *
 * Idempotent and safe to interrupt: the new key is written (and read back)
 * before any old key is removed; once the new key exists the carry step never
 * runs again, so a run cut short after the write only finishes the cleanup.
 */
import {
  type DockLayout,
  type DockStore,
  type UpperTabId,
  clampSavedSectionHeight,
  clampSavedWidth,
  defaultDockLayout,
} from "./dock-model"

export type LegacyScope = "window" | "plain"

export interface LegacyKey {
  key: string
  /** `window`: `${windowId}:${profileKey}:${key}` (atomWithWindowStorage); `plain`: the bare key. */
  scope: LegacyScope
}

export interface DockMigrationIO {
  /** Raw `gora:dock:v1` of the current profile, or null. */
  readTarget(): string | null
  /** Write raw `gora:dock:v1`; throws when the write fails (quota). */
  writeTarget(value: string): void
  readLegacy(key: LegacyKey): string | null
  removeLegacy(key: LegacyKey): void
}

/** Old keys whose values move into the dock layout. */
export const DOCK_LEGACY_MOVED: readonly LegacyKey[] = [
  { key: "overview:sidebarOpen", scope: "window" },
  { key: "overview:sidebarTab", scope: "window" },
  { key: "backgroundTasks:open", scope: "window" },
  { key: "terminal-sidebar-open-by-chat", scope: "window" },
  { key: "overview:sidebarWidth", scope: "plain" },
  { key: "terminal-bottom-height", scope: "plain" },
]

/** Old keys that are only dropped: display modes, widget settings, the old open states and panel widths. */
export const DOCK_LEGACY_DROPPED: readonly LegacyKey[] = [
  { key: "agents:diffViewDisplayMode", scope: "plain" },
  { key: "agents:fileViewerDisplayMode", scope: "plain" },
  { key: "terminal-display-mode", scope: "plain" },
  { key: "overview:widgetVisibility", scope: "plain" },
  { key: "overview:widgetOrder", scope: "plain" },
  { key: "overview:expandedWidgetWidth", scope: "plain" },
  { key: "overview:expandedSections", scope: "plain" },
  { key: "overview:unifiedEnabled", scope: "plain" },
  { key: "backgroundTasks:width", scope: "plain" },
  { key: "terminal-sidebar-width", scope: "plain" },
  { key: "agents-diff-sidebar-width", scope: "plain" },
  { key: "agents-changes-panel-width", scope: "plain" },
  { key: "agents-changes-panel-collapsed", scope: "plain" },
  { key: "agents-plan-sidebar-width", scope: "plain" },
  { key: "agents-preview-sidebar-width", scope: "plain" },
  { key: "agents:fileViewerSidebarWidth", scope: "plain" },
  { key: "agents:diffSidebarOpen", scope: "window" },
  { key: "agents-diff-sidebar-open", scope: "window" },
  { key: "agents:planSidebarOpen", scope: "window" },
  { key: "agents-preview-sidebar-open", scope: "window" },
]

/** Read only, never removed: which chat the window had selected. */
export const SELECTED_CHAT_KEY: LegacyKey = { key: "agents:selectedChatId", scope: "window" }

function parse(raw: string | null): unknown {
  if (raw === null) return undefined
  try {
    return JSON.parse(raw)
  } catch {
    return undefined
  }
}

function readJson(io: DockMigrationIO, key: LegacyKey): unknown {
  try {
    return parse(io.readLegacy(key))
  } catch {
    return undefined
  }
}

const OLD_TAB: Record<string, UpperTabId> = { details: "details", files: "files", preview: "preview" }

/** The layout the old keys describe, or null when none of them is present. */
export function layoutFromLegacy(io: DockMigrationIO): DockLayout | null {
  const sidebarOpen = readJson(io, DOCK_LEGACY_MOVED[0])
  const sidebarTab = readJson(io, DOCK_LEGACY_MOVED[1])
  const tasksOpen = readJson(io, DOCK_LEGACY_MOVED[2])
  const terminalByChat = readJson(io, DOCK_LEGACY_MOVED[3])
  const sidebarWidth = readJson(io, DOCK_LEGACY_MOVED[4])
  const bottomHeight = readJson(io, DOCK_LEGACY_MOVED[5])
  const found = [sidebarOpen, sidebarTab, tasksOpen, terminalByChat, sidebarWidth, bottomHeight].some(
    (v) => v !== undefined,
  )
  if (!found) return null

  const layout = defaultDockLayout()
  if (typeof sidebarOpen === "boolean") layout.right.open = sidebarOpen
  if (typeof sidebarTab === "string" && OLD_TAB[sidebarTab]) layout.right.activeUpper = OLD_TAB[sidebarTab]
  if (typeof tasksOpen === "boolean") {
    layout.sections.tasks.open = tasksOpen
    // The old «Фоновые» was its own sidebar: an open one keeps the dock visible.
    if (tasksOpen) layout.right.open = true
  }
  if (terminalByChat && typeof terminalByChat === "object") {
    const selected = readJson(io, SELECTED_CHAT_KEY)
    if (typeof selected === "string" && (terminalByChat as Record<string, unknown>)[selected] === true) {
      layout.sections.terminal.open = true
      layout.right.open = true
    }
  }
  if (typeof sidebarWidth === "number" && Number.isFinite(sidebarWidth)) layout.right.width = clampSavedWidth(sidebarWidth)
  if (typeof bottomHeight === "number" && Number.isFinite(bottomHeight)) layout.sections.terminal.height = clampSavedSectionHeight(bottomHeight)
  return layout
}

export interface DockMigrationResult {
  /** The new key was written by this run. */
  carried: boolean
  /** This run carried values of the old panels over: the owner used them, so the one-time hint is due. */
  seeded?: true
  /** Old keys removed by this run. */
  removed: string[]
  /** The write failed: nothing was removed, the next run tries again. */
  error?: string
}

export interface DockMigrationOptions {
  /** Remove the old keys after the new one is written (default true). */
  removeLegacy?: boolean
}

export function migrateDockStorage(io: DockMigrationIO, options: DockMigrationOptions = {}): DockMigrationResult {
  const removeLegacy = options.removeLegacy ?? true
  let carried = false
  let seeded = false
  if (io.readTarget() === null) {
    const seed = layoutFromLegacy(io)
    const store: DockStore = seed ? { v: 1, projects: {}, seed } : { v: 1, projects: {} }
    try {
      io.writeTarget(JSON.stringify(store))
    } catch (error) {
      return { carried: false, removed: [], error: String(error) }
    }
    if (io.readTarget() === null) return { carried: false, removed: [], error: "write did not persist" }
    carried = true
    seeded = seed !== null
  }
  const removed: string[] = []
  const done = (): DockMigrationResult => (seeded ? { carried, seeded: true, removed } : { carried, removed })
  if (!removeLegacy) return done()
  for (const key of [...DOCK_LEGACY_MOVED, ...DOCK_LEGACY_DROPPED]) {
    try {
      // Removal also clears other windows' copies, so it runs even when this window has none.
      const present = io.readLegacy(key) !== null
      io.removeLegacy(key)
      if (present) removed.push(key.key)
    } catch {
      // A failed removal is retried on the next run; the new key is already in place.
    }
  }
  return done()
}
