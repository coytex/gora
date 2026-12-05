import { useSetAtom } from "jotai"
import type { ComponentType, ReactNode } from "react"
import { Archive, BackgroundTasks, ChevronLeft, ChevronRight, Clock, Info, Settings2, TabFiles, TabGoal, TabPlan, TabResults, TabStructure, TabTerminal, TabVerify } from "../../../../../icons/gora"
import { useT } from "../../../../../lib/i18n"
import type { TabId } from "../../../../dock/dock-model"
import { TerminalSectionActions, useTerminalCount } from "../../../../dock/tabs/terminal-tab"
import { projectQuickSettingsAtom } from "../../../../work-projects/project-quick-settings-state"
import { useStructureMode } from "../../../../work-projects/project-settings-hooks"
import { useProjectActions } from "../../../../work-projects/use-project-actions"
import { phoneNav } from "../../phone-nav"
import type { PhoneSegmentProps } from "../../phone-registry"
import { usePublishedDockContext } from "./dock-context"
import { DockPanel } from "./dock-panel"
import { useProjectScreen } from "./use-project-screen"

type Icon = ComponentType<{ size?: number }>

/** The panels the list opens as sub-screens (history steps); every other row acts directly. */
export const PROJECT_SUBS = ["files", "terminal", "tasks", "goal", "plan", "structure", "results", "verify", "details"] as const
export type ProjectSub = (typeof PROJECT_SUBS)[number]
export const isProjectSub = (value: string | null | undefined): value is ProjectSub => !!value && (PROJECT_SUBS as readonly string[]).includes(value)

const SUB_ICONS: Record<ProjectSub, Icon> = { files: TabFiles, terminal: TabTerminal, tasks: BackgroundTasks, goal: TabGoal, plan: TabPlan, structure: TabStructure, results: TabResults, verify: TabVerify, details: Info }
const SUB_TITLES: Record<ProjectSub, string> = { files: "files", terminal: "terminal", tasks: "tasks", goal: "goal", plan: "plan", structure: "structure", results: "results", verify: "verify", details: "details" }

/**
 * «Проект» (mockup 08): a list of everything the desktop dock keeps in its sections. «Файлы проекта» is two taps from the chat
 * (Проект, Файлы). Every row opens a sub-screen that is one history step, so Back returns to this list.
 */
export function ProjectSegment({ projectId, chatId, sub }: PhoneSegmentProps) {
  if (isProjectSub(sub)) return <SubScreen sub={sub} projectId={projectId} chatId={chatId} />
  return <ProjectList projectId={projectId} chatId={chatId} />
}

function ProjectList({ projectId, chatId }: { projectId: string; chatId: string | null }) {
  const t = useT()
  const screen = useProjectScreen(projectId, chatId)
  const ctx = usePublishedDockContext(screen.panelChatId)
  const structure = useStructureMode(projectId)
  const terminals = useTerminalCount(ctx?.terminalScopeKey)
  const openQuickSettings = useSetAtom(projectQuickSettingsAtom)
  const actions = useProjectActions()
  const archived = screen.wp ? actions.archivedProjectIds.has(projectId) : false
  const hasTree = !!ctx?.worktreePath
  // The terminal and files need the chat's working copy; before the chat view has published it we still show the rows
  const row = (id: ProjectSub, value?: string) => (
    <Row key={id} icon={SUB_ICONS[id]} label={t(`phoneProject.sub.${SUB_TITLES[id]}`)} value={value} onClick={() => phoneNav.pushProjectSub(id)} />
  )
  return (
    <div className="gora-pjb">
      <div className="gora-pjb-scroll">
        <h2 className="gora-pjb-group">{t("phoneProject.group.work")}</h2>
        {row("files")}
        {(hasTree || !ctx) && row("terminal", terminals > 0 ? t("phoneProject.sessions", { n: terminals }) : undefined)}
        {row("tasks")}
        <Row icon={Clock} label={t("phoneProject.sub.automations")} onClick={() => phoneNav.openView("automations")} />
        <h2 className="gora-pjb-group">{t("phoneProject.group.about")}</h2>
        {row("goal")}
        {ctx?.planPath && row("plan")}
        {structure.on && row("structure")}
        {row("results")}
        {row("verify")}
        {row("details")}
        <h2 className="gora-pjb-group">{t("phoneProject.group.manage")}</h2>
        <Row icon={Settings2} label={t("phoneProject.settings")} onClick={() => openQuickSettings(projectId)} />
        {screen.wp && <Row icon={Archive} action label={t(archived ? "macDock.projects.menu.restore" : "macDock.projects.menu.archive")} onClick={() => { if (archived) actions.restoreProjects([projectId]); else actions.projectActions(screen.wp!).find((a) => a.id === "archive")?.onSelect?.(); phoneNav.close() }} />}
      </div>
      {actions.dialogs}
    </div>
  )
}

function Row({ icon: Icon, label, value, onClick, action }: { icon: Icon; label: ReactNode; value?: string; onClick: () => void; /** An action, not a place: no chevron. */ action?: boolean }) {
  return (
    <button type="button" className="gora-pjb-row" onClick={onClick}>
      <Icon size={22} />
      <span className="gora-pjb-row-main">{label}</span>
      {value && <span className="gora-pjb-row-value">{value}</span>}
      {!action && <ChevronRight size={18} className="gora-pjb-row-chev" />}
    </button>
  )
}

/** A panel under «Проект»: ‹ and the title on top, the dock's own panel below. */
function SubScreen({ sub, projectId, chatId }: { sub: ProjectSub; projectId: string; chatId: string | null }) {
  const t = useT()
  const screen = useProjectScreen(projectId, chatId)
  const ctx = usePublishedDockContext(screen.panelChatId)
  const tab: TabId = sub
  return (
    <div className="gora-pjb" data-sub={sub}>
      <div className="gora-pjb-sub">
        <button type="button" className="gora-pjf-btn" aria-label={t("phoneProject.back")} data-phone-sub-back="" onClick={() => phoneNav.back()}><ChevronLeft size={22} /></button>
        <h2>{t(`phoneProject.sub.${SUB_TITLES[sub]}`)}</h2>
        {sub === "terminal" && ctx?.terminalScopeKey && <TerminalSectionActions scopeKey={ctx.terminalScopeKey} />}
      </div>
      <DockPanel tab={tab} projectId={projectId} chatId={chatId} />
    </div>
  )
}

