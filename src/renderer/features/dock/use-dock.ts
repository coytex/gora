/**
 * `useDock()`: the only way components change dock state (rule 14).
 *
 * The active chat (or Hub) provides the scope once with `useDockScope`; every
 * other component (dock frame, tab strip, header buttons, chat links) calls
 * `useDock()` and gets the layout of the current project plus the actions.
 * Outside React use `appStore.set(dockDispatchAtom, command)`.
 */
import { useAtomValue, useSetAtom } from "jotai"
import { dockV2ShownAtom } from "./dock-v2-runtime"
import { useCallback, useEffect, useLayoutEffect, useMemo } from "react"
import {
  type DockChatContent,
  type DockContext,
  type DockFit,
  type DockId,
  type DockLayout,
  type DockLevel,
  type DockReveal,
  type DockState,
  type DockView,
  type FitOptions,
  type NarrowSide,
  type SectionId,
  type TabId,
  dockProjectKey,
  fitLayout,
  isTabShown,
  resolveDock,
} from "./dock-model"
import {
  type DockCommand,
  type DockCommandResult,
  type DockFocusRequest,
  type DockScope,
  dockChatContentAtomFamily,
  dockChatContentWriteAtom,
  dockDispatchAtom,
  dockDotWriteAtom,
  dockDotsAtomFamily,
  dockFocusRequestAtom,
  dockLevelWriteAtom,
  dockScopeAtom,
  dockStateAtomFamily,
} from "./dock-atoms"

export interface OpenPanelOptions {
  /** What to select in the tab (rule 10): a task, a diff file, a file. */
  reveal?: DockReveal
  /** Move focus into the tab (default true). */
  focus?: boolean
}

export interface UseDock {
  /** Saved layout of the current project. */
  layout: DockLayout
  /** Layout + runtime (maximized, level-C side). */
  state: DockState
  /** What is on screen for the current context: tabs per half, active tabs, open docks. */
  view: DockView
  projectKey: string
  chatId: string | null
  ctx: DockContext
  /** Tabs with an unseen-activity dot. */
  dots: Partial<Record<TabId, true>>
  /** The tab is the active tab of a visible container. */
  isShown: (tab: TabId) => boolean

  /** «Открыть X» (rule 3): opens the dock, activates the tab or expands its section, and focuses it. */
  openPanel: (tab: TabId, opts?: OpenPanelOptions) => DockCommandResult
  /** The tab's key (rule 4): hides the container of a tab on screen (the dock, or the section), else opens it. */
  togglePanel: (tab: TabId, opts?: OpenPanelOptions) => DockCommandResult
  /** ⌘⇧\ and the header's «Правая панель». */
  toggleDock: (dock: DockId) => DockCommandResult
  /** ✕ in a dock header. */
  closeDock: (dock: DockId) => DockCommandResult
  /** A click on a tab. */
  setActive: (tab: TabId) => DockCommandResult
  /** A click on a section header; no `open` toggles. */
  toggleSection: (section: SectionId, open?: boolean) => DockCommandResult
  /** A drag: the only writer of saved sizes. */
  resize: (size: { width?: number; sections?: Partial<Record<SectionId, number>> }) => DockCommandResult
  /** ⌘⇧↩ with a dock toggles it; `null` (Esc) returns. */
  maximize: (dock: DockId | null) => DockCommandResult
  /** Double click on an edge resets that size; no argument resets the project's layout. */
  reset: (target?: DockId | SectionId) => DockCommandResult
  /** Level C switch «Чат | Панель». */
  setNarrowSide: (side: NarrowSide) => DockCommandResult
  /** Light or clear a dot (a new background task, a new plan). */
  markDot: (tab: TabId, on?: boolean) => void
}

export interface UseDockOptions {
  /** Default: the scope from `useDockScope`. */
  projectKey?: string
  ctx?: DockContext
  chatId?: string | null
}

