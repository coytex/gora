/**
 * The gallery of «Шаблоны»: data only. Titles, one-line descriptions and the
 * prompts live in the language packs (`automations.templates.<id>.*`), so a
 * template reads in the owner's language. Picking one only prefills the form;
 * nothing is created until the owner saves.
 */
import type { AutomationTrigger } from "./types"

export type TemplateGroup = "work" | "life"
/** Names of icons in the app's own set (src/renderer/icons/gora); each template has its own. */
export type TemplateIcon =
  | "ListChecks" | "Activity" | "ShieldCheck" | "Bug" | "GitMerge" | "Review" | "AlertTriangle" | "HardDrive" | "ListTodo" | "Plug" | "FolderInput"
  | "Sun" | "Globe" | "Wallet" | "Users" | "BookOpen" | "Flame" | "Map" | "Receipt" | "Moon"

export interface AutomationTemplate {
  id: string
  group: TemplateGroup
  icon: TemplateIcon
  /** Where it runs by default: a project the owner then picks, or the Hub. */
  target: "project" | "hub"
  trigger: AutomationTrigger
}

const at = (kind: "daily" | "weekdays", time: string): AutomationTrigger => ({ kind: "schedule", schedule: { kind, time } })
const weekly = (day: number, time: string): AutomationTrigger => ({ kind: "schedule", schedule: { kind: "weekly", days: [day], time } })

export const AUTOMATION_TEMPLATES: readonly AutomationTemplate[] = [
  // Работа и проекты
  { id: "projectDigest", group: "work", icon: "ListChecks", target: "project", trigger: at("weekdays", "18:30") },
  { id: "siteCheck", group: "work", icon: "Activity", target: "project", trigger: { kind: "schedule", schedule: { kind: "hours", every: 6, time: "08:00" } } },
  { id: "dependencies", group: "work", icon: "ShieldCheck", target: "project", trigger: weekly(1, "09:16") },
  { id: "flakyTests", group: "work", icon: "Bug", target: "project", trigger: weekly(1, "09:54") },
  { id: "releaseNotes", group: "work", icon: "GitMerge", target: "project", trigger: { kind: "commit" } },
  { id: "weeklyReview", group: "work", icon: "Review", target: "project", trigger: weekly(5, "17:00") },
  { id: "previewErrors", group: "work", icon: "AlertTriangle", target: "project", trigger: { kind: "preview_error" } },
  { id: "backupCheck", group: "work", icon: "HardDrive", target: "project", trigger: weekly(0, "10:00") },
  { id: "taskTriage", group: "work", icon: "ListTodo", target: "project", trigger: at("weekdays", "09:05") },
  { id: "newFiles", group: "work", icon: "FolderInput", target: "project", trigger: { kind: "file", folder: "inbox" } },
  { id: "webhookIntake", group: "work", icon: "Plug", target: "project", trigger: { kind: "webhook" } },
  // Жизнь
  { id: "morningBrief", group: "life", icon: "Sun", target: "hub", trigger: at("daily", "07:30") },
  { id: "industryNews", group: "life", icon: "Globe", target: "hub", trigger: weekly(1, "08:00") },
  { id: "financeWeek", group: "life", icon: "Wallet", target: "hub", trigger: weekly(0, "19:00") },
  { id: "birthdays", group: "life", icon: "Users", target: "hub", trigger: at("daily", "09:00") },
  { id: "language", group: "life", icon: "BookOpen", target: "hub", trigger: at("daily", "19:00") },
  { id: "workouts", group: "life", icon: "Flame", target: "hub", trigger: weekly(0, "18:00") },
  { id: "weekendPlan", group: "life", icon: "Map", target: "hub", trigger: weekly(5, "17:30") },
  { id: "dinners", group: "life", icon: "Receipt", target: "hub", trigger: weekly(0, "12:00") },
  { id: "eveningReview", group: "life", icon: "Moon", target: "hub", trigger: at("daily", "21:30") },
]

export const TEMPLATE_GROUPS: readonly TemplateGroup[] = ["work", "life"]
