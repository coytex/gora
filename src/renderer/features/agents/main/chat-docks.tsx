"use client"

/**
 * The chat's work row: the chat column and the dock (spec, section 2). The dock is the free layout (`DockEngine`): groups
 * of tabs the owner arranges, groups folded to icon rails whose tab peeks over the chat.
 *
 * `useChatDock` gives the chat view its own dock (by project, with the measured level), `ChatDocks` lays the row out
 * with `fitLayout` and renders `<DockFrameV2/>` with the engine. Only the visible chat view reports the scope, the level and the fit,
 * so a Hub chat kept alive behind the workspace never takes over the shared dock state.
 */
import { useAtomValue, useSetAtom } from "jotai"
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { type CustomHotkeysConfig, customHotkeysAtom } from "../../../lib/atoms"
import { DOCK_TAB_SHORTCUTS, getResolvedHotkey, hotkeyToDisplay } from "../../../lib/hotkeys/shortcut-registry"
import type { ShortcutActionId } from "../../../lib/hotkeys/types"
import { cn } from "../../../lib/utils"
import { dockLevelWriteAtom } from "../../dock/dock-atoms"
import { DOCK_TAB_ICONS } from "../../dock/dock-tab-icons"
import { chatDockFitAtom, dockProjectsFitOptionsAtom } from "../../dock/dock-fit-atoms"
import {
  type DockFit,
  type DockLevel,
  type DockView,
  type TabId,
  DOCK_ELEMENT_SELECTOR,
  DOCK_SIZES,
  chatMinFor,
  dockTab,
  fitLayout,
} from "../../dock/dock-model"
import { DockHint } from "../../dock/dock-hint"
import { translate } from "../../../lib/i18n"
import {
  placeAllOverlayNodes,
  useLastNonZeroSize,
} from "../../dock/dock-portal-host"
import type { DockTabItem } from "../../dock/dock-tab-strip"
import { DockEngine } from "../../dock/dock-engine"
import { DOCK_FRAME_MIN_WIDTH, DockFrameV2 } from "../../dock/dock-frame-v2"
import { applicableTabs } from "../../dock/dock-layout-v2"
import { dockV2LayoutAtomFamily } from "../../dock/dock-v2-atoms"
import { dockV2ShownAtom } from "../../dock/dock-v2-runtime"
import { DockHeaderActions } from "../../dock/dock-tab-strip"
import {
  BackgroundTasksActions,
  DockTabContent,
  TerminalSectionActions,
  useTerminalCount,
  type DockTabContext,
} from "../../dock/tabs"
import { type DockScopeInput, type UseDock, dockScopeFor, useDock, useDockScope } from "../../dock/use-dock"
import { NarrowSideSwitch } from "./dock-header-group"

// ============================================================================
// Shared with role E (agents-layout): fit in, fit out
// ============================================================================

// The atoms live in dock-fit-atoms (light, no tab bodies); re-exported for the existing imports
export {
  type ChatDockFoldFit,
  chatDockFitAtom,
  chatDockFoldFitAtom,
  chatDockOnScreenAtom,
  dockProjectsFitOptionsAtom,
} from "../../dock/dock-fit-atoms"

// ============================================================================
// Pure helpers
// ============================================================================

/**
 * ⌘⌥1…6 and ⌘⇧↩ (section 4) are bound in the shortcut registry and agents-actions (run by the agents hotkeys
 * manager), so the tooltips and the one-time hint may promise them.
 */
export const DOCK_KEYS_BOUND = true

/** The dock keys as the tooltips and the hint write them ("⌘⌥2"); empty for a key the owner unbound. */
export interface DockHotkeys {
  /** Tooltip shortcut of each tab: ⌘⌥1…6 and ⌘J (only the keys that work, so the ⌥⌘ digits once DOCK_KEYS_BOUND) */
  tabs: Readonly<Partial<Record<TabId, string>>>
  maximize?: string
  right: string
}

