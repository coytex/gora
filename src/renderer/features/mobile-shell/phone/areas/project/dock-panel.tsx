import { useEffect, useState } from "react"
import { Loader2 } from "../../../../../icons/gora"
import { useT } from "../../../../../lib/i18n"
import type { TabId } from "../../../../dock/dock-model"
import { DockTabContent } from "../../../../dock/tabs/dock-tab-content"
import { phoneNav, usePhoneTop } from "../../phone-nav"
import { bareDockContext, usePublishedDockContext, useReportPhonePanel } from "./dock-context"
import { useProjectScreen } from "./use-project-screen"

/** Panels that need the chat's working copy: without a published context they have nothing to show. */
const NEEDS_WORKTREE: ReadonlySet<TabId> = new Set(["changes", "files", "preview", "terminal"])
/** How long a chat view gets to publish its context before we say the chat has no working copy. */
export const CONTEXT_WAIT_MS = 5000

/**
 * One panel of the right dock, mounted full screen. The chat view (mounted under the stage) publishes the dock context; this reads it
 * and hands it to the same `DockTabContent` the desktop dock uses.
 */
export function DockPanel({ tab, projectId, chatId }: { tab: TabId; projectId: string; chatId: string | null }) {
  const t = useT()
  const screen = useProjectScreen(projectId, chatId)
  const id = screen.panelChatId
  const published = usePublishedDockContext(id)
  useReportPhonePanel(id, tab)
  const [waited, setWaited] = useState(false)
  useEffect(() => {
    setWaited(false)
    if (!id || published) return
    const timer = setTimeout(() => setWaited(true), CONTEXT_WAIT_MS)
    return () => clearTimeout(timer)
  }, [id, published])

  if (!id) return <PanelNote text={t("phoneProject.noChat")} action={t("phoneProject.openChat")} onAction={() => phoneNav.setSegment("chat")} />
  // The context of a chat that is not the one the stack points at is not published (its view is not mounted)
  const ctx = published ?? (NEEDS_WORKTREE.has(tab) ? null : bareDockContext(id))
  if (!ctx) {
    return waited
      ? <PanelNote text={t("phoneProject.noWorktree")} />
      : <div className="gora-pjb-note" role="status"><Loader2 className="h-5 w-5 animate-spin" aria-label={t("phoneProject.loading")} /></div>
  }
  return <div className="gora-pjb-panel" data-panel={tab}><DockTabContent tab={tab} ctx={ctx} visible /></div>
}

function PanelNote({ text, action, onAction }: { text: string; action?: string; onAction?: () => void }) {
  return (
    <div className="gora-pjb-note" role="status">
      <p>{text}</p>
      {action && <button type="button" onClick={onAction}>{action}</button>}
    </div>
  )
}

/** The top entry is this project's sub-screen: used by the «Проект» segment to know which panel to mount. */
export function useProjectSub(): string | null {
  const top = usePhoneTop()
  return top.kind === "project" ? top.sub ?? null : null
}
