import { useState, type ComponentType } from "react"
import { ChevronDown, ListTodo, Plus, MessageSquare, MoreHorizontal, TabChanges, TabDetails, TabPreview, X } from "../../../../../icons/gora"
import { ProjectIcon } from "../../../../../components/ui/project-icon"
import { useT } from "../../../../../lib/i18n"
import { PROJECT_SEGMENTS, type ProjectSegment } from "../../phone-model"
import { phoneNav } from "../../phone-nav"
import type { PhoneProjectFrameProps } from "../../phone-registry"
import { PhoneSheet, PhoneSheetRow } from "../../phone-sheet"
import { useProjectActions } from "../../../../work-projects/use-project-actions"
import { switcherChats } from "../../../../work-projects/work-projects-model"
import { useProjectScreen } from "./use-project-screen"

const SEGMENT_ICONS: Record<ProjectSegment, ComponentType<{ size?: number }>> = {
  chat: MessageSquare,
  tasks: ListTodo,
  preview: TabPreview,
  changes: TabChanges,
  project: TabDetails,
}

/**
 * The project screen's header (mockups 05-08, 19): row one is ✕, the project's icon, its name and a subtitle (the chat, a
 * switcher; or the state of the agents) and «…»; row two is the segment pill, five icons with the name on the active one. In
 * Превью the first row folds away so the page gets the room: ✕, the segments and «…» share one row.
 */
export function ProjectFrame({ entry }: PhoneProjectFrameProps) {
  const t = useT()
  const screen = useProjectScreen(entry.projectId, entry.chatId)
  const [menu, setMenu] = useState<"more" | "chats" | null>(null)
  const actions = useProjectActions()
  const folded = entry.segment === "preview"
  const untitled = t("macDock.chatRow.newChat")
  const onChat = entry.segment === "chat"

  const subtitle = onChat
    ? (entry.chatId === null ? untitled : screen.chat?.isMain ? t("phoneProject.mainChat") : screen.chat?.name || untitled)
    : screen.working + screen.waiting > 0
      ? [screen.working ? t("phoneProject.working", { n: screen.working }) : "", screen.waiting ? t("phoneProject.waiting", { n: screen.waiting }) : ""].filter(Boolean).join(" · ")
      : screen.chat?.branch ? t("phoneProject.branch", { name: screen.chat.branch }) : t("phoneProject.title")
  const badge = screen.tasks
  const close = () => setMenu(null)

  const segments = (
    <div className="gora-pjf-segs" role="tablist" aria-label={t("phoneShell.project.segments")}>
      {PROJECT_SEGMENTS.map((segment) => {
        const Icon = SEGMENT_ICONS[segment]
        const on = entry.segment === segment
        const label = t(`phoneShell.project.segment.${segment}`)
        return (
          <button key={segment} type="button" role="tab" aria-selected={on} aria-label={label} data-segment={segment} data-active={on || undefined} className="gora-pjf-seg" onClick={() => phoneNav.setSegment(segment)}>
            <span className="gora-pjf-seg-icon">
              <Icon size={20} />
              {segment === "tasks" && badge > 0 && !on && <i className="gora-pjf-badge" aria-label={String(badge)}>{badge}</i>}
            </span>
            {on && <span className="gora-pjf-seg-label">{label}</span>}
          </button>
        )
      })}
    </div>
  )
  const more = (
    <button type="button" className="gora-pjf-btn" aria-label={t("phoneProject.more")} data-phone-project-more="" onClick={() => setMenu("more")}><MoreHorizontal size={22} /></button>
  )

  return (
    <header className="gora-pjf" data-phone-project-head="" data-folded={folded || undefined}>
      {folded ? (
        <div className="gora-pjf-row" data-row="folded">
          <button type="button" className="gora-pjf-btn" aria-label={t("phoneShell.project.close")} data-phone-project-close="" onClick={() => phoneNav.leaveProject()}><X size={22} /></button>
          {segments}
          {more}
        </div>
      ) : (
        <>
          <div className="gora-pjf-row" data-row="title">
            <button type="button" className="gora-pjf-btn" aria-label={t("phoneShell.project.close")} data-phone-project-close="" onClick={() => phoneNav.leaveProject()}><X size={22} /></button>
            <span className="gora-pjf-avatar" aria-hidden="true"><ProjectIcon project={screen.wp?.project ?? { id: entry.projectId }} className="h-full w-full rounded-[10px]" /></span>
            <div className="gora-pjf-title">
              <h1>{screen.name}</h1>
              {onChat ? (
                <button type="button" className="gora-pjf-sub gora-pjf-sub-btn" aria-haspopup="dialog" onClick={() => setMenu("chats")}>
                  <span>{subtitle}</span><ChevronDown size={14} />
                </button>
              ) : <p className="gora-pjf-sub">{subtitle}</p>}
            </div>
            {more}
          </div>
          <div className="gora-pjf-row" data-row="segments">{segments}</div>
        </>
      )}

      <PhoneSheet open={menu === "chats"} onOpenChange={(open) => !open && close()} title={screen.name}>
        {screen.wp && (
          <>
            <PhoneSheetRow selected={entry.chatId === screen.wp.project.projectChatId} onClick={() => { close(); if (screen.wp?.project.projectChatId) phoneNav.replace({ ...entry, chatId: screen.wp.project.projectChatId, segment: "chat", sub: null }) }}>{t("phoneProject.mainChat")}</PhoneSheetRow>
            {switcherChats(screen.wp.chats, "", untitled).map((chat) => (
              <PhoneSheetRow key={chat.id} selected={chat.id === entry.chatId} trailing={chat.state === "idle" ? undefined : <span className="gora-ps-meta">{t(chat.state === "wait" ? "phoneShell.agentsSheet.waiting" : "phoneShell.agentsSheet.running")}</span>} onClick={() => { close(); phoneNav.replace({ ...entry, chatId: chat.id, segment: "chat", sub: null }) }}>{chat.name || untitled}</PhoneSheetRow>
            ))}
            <PhoneSheetRow icon={<Plus size={20} />} onClick={() => { close(); phoneNav.replace({ ...entry, chatId: null, segment: "chat", sub: null }) }}>{t("macDock.projects.menu.newChat")}</PhoneSheetRow>
          </>
        )}
      </PhoneSheet>
      <PhoneSheet open={menu === "more"} onOpenChange={(open) => !open && close()} title={screen.name}>
        {screen.wp && actions.projectActions(screen.wp).filter((action) => !action.hidden).map((action) => (
          <PhoneSheetRow key={action.id} icon={action.icon} danger={action.destructive} disabled={action.disabled} onClick={() => { close(); action.onSelect?.() }}>{action.label}</PhoneSheetRow>
        ))}
      </PhoneSheet>
      {actions.dialogs}
    </header>
  )
}

export const segmentIconFor = (segment: ProjectSegment) => SEGMENT_ICONS[segment]
