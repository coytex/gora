import { useCallback, useEffect } from "react"
import { UnfoldSidebarButton } from "../sidebar/unfold-sidebar-button"
import { atom, useAtom, useAtomValue, useSetAtom } from "jotai"
import { ArrowLeft, ArrowRight } from "../../icons/gora"
import { Tooltip, TooltipContent, TooltipTrigger } from "../../components/ui/tooltip"
import { isMacOS } from "../../lib/utils/platform"
import { dashboardSectionAtom, desktopViewAtom, rootViewAtom, type DashboardSection } from "../agents/atoms"
import { documentLocationAtom, documentNavigationRequestAtom, sameDocumentLocation, type DocumentLocation } from "../diary/navigation-state"
import { documentControllers } from "../diary/document-lifecycle"
import { useT } from "../../lib/i18n"
import { appStore } from "../../lib/jotai-store"
import { isSectionOn, type ModulesConfig } from "../../../shared/modules"
import { modulesConfigAtom } from "../modules/modules-state"
import { currentLocation, moveHistory, visitLocation as visitHistory, type NavigationHistoryState } from "./navigation-history"

type Location = { section: DashboardSection; document?: DocumentLocation; path?: string }
const historyAtom = atom<NavigationHistoryState<Location>>({ entries: [], index: -1 })
const sameLocation = (a: Location, b: Location) => a.section === b.section && (
  a.section === "diary" ? !!a.document && !!b.document && sameDocumentLocation(a.document, b.document)
    : a.section === "files" ? (a.path ?? "") === (b.path ?? "")
    : true
)

/**
 * Files asks for a folder through this atom when the titlebar goes back or forward.
 * The workspace applies it with `useFilesPathRequest`, so the request also survives
 * the case where the Files section is not mounted yet.
 */
export const filesPathRequestAtom = atom<{ path: string; id: number } | null>(null)
let filesPathRequestId = 0
let pendingFilesPath: { path: string; at: number } | null = null
export function useFilesPathRequest(apply: (path: string) => void) {
  const [request, setRequest] = useAtom(filesPathRequestAtom)
  useEffect(() => {
    if (!request) return
    apply(request.path)
    // Applied: the next folder visit is a real one and must not be held back by the guard in visitLocation
    pendingFilesPath = null
    setRequest(null)
  }, [request, apply, setRequest])
}

/** The history one step in `direction`, skipping places whose module is off; null when there is none. */
function stepHistory(history: NavigationHistoryState<Location>, direction: -1 | 1, config: ModulesConfig | null): NavigationHistoryState<Location> | null {
  let cursor = history
  for (;;) {
    const next = moveHistory(cursor, direction)
    if (next.index === cursor.index) return null
    cursor = next
    const target = currentLocation(cursor)
    if (target && isSectionOn(config, target.section)) return cursor
  }
}

/** Records a place in the shared Back/Forward history; Files calls it with every folder it shows. */
export function visitLocation(location: { section: DashboardSection; path?: string }) {
  // Right after Back/Forward the workspace may still report the folder it had before it applies the request
  if (location.section === "files" && pendingFilesPath && Date.now() - pendingFilesPath.at < 1000) {
    if (location.path !== pendingFilesPath.path) return
    pendingFilesPath = null
  }
  appStore.set(historyAtom, previous => {
    const current = currentLocation(previous)
    if (location.section === "files" && current?.section === "files" && !current.path) {
      // The section entry made on arrival gets its folder instead of a duplicate entry
      const entries = previous.entries.slice()
      entries[previous.index] = location
      return { entries, index: previous.index }
    }
    return visitHistory(previous, location, sameLocation)
  })
}

/**
 * Back / Forward through the Hub's pages (Today, Growth, Files, ...). The window has no top strip any more: the two
 * buttons are `NavigationButtons`, the first thing in the page's own top row, and the keys live in
 * `DashboardNavigationEffects`, mounted once by the layout (it also records where the owner has been).
 */