const NO_CUSTOM_HOTKEYS: CustomHotkeysConfig = { version: 1, bindings: {} }

/** A binding as a tooltip writes it, with the owner's own bindings (customHotkeysAtom) over the registry defaults. */
function resolvedHotkeyDisplay(id: ShortcutActionId, config: CustomHotkeysConfig): string {
  const hotkey = getResolvedHotkey(id, config)
  return hotkey ? hotkeyToDisplay(hotkey) : ""
}

/** The dock keys for a hotkeys config, so the hints always match what the keys do. Pure. */
export function dockHotkeysFor(config: CustomHotkeysConfig = NO_CUSTOM_HOTKEYS): DockHotkeys {
  const key = (id: ShortcutActionId) => resolvedHotkeyDisplay(id, config)
  const spec: Record<TabId, string> = {
    results: "",
    goal: "",
    structure: "",
    artifact: "",
    verify: "",
    details: key(DOCK_TAB_SHORTCUTS.details.open),
    changes: key(DOCK_TAB_SHORTCUTS.changes.open),
    files: key(DOCK_TAB_SHORTCUTS.files.open),
    tasks: key(DOCK_TAB_SHORTCUTS.tasks.open),
    preview: key(DOCK_TAB_SHORTCUTS.preview.open),
    plan: key(DOCK_TAB_SHORTCUTS.plan.open),
    terminal: key("toggle-terminal"),
  }
  return {
    tabs: DOCK_KEYS_BOUND ? spec : { terminal: spec.terminal },
    maximize: DOCK_KEYS_BOUND ? key("dock-maximize") : undefined,
    right: key("toggle-details"),
  }
}

/** The dock keys with the owner's bindings; re-renders when he remaps one. */
export function useDockHotkeys(): DockHotkeys {
  const config = useAtomValue(customHotkeysAtom)
  return useMemo(() => dockHotkeysFor(config), [config])
}

const DEFAULT_DOCK_HOTKEYS = dockHotkeysFor()

/** The registry defaults (tests, and callers outside React); components use `useDockHotkeys`. */
export const DOCK_TAB_HOTKEYS: Readonly<Partial<Record<TabId, string>>> = DEFAULT_DOCK_HOTKEYS.tabs

export const DOCK_HOTKEYS: { readonly maximize?: string; readonly right: string } = {
  maximize: DEFAULT_DOCK_HOTKEYS.maximize,
  right: DEFAULT_DOCK_HOTKEYS.right,
}

/** A file link in a Hub chat (no «Файлы» there, rule 16): absolute as is, relative under the project folder. */
export function hubFileAbsolutePath(filePath: string, projectPath: string | null | undefined): string | null {
  if (filePath.startsWith("/")) return filePath
  if (!projectPath) return null
  return `${projectPath.replace(/\/+$/, "")}/${filePath.replace(/^\.?\/+/, "")}`
}

/**
 * Esc inside the terminal keeps its own meaning (vim, less), whatever the dock state (rule 12). Monaco and CodeMirror
 * are not here: when they use an Esc (find widget, suggest, extra cursors) they prevent its default, which the row
 * handler respects; an Esc they leave alone restores a maximized dock or gives the focus back to the input.
 */
export const OWN_ESCAPE = ".xterm"

/** The rails and the peek count as the dock for Esc (the peeked tab's own node is a dock overlay already). */
export const PEEK_ELEMENT_SELECTOR = "[data-dock-peek], [data-dock-rail]"

/** What Esc does when it is pressed in a dock (rule 12), or null when the dock leaves it alone. Pure. */
export function dockEscapeAction(state: {
  inDock: boolean
  inOwnEscape: boolean
  maximized: boolean
  chatOutOfSight: boolean
  /** A folded tab is peeked over the chat: it is the top layer, Esc closes only it */
  peekOpen?: boolean
}): "closePeek" | "unmaximize" | "showChat" | "focusInput" | null {
  if (!state.inDock || state.inOwnEscape) return null
  if (state.peekOpen) return "closePeek"
  if (state.maximized) return "unmaximize"
  if (state.chatOutOfSight) return "showChat"
  return "focusInput"
}

