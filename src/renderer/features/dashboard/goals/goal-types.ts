import type { inferRouterOutputs } from "@trpc/server"
import type { RendererRouter } from "../../../lib/trpc"

type Outputs = inferRouterOutputs<RendererRouter>

export type GoalSummary = Outputs["goals"]["list"][number]
export type GoalDetail = Outputs["goals"]["get"]
export type GoalMilestone = GoalDetail["milestones"][number]
export type GoalLink = GoalDetail["links"][number]
export type GoalEvent = GoalDetail["events"][number]
export type GoalLinkKind = GoalLink["kind"]
export type GoalMutationResult = Outputs["goals"]["update"]
export type HabitRow = Outputs["habits"]["list"][number]
export type ReminderRow = Outputs["reminders"]["list"][number]
export type BoardRow = Outputs["boards"]["list"][number]
export type BoardTaskRow = Outputs["boards"]["tasksList"][number]