function useDashboardNavigation() {
  const [section, setSection] = useAtom(dashboardSectionAtom)
  const [history, setHistory] = useAtom(historyAtom)
  const [, setDocument] = useAtom(documentLocationAtom)
  const requestDocument = useSetAtom(documentNavigationRequestAtom)
  const requestFilesPath = useSetAtom(filesPathRequestAtom)
  const [desktopView, setDesktopView] = useAtom(desktopViewAtom)
  const rootView = useAtomValue(rootViewAtom)
  const inSettings = desktopView === "settings"
  // History and the buttons belong to the Hub; the projects workspace and Settings have their own way back
  const inWorkspace = !inSettings && rootView === "workspace"

  const navigate = useCallback((direction: -1 | 1) => {
    if (inSettings) { if (direction < 0) setDesktopView(null); return }
    if (inWorkspace) return
    const next = stepHistory(history, direction, appStore.get(modulesConfigAtom))
    if (!next) return
    const target = currentLocation(next)
    if (!target) return
    // Controllers retain their drafts across route changes; start saving before leaving.
    for (const controller of documentControllers.values()) void controller.flush().catch(() => {})
    setHistory(next)
    setSection(target.section)
    if (target.document) {
      setDocument(target.document)
      requestDocument(target.document)
    }
    if (target.section === "files" && target.path) {
      pendingFilesPath = { path: target.path, at: Date.now() }
      requestFilesPath({ path: target.path, id: ++filesPathRequestId })
    }
  }, [history, setHistory, setSection, setDocument, requestDocument, requestFilesPath, inSettings, inWorkspace, setDesktopView])

  const config = useAtomValue(modulesConfigAtom)
  const canGoBack = stepHistory(history, -1, config) !== null
  const canGoForward = stepHistory(history, 1, config) !== null
  return { section, history, navigate, inSettings, inWorkspace, canGoBack, canGoForward }
}

/** Mounted once: records the Hub's places in the history and answers the back / forward keys. */
export function DashboardNavigationEffects() {
  const { section, navigate, inWorkspace } = useDashboardNavigation()
  const [document] = useAtom(documentLocationAtom)
  const setHistory = useSetAtom(historyAtom)
  const documentSection = section === "diary" || section === "notes"

  useEffect(() => {
    setHistory(previous => {
      // Files reports its own folder through visitLocation; keep it when the section does not change
      const current = currentLocation(previous)
      if (section === "files" && current?.section === "files") return previous
      return visitHistory(previous, { section: documentSection ? "diary" : section, ...(documentSection ? { document } : {}) }, sameLocation)
    })
  }, [section, document, documentSection, setHistory])

  useEffect(() => {
    if (inWorkspace) return
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !(isMacOS() ? event.metaKey : event.altKey) || event.shiftKey) return
      if ((event.target as HTMLElement)?.closest('input, textarea, [contenteditable="true"], .cm-editor, [role="dialog"], [role="alertdialog"]')) return
      const back = isMacOS() ? event.code === "BracketLeft" : event.key === "ArrowLeft"
      const forward = isMacOS() ? event.code === "BracketRight" : event.key === "ArrowRight"
      if (!back && !forward) return
      event.preventDefault()
      navigate(back ? -1 : 1)
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [navigate, inWorkspace])
  return null
}

/** «←  →» at the start of a Hub page's top row. Renders nothing in the projects workspace and in Settings. */
export function NavigationButtons({ unfold = true }: { unfold?: boolean } = {}) {
  const t = useT()
  const { navigate, inSettings, inWorkspace, canGoBack, canGoForward } = useDashboardNavigation()
  if (inWorkspace || inSettings) return null
  const button = (label: string, icon: React.ReactNode, action: () => void, disabled: boolean, shortcut: string) => (
    <Tooltip>
      <TooltipTrigger asChild>
        <button type="button" data-no-drag="" className="gora-nav-button" aria-label={label} disabled={disabled} onClick={action}>
          {icon}
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom">
        {label}
        <span className="ml-2 text-muted-foreground">{shortcut}</span>
      </TooltipContent>
    </Tooltip>
  )
  return (
    <div className="flex flex-shrink-0 items-center gap-0.5" data-navigation-buttons="">
      {unfold && <UnfoldSidebarButton />}
      {button(t("common.back"), <ArrowLeft />, () => navigate(-1), !canGoBack, isMacOS() ? "⌘[" : "Alt+←")}
      {button(t("shell.titlebar.forward"), <ArrowRight />, () => navigate(1), !canGoForward, isMacOS() ? "⌘]" : "Alt+→")}
    </div>
  )
}