export interface DockTabBadges {
  /** Unseen-activity dots */
  dots?: Partial<Record<TabId, true>>
  /** Quiet counts after the label: «Изменения 7», «Фоновые 2» */
  counts?: Partial<Record<TabId, number>>
}

/** The strip items of a half, in its order. */
export function dockTabItems(
  tabs: readonly TabId[],
  badges: DockTabBadges = {},
  hotkeys: Readonly<Partial<Record<TabId, string>>> = DOCK_TAB_HOTKEYS,
): DockTabItem[] {
  return tabs.map((id) => ({
    id,
    label: dockTab(id).label,
    title: id === "tasks" ? translate("macDock.dock.tabTitle.tasks") : undefined,
    description: translate(`macDock.dock.tabDesc.${id}`),
    icon: DOCK_TAB_ICONS[id],
    count: badges.counts?.[id] || undefined,
    dot: !!badges.dots?.[id],
    hotkey: hotkeys[id] || undefined,
  }))
}

/** The view while the chat has not loaded yet: nothing is open, so a project's docks never flash in the wrong chat. */
export function closedDockView(view: DockView): DockView {
  return { ...view, maximized: null, right: { ...view.right, open: false } }
}

export interface DockRowLayout {
  /** The chat column is out of sight: right dock maximized, or level C on the dock side */
  columnHidden: boolean
  /** Level C on the chat side: the right dock keeps its size and place, invisible */
  rightSuspended: boolean
  rightMaximized: boolean
  /** Width the right dock is drawn at (clamped, never saved) and how far a drag may go */
  rightWidth: number
  rightMaxWidth: number
}

/** What each part of the row does for a view and its fit. Pure. */
export function dockRowLayout(view: DockView, fit: DockFit): DockRowLayout {
  const rightOpen = view.right.open
  const narrow = fit.level === "C"
  const rightMaximized = rightOpen && view.maximized === "right"
  const columnHidden = rightOpen && (rightMaximized || (narrow && view.narrowSide === "dock"))
  return {
    columnHidden,
    rightSuspended: rightOpen && narrow && view.narrowSide === "chat",
    rightMaximized,
    rightWidth: fit.right?.width ?? view.right.width,
    rightMaxWidth: narrow
      ? Math.max(DOCK_SIZES.rightMin, fit.row)
      : Math.max(DOCK_SIZES.rightMin, Math.min(DOCK_SIZES.rightMax, fit.row - fit.chatMin)),
  }
}

/** A new id among the running background items (rule 9). The first look at a chat lights nothing. */
export function hasNewRunningItem(seen: ReadonlySet<string> | null, ids: readonly string[]): boolean {
  if (!seen) return false
  return ids.some((id) => !seen.has(id))
}

export interface PlanMark {
  subChatId: string | null
  planPath: string | null
}

/** A plan that appeared or changed in the same sub-chat (switching sub-chats is not a new plan). */
export function isNewPlan(prev: PlanMark | null, next: PlanMark): boolean {
  if (!prev || !next.planPath) return false
  return prev.subChatId === next.subChatId && prev.planPath !== next.planPath
}

// ============================================================================
// The chat's dock
// ============================================================================

export interface ChatDock {
  dock: UseDock
  input: DockScopeInput
  /** The level the last fit measured; part of the dock context so toggles follow level C */
  level: DockLevel
  setLevel: (level: DockLevel) => void
  /** The chat has loaded: until then the docks stay closed */
  ready: boolean
}

export interface ChatDockInput extends DockScopeInput {
  ready?: boolean
}

