import { translate } from "../../../lib/i18n"

/** The pure part of «Шаги»: merging, counting and the one-line text. No React, no atoms. */

/** One agent step: a todo from TodoWrite or a task from TaskCreate / TaskUpdate. */
export interface StepItem {
  content: string
  status: "pending" | "in_progress" | "completed"
  activeForm?: string
}

/** The shape of a task from the task tools (a subset of TaskToolItem). */
export interface StepTask {
  id: string
  subject: string
  activeForm?: string
  status: "pending" | "in_progress" | "completed"
}

export interface StepsSummary {
  total: number
  completed: number
  /** The step in progress, else the first pending one, else null (nothing left or no steps) */
  current: StepItem | null
  allDone: boolean
}

/** Task tools win over the legacy todo list when they carry data. */
export function mergeSteps(legacy: StepItem[], tasks: StepTask[]): StepItem[] {
  if (tasks.length > 0) {
    return tasks.map((task) => ({
      content: `${task.id}. ${task.subject}`,
      status: task.status,
      activeForm: task.activeForm,
    }))
  }
  return legacy
}

export function summarizeSteps(steps: StepItem[]): StepsSummary {
  const completed = steps.filter((step) => step.status === "completed").length
  const current =
    steps.find((step) => step.status === "in_progress") ??
    steps.find((step) => step.status === "pending") ??
    null
  return {
    total: steps.length,
    completed,
    current,
    allDone: steps.length > 0 && completed === steps.length,
  }
}

/** What a step is called in a row: «Пишу тесты» while it runs, its own text otherwise. */
export function stepLabel(step: StepItem): string {
  return step.status === "in_progress" && step.activeForm ? step.activeForm : step.content
}

/** The same label without the «3. » task number, for a one-line summary. */
export function stepShortLabel(step: StepItem): string {
  return stepLabel(step).replace(/^\d+\.\s+/, "")
}

/** «Шаги 3/7 · Пишу тесты»: the text of the line above the composer. Null when there are no steps. */
export function stepsLineText(summary: StepsSummary): string | null {
  if (summary.total === 0) return null
  const head = translate("macDock.steps.line", { completed: summary.completed, total: summary.total })
  if (summary.allDone) return translate("macDock.steps.lineAllDone", { head })
  return summary.current ? translate("macDock.steps.lineCurrent", { head, label: stepShortLabel(summary.current) }) : head
}