export function useDock(options: UseDockOptions = {}): UseDock {
  const scope = useAtomValue(dockScopeAtom)
  const projectKey = options.projectKey ?? scope.projectKey
  const ctx = options.ctx ?? scope.ctx
  const chatId = options.chatId !== undefined ? options.chatId : scope.chatId
  const v2Shown = useAtomValue(dockV2ShownAtom)[projectKey]
  const state = useAtomValue(dockStateAtomFamily(projectKey))
  const dots = useAtomValue(dockDotsAtomFamily(projectKey))
  const dispatch = useSetAtom(dockDispatchAtom)
  const writeDot = useSetAtom(dockDotWriteAtom)

  const ctxKey = `${!!ctx.hub}|${!!ctx.hasWorktree}|${!!ctx.hasPlan}|${!!ctx.hasStructure}|${!!ctx.hasArtifact}|${ctx.level ?? ""}`
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const baseCtx = useMemo(() => ctx, [ctxKey])
  // «Which tab is on screen» is the engine's answer once it has reported (dock-atoms: the same rule)
  const stableCtx = useMemo<DockContext>(() => (v2Shown ? { ...baseCtx, v2Shown } : baseCtx), [baseCtx, v2Shown])
  const view = useMemo(() => resolveDock(state, stableCtx), [state, stableCtx])

  const run = useCallback(
    (command: DockCommand) => dispatch({ projectKey, ctx: stableCtx, chatId, ...command }),
    [dispatch, projectKey, stableCtx, chatId],
  )

  const actions = useMemo(
    () => ({
      openPanel: (tab: TabId, opts: OpenPanelOptions = {}) =>
        run({ type: "open", tab, reveal: opts.reveal, focus: opts.focus }),
      togglePanel: (tab: TabId, opts: OpenPanelOptions = {}) =>
        run({ type: "toggle", tab, reveal: opts.reveal, focus: opts.focus }),
      toggleDock: (dock: DockId) => run({ type: "toggleDock", dock }),
      closeDock: (dock: DockId) => run({ type: "close", dock }),
      setActive: (tab: TabId) => run({ type: "setActive", tab }),
      toggleSection: (section: SectionId, open?: boolean) => run({ type: "toggleSection", section, open }),
      resize: (size: { width?: number; sections?: Partial<Record<SectionId, number>> }) => run({ type: "resize", ...size }),
      maximize: (dock: DockId | null) => run(dock === null ? { type: "maximize", dock: null } : { type: "toggleMaximize", dock }),
      reset: (target?: DockId | SectionId) => run({ type: "reset", target }),
      setNarrowSide: (side: NarrowSide) => run({ type: "setNarrowSide", side }),
      markDot: (tab: TabId, on = true) => writeDot({ tab, on, projectKey }),
    }),
    [run, writeDot, projectKey],
  )

  const isShown = useCallback((tab: TabId) => isTabShown(state, tab, stableCtx), [state, stableCtx])

  return { layout: state.layout, state, view, projectKey, chatId, ctx: stableCtx, dots, isShown, ...actions }
}

export interface DockScopeInput {
  projectId?: string | null
  chatId?: string | null
  hub?: boolean
  hasWorktree?: boolean
  hasPlan?: boolean
  /** The project has the backend structure switched on. */
  hasStructure?: boolean
  /** The chat has an artifact open in its panel. */
  hasArtifact?: boolean
}

/** Pure: the scope a chat (or Hub) provides. */
export function dockScopeFor(input: DockScopeInput): DockScope {
  const hub = !!input.hub
  return {
    projectKey: dockProjectKey(input.projectId, hub),
    chatId: hub ? null : (input.chatId ?? null),
    ctx: { hub, hasWorktree: !hub && !!input.hasWorktree, hasPlan: !hub && !!input.hasPlan, hasStructure: !hub && !!input.hasStructure, hasArtifact: !hub && !!input.hasArtifact },
  }
}

/** Called once by the active chat view (or Hub) to say whose dock is on screen. */
export function useDockScope(input: DockScopeInput): void {
  const setScope = useSetAtom(dockScopeAtom)
  const { projectId, chatId, hub, hasWorktree, hasPlan, hasStructure, hasArtifact } = input
  useLayoutEffect(() => {
    setScope(dockScopeFor({ projectId, chatId, hub, hasWorktree, hasPlan, hasStructure, hasArtifact }))
  }, [setScope, projectId, chatId, hub, hasWorktree, hasPlan, hasStructure, hasArtifact])
}

/**
 * `fitLayout` for the measured work row; reports the level back to the scope
 * so «visible» (and so toggles) follow level C.
 */
export function useDockFit(R: number, H: number, chatMin: number, view: DockView, opts: FitOptions = {}): DockFit {
  const { projectsWidth, projectsAutoCollapsed, projectsUserExpanded } = opts
  const fit = useMemo(
    () => fitLayout(R, H, chatMin, view, { projectsWidth, projectsAutoCollapsed, projectsUserExpanded }),
    [R, H, chatMin, view, projectsWidth, projectsAutoCollapsed, projectsUserExpanded],
  )
  const setLevel = useSetAtom(dockLevelWriteAtom)
  const level: DockLevel = fit.level
  useEffect(() => {
    setLevel(level)
  }, [setLevel, level])
  return fit
}

/** Content of one chat and an updater (moves the chat to the front of the 200-chat window). */
export function useDockChatContent(
  chatId: string | null,
): [DockChatContent, (update: (prev: DockChatContent) => DockChatContent) => void] {
  const content = useAtomValue(dockChatContentAtomFamily(chatId ?? ""))
  const write = useSetAtom(dockChatContentWriteAtom)
  const update = useCallback(
    (fn: (prev: DockChatContent) => DockChatContent) => {
      if (chatId) write({ chatId, update: fn })
    },
    [write, chatId],
  )
  return [chatId ? content : EMPTY_CONTENT, update]
}

const EMPTY_CONTENT: DockChatContent = {}

/** The last focus request for `tab` (after «Открыть X»); a tab focuses itself when `nonce` changes. */
export function useDockFocusRequest(tab: TabId): DockFocusRequest | null {
  const request = useAtomValue(dockFocusRequestAtom)
  return request && request.tab === tab ? request : null
}