/** The dock of one chat view: explicit project and chat, so a hidden view never reads the visible one's scope. */
export function useChatDock({ projectId, chatId, hub, hasWorktree, hasPlan, hasStructure, hasArtifact, ready = true }: ChatDockInput): ChatDock {
  const [level, setLevel] = useState<DockLevel>("A")
  const input = useMemo<DockScopeInput>(
    () => ({ projectId, chatId, hub, hasWorktree, hasPlan, hasStructure, hasArtifact }),
    [projectId, chatId, hub, hasWorktree, hasPlan, hasStructure, hasArtifact],
  )
  const scope = useMemo(() => dockScopeFor(input), [input])
  const ctx = useMemo(() => ({ ...scope.ctx, level }), [scope, level])
  const dock = useDock({ projectKey: scope.projectKey, ctx, chatId: scope.chatId })
  return { dock, input, level, setLevel, ready }
}

/** Says whose dock is on screen; mounted only by the visible chat view. */
function DockScopeReporter({ input, fit }: { input: DockScopeInput; fit: DockFit }) {
  useDockScope(input)
  const setLevel = useSetAtom(dockLevelWriteAtom)
  const setFit = useSetAtom(chatDockFitAtom)
  const rightOpen = !!fit.right
  // After useDockScope's layout effect, so the level lands on this scope. With `rightOpen` the atom tells a narrowing
  // row (keeps the focused side) from an open in a narrow row (shows the dock)
  useLayoutEffect(() => {
    setLevel({ level: fit.level, rightOpen })
  }, [setLevel, fit.level, rightOpen, input])
  useEffect(() => {
    setFit(fit)
  }, [setFit, fit])
  useEffect(() => () => setFit(null), [setFit])
  return null
}

// ============================================================================
// Activity dots
// ============================================================================

/** Rule 9: a new background item lights «Фоновые», a new plan lights «План». Nothing opens. */
export function useDockActivityDots({
  dock,
  enabled,
  chatId,
  runningIds,
  subChatId,
  planPath,
}: {
  dock: UseDock
  enabled: boolean
  chatId: string
  runningIds: readonly string[]
  subChatId: string | null
  planPath: string | null
}) {
  const { markDot, isShown } = dock
  const seen = useRef<{ chatId: string; ids: ReadonlySet<string> } | null>(null)
  const idsKey = runningIds.join("\0")
  useEffect(() => {
    const prev = seen.current && seen.current.chatId === chatId ? seen.current.ids : null
    if (enabled && hasNewRunningItem(prev, runningIds) && !isShown("tasks")) markDot("tasks")
    seen.current = { chatId, ids: new Set(runningIds) }
    // runningIds is keyed by idsKey
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [idsKey, chatId, enabled])

  const lastPlan = useRef<(PlanMark & { chatId: string }) | null>(null)
  useEffect(() => {
    const next = { subChatId, planPath }
    const prev = lastPlan.current && lastPlan.current.chatId === chatId ? lastPlan.current : null
    if (enabled && isNewPlan(prev, next) && !isShown("plan")) markDot("plan")
    lastPlan.current = { ...next, chatId }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subChatId, planPath, chatId, enabled])
}

// ============================================================================
// Measuring the row
// ============================================================================

interface RowSize {
  width: number
  height: number
}

/** Without a measurement (jsdom, a hidden view) the row counts as wide: nothing is clamped. */
const FALLBACK_ROW: RowSize = { width: 4000, height: 1000 }

function useRowSize(ref: React.RefObject<HTMLDivElement | null>): RowSize {
  const [size, setSize] = useState<RowSize>({ width: 0, height: 0 })
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const read = () => {
      const rect = el.getBoundingClientRect()
      const next = { width: Math.round(rect.width), height: Math.round(rect.height) }
      // Hidden (display:none, zero size): keep the last real size
      if (next.width <= 0 || next.height <= 0) return
      setSize((prev) => (prev.width === next.width && prev.height === next.height ? prev : next))
    }
    read()
    if (typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver(read)
    observer.observe(el)
    return () => observer.disconnect()
  }, [ref])
  return size.width > 0 && size.height > 0 ? size : FALLBACK_ROW
}

