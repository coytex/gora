import type { inferRouterOutputs } from "@trpc/server"
import type { RendererRouter } from "../../../lib/trpc"

type Outputs = inferRouterOutputs<RendererRouter>

export type TodayOverview = Outputs["diary"]["todayOverview"]
export type TodayHabit = TodayOverview["habits"][number]
export type TodayGoal = TodayOverview["goals"][number]
export type TodayTip = TodayOverview["tips"][number]
export type TodayTipAction = TodayTip["actions"][number]
export type TodayAgent = TodayOverview["agents"][number]
export type TodayFollowUp = TodayOverview["people"]["followUps"][number]
export type TodayBirthday = TodayOverview["people"]["birthdays"][number]
export type CalendarEntry = Outputs["calendar"]["entriesList"][number]
export type TodaySuggestedPerson = TodayOverview["peopleSuggested"][number]
export type TodayAgentDone = TodayOverview["agentsDone"][number]
export type TodayMoney = TodayOverview["money"]
