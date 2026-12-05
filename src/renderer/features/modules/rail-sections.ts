import { Activity, AgentCard, Brain, Calendar, FileCabinet, KanbanSquare, MessageSquare, NotebookPen, Sprout, Studio, Sun, Users, Wallet } from "../../icons/gora"

type Icon = typeof MessageSquare

/** The rail's sections: the name, the icon (the rail's own) and the one line settings gives each. */
export const RAIL_SECTION_META: Record<string, { labelKey: string; aboutKey: string; icon: Icon }> = {
  chat: { labelKey: "shell.dashboardRail.chat", aboutKey: "settings.modules.about.chat", icon: MessageSquare },
  agents: { labelKey: "goraAgents.sidebar", aboutKey: "goraAgents.page.subtitle", icon: AgentCard },
  today: { labelKey: "common.today", aboutKey: "settings.modules.about.today", icon: Sun },
  analytics: { labelKey: "shell.dashboardRail.analytics", aboutKey: "settings.modules.about.analytics", icon: Activity },
  people: { labelKey: "shell.dashboardRail.people", aboutKey: "settings.modules.about.people", icon: Users },
  memory: { labelKey: "shell.dashboardRail.memory", aboutKey: "settings.modules.about.memory", icon: Brain },
  goals: { labelKey: "shell.dashboardRail.growth", aboutKey: "settings.modules.about.goals", icon: Sprout },
  calendar: { labelKey: "shell.dashboardRail.calendar", aboutKey: "settings.modules.about.calendar", icon: Calendar },
  // Single writing surface: no duplicate Notes vault tab
  diary: { labelKey: "shell.dashboardRail.spaces", aboutKey: "settings.modules.about.diary", icon: NotebookPen },
  files: { labelKey: "shell.dashboardRail.files", aboutKey: "settings.modules.about.files", icon: FileCabinet },
  studio: { labelKey: "shell.dashboardRail.studio", aboutKey: "settings.modules.about.studio", icon: Studio },
  boards: { labelKey: "shell.dashboardRail.boards", aboutKey: "settings.modules.about.boards", icon: KanbanSquare },
  finance: { labelKey: "shell.dashboardRail.finance", aboutKey: "settings.modules.about.finance", icon: Wallet },
}