// ============================================================================
// The row
// ============================================================================

/** Out of sight, mounted: the side of the row that is not shown (rule 15, section 5 C). */
const HIDDEN_LAYER = "pointer-events-none invisible absolute left-0 top-0"

/**
 * The box of a hidden part: its last non-zero size, so an xterm inside keeps its columns and rows (no fit(), no
 * SIGWINCH, no reflow) while hidden. Without a measurement yet it fills its parent.
 */
export function hiddenLayerStyle(hidden: boolean, last: { width: number; height: number }): React.CSSProperties | undefined {
  if (!hidden) return undefined
  if (last.width > 0 && last.height > 0) return { width: last.width, height: last.height }
  return { right: 0, bottom: 0 }
}

export interface ChatDocksProps {
  chatDock: ChatDock
  /** This chat view is on screen: it reports the scope and the fit */
  visible: boolean
  /** Panes of the sub-chat split: `chatMin = max(400, 300 × panes)` */
  panes: number
  /** What the tab bodies need */
  tabContext: DockTabContext
  /** «Файлы» and «Превью» root at the sub-chat's folder when it has one */
  filesContext?: DockTabContext
  badges?: DockTabBadges
  /** Level C: draw «Чат | Панель» over the chat (when the chat has no header to carry it) */
  chatSideSwitch?: boolean
  /** The chat: header, messages, input */
  children: React.ReactNode
}

export function ChatDocks({
  chatDock,
  visible,
  panes,
  tabContext,
  filesContext,
  badges,
  chatSideSwitch = false,
  children,
}: ChatDocksProps) {
  const { dock, ready, input, setLevel } = chatDock
  const v2Layout = useAtomValue(dockV2LayoutAtomFamily(dock.projectKey))
  const v2Shown = useAtomValue(dockV2ShownAtom)[dock.projectKey]
  const chatSide = v2Layout.chatSide
  const rowRef = useRef<HTMLDivElement>(null)
  const columnRef = useRef<HTMLDivElement>(null)
  const chatRef = useRef<HTMLDivElement>(null)
  // The layers that lay the tab bodies over their slots, and the peek, live in the row (the peek covers the chat)
  const [overlayHost, setOverlayHost] = useState<HTMLElement | null>(null)
  const [peekHost, setPeekHost] = useState<HTMLElement | null>(null)
  const [peekTab, setPeekTab] = useState<TabId | null>(null)
  const columnSize = useLastNonZeroSize(columnRef)
  // The chat moved to the other side: the dock column swapped places without changing size, so no observer fires, and
  // the Превью webview, laid over its slot, would stay where the dock used to be (covering the chat).
  useLayoutEffect(() => {
    placeAllOverlayNodes()
    const frame = requestAnimationFrame(placeAllOverlayNodes)
    return () => cancelAnimationFrame(frame)
  }, [chatSide])
  const size = useRowSize(rowRef)
  const projectsFit = useAtomValue(dockProjectsFitOptionsAtom)
  const chatMin = chatMinFor(panes)
  const view = useMemo(() => (ready ? dock.view : closedDockView(dock.view)), [ready, dock.view])
  const fit = useMemo(
    () => fitLayout(size.width, size.height, chatMin, view, visible ? projectsFit : {}),
    [size.width, size.height, chatMin, view, visible, projectsFit],
  )
  useEffect(() => {
    setLevel(fit.level)
  }, [setLevel, fit.level])

  const row = dockRowLayout(view, fit)
  const { openPanel, isShown, resize, reset, maximize, closeDock, setNarrowSide, markDot } = dock
  const hub = !!dock.ctx.hub

  const hotkeys = useDockHotkeys()
  const tabBadges = useMemo<DockTabBadges>(() => ({ dots: dock.dots, ...badges }), [dock.dots, badges])
  const maximizeHotkey = hotkeys.maximize || undefined

  // «Терминал» lights its dot on new output while it is not on screen (hidden in the layout, or the dock hidden)
  const isShownRef = useRef(isShown)
  isShownRef.current = isShown
  const onTerminalOutput = useCallback(() => {
    if (!isShownRef.current("terminal")) markDot("terminal")
  }, [markDot])

  const terminalScopeKey = tabContext.terminalScopeKey
  const terminalCount = useTerminalCount(terminalScopeKey)

  // The layout shows tabs by itself (a click, a drag): a tab that is on screen has no «new» dot
  useEffect(() => {
    if (!visible || !v2Shown) return
    for (const tab of v2Shown) if (dock.dots[tab]) markDot(tab, false)
  }, [visible, v2Shown, dock.dots, markDot])

  // What the engine needs (the tab list, their badges and bodies)
  const v2Tabs = useMemo(() => applicableTabs(dock.ctx), [dock.ctx])
  const v2Items = useMemo(() => {
    const out: Partial<Record<TabId, ReturnType<typeof dockTabItems>[number]>> = {}
    for (const item of dockTabItems(v2Tabs, tabBadges, hotkeys.tabs)) {
      out[item.id as TabId] = item.id === "terminal" ? { ...item, count: terminalCount > 1 ? terminalCount : undefined } : item
    }
    return out
  }, [v2Tabs, tabBadges, hotkeys.tabs, terminalCount])

  // «Превью» lives in a stable node that never moves in the DOM (a reparented webview reloads): the engine only shows
  // where it goes, the node is laid over that place (rule 15)
  const previewCtx = filesContext ?? tabContext
  const hasPreview = !hub && !!previewCtx.worktreePath

  // Rule 12, the dock's part: Esc in a dock never reaches the chat's stream stop (it listens on the window). A peek
  // closes first; then it un-maximizes, then gives the focus back to the input. The terminal and the editors keep their Esc.
  const lastInputRef = useRef<HTMLElement | null>(null)
  const onChatFocus = useCallback((event: React.FocusEvent) => {
    const target = event.target as HTMLElement
    if (target.isContentEditable || target.getAttribute?.("contenteditable") === "true") lastInputRef.current = target
  }, [])
  const focusInput = useCallback(() => {
    const chat = chatRef.current
    const last = lastInputRef.current
    const input = last && last.isConnected && chat?.contains(last) ? last : chat?.querySelector<HTMLElement>('[contenteditable="true"]')
    input?.focus()
  }, [])
  const onRowKeyDown = useCallback(
    (event: React.KeyboardEvent) => {
      if (event.key !== "Escape" || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
      const target = event.target as Element
      // DOM containment, not the React tree: a menu portaled out of the dock handles its own Esc
      const dockEl = target.closest?.(`${DOCK_ELEMENT_SELECTOR}, ${PEEK_ELEMENT_SELECTOR}`)
      if (!dockEl || !rowRef.current?.contains(dockEl)) return
      event.stopPropagation()
      if (event.defaultPrevented) return
      const action = dockEscapeAction({
        inDock: true,
        inOwnEscape: !!target.closest(OWN_ESCAPE),
        maximized: view.maximized !== null && view.right.open,
        chatOutOfSight: row.columnHidden,
        peekOpen: peekTab !== null,
      })
      if (!action) return
      event.preventDefault()
      if (action === "closePeek") setPeekTab(null)
      else if (action === "unmaximize") maximize(null)
      else if (action === "showChat") {
        setNarrowSide("chat")
        requestAnimationFrame(focusInput)
      } else focusInput()
    },
    [view.maximized, view.right.open, row.columnHidden, peekTab, maximize, setNarrowSide, focusInput],
  )

  const narrowSwitch = fit.narrowToggle && view.right.open && (
    <NarrowSideSwitch side={view.narrowSide} onSide={setNarrowSide} />
  )

  return (
    <div
      ref={rowRef}
      data-dock-row=""
      data-dock-level={fit.level}
      onKeyDown={onRowKeyDown}
      className={cn("relative flex min-h-0 min-w-0 flex-1 overflow-hidden", chatSide === "right" && "flex-row-reverse")}
    >
      {visible && <DockScopeReporter input={input} fit={fit} />}

      {/* Chat column */}
      <div
        ref={columnRef}
        data-dock-chat-column=""
        inert={row.columnHidden}
        aria-hidden={row.columnHidden || undefined}
        className={cn("relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden", row.columnHidden && HIDDEN_LAYER)}
        style={hiddenLayerStyle(row.columnHidden, columnSize)}
      >
        <div
          ref={chatRef}
          data-dock-chat=""
          onFocus={onChatFocus}
          className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
        >
          {visible && <DockHint />}
          {chatSideSwitch && narrowSwitch && !row.columnHidden && <div className="flex flex-shrink-0 justify-end px-3 pt-2">{narrowSwitch}</div>}
          {children}
        </div>
      </div>

      <DockFrameV2
        open={view.right.open}
        width={row.rightWidth}
        minWidth={DOCK_FRAME_MIN_WIDTH}
        maxWidth={row.rightMaxWidth}
        onResize={(width) => resize({ width })}
        onResetWidth={() => reset("right")}
        maximized={row.rightMaximized}
        suspended={row.rightSuspended}
        chatSide={chatSide}
        className={cn(chatSide === "left" ? "border-l" : "border-r", "border-hairline", row.rightSuspended && "absolute top-0", row.rightSuspended && (chatSide === "left" ? "right-0" : "left-0"))}
      >
        <DockEngine
          projectKey={dock.projectKey}
          scopeId={tabContext.chatId}
          applicable={v2Tabs}
          active={visible}
          shown={view.right.open && !row.rightSuspended}
          narrow={fit.level === "C"}
          items={v2Items}
          alwaysMounted={hasPreview ? ["preview"] : undefined}
          overlayHost={overlayHost}
          peekHost={peekHost}
          peekTab={peekTab}
          onPeekTab={setPeekTab}
          peekOffset={row.rightMaximized ? 0 : row.rightWidth}
          renderTab={(tab, tabVisible) => (
            <DockTabContent
              tab={tab}
              ctx={tab === "files" || tab === "preview" ? previewCtx : tabContext}
              visible={tabVisible}
              onActivity={tab === "terminal" ? onTerminalOutput : undefined}
            />
          )}
          tabActions={(tab) =>
            tab === "tasks" ? (
              <BackgroundTasksActions chatId={tabContext.chatId} />
            ) : tab === "terminal" && terminalScopeKey ? (
              <TerminalSectionActions scopeKey={terminalScopeKey} onCreated={() => openPanel("terminal")} />
            ) : null
          }
          frameTrailing={row.columnHidden && fit.narrowToggle ? narrowSwitch : null}
          onHideDock={() => closeDock("right")}
          maximized={row.rightMaximized}
          frameActions={
            <DockHeaderActions
              maximized={row.rightMaximized}
              onToggleMaximize={() => maximize("right")}
              onClose={() => closeDock("right")}
              maximizeHotkey={maximizeHotkey}
              closeHotkey={hotkeys.right || undefined}
            />
          }
        />
      </DockFrameV2>

      {/* Over the row: the peek (under) and the tab bodies (over it). Out of the way of every click but their own */}
      <div ref={setPeekHost} data-dock-peek-host="" className="pointer-events-none absolute inset-0 z-20" />
      <div ref={setOverlayHost} data-dock-overlay-host="" className="pointer-events-none absolute inset-0 z-30" />
    </div>
  )
}
