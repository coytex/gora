import type { ProjectTaskView, TaskReport } from "./types"

// i18n-ignore: patterns over what agents write, not UI
const NON_ACTION = /не\s+(?:требу|нужн|выполня|делал|проводил|потребу)|(?:^|[\s,;.:-])нет(?:[\s,;.:]|$)|отсутств|нечего|ничего|\bnone\b|\bn\/a\b|nothing|not\s+(?:required|needed|necessary|performed|done)|no\s+(?:further|next|follow|action|product|more)|\boptional|опционально|по\s+желанию|при\s+желании|\bif\s+(?:needed|desired|wanted)|\bnice[- ]to[- ]have|\bunnecessary/i
// i18n-ignore: patterns over what agents write, not UI
const OWNER_DECISION = /решени|подтвер|разреш|одобр|согласу|владел|\bowner\b|\bdecid|\bapprov|\bconfirm|\bpermission|\bask\b|\bchoose\b|выбер/i

/** A next step that asks for nothing ("not required", "none", "optionally ..."), or one that is only routine. */
export function isNonActionStep(step: string): boolean {
  const text = step.trim()
  if (!text) return true
  if (NON_ACTION.test(text)) return true
  return false
}

/** Next steps that may need someone's decision. */
export function actionableNextSteps(steps: readonly string[]): string[] {
  return steps.filter(step => !isNonActionStep(step))
}

/**
 * Does a task update need the orchestrator's decision, i.e. an LLM turn?
 *
 * Only one kind of update does not: a finished task whose agent reported
 * "completed" itself, with every test green, no next step that asks for
 * anything, nothing waiting on it that needs a look, and no branch with changes
 * to review or integrate. Agents fill nextSteps with non-actions ("not
 * required", "none", "optionally ..."), so those do not count; and when the
 * tests ran and all passed, routine follow-ups that name no owner decision do
 * not count either.
 * Everything else is the orchestrator's to decide: failed, needs input,
 * stalled, partial or blocked reports, next steps, red tests, a report Gora had
 * to generate, a limit or a note (a restart, a queued dependent, a model
 * substitution), and finished work in a worktree that still has to be integrated.
 */
export function updateNeedsDecision(
  task: Pick<ProjectTaskView, "status" | "report" | "branch">,
  extra: { limit?: string | null; unreported?: string | null; note?: string | null; earlierReport?: boolean } = {},
): boolean {
  if (task.status !== "done") return true
  if (extra.limit || extra.unreported || extra.note || extra.earlierReport) return true
  const report: TaskReport | null = task.report
  if (!report || report.generated) return true
  if (report.status !== "completed") return true
  if (report.tests.some(test => test.result === "fail")) return true
  const greenTests = report.tests.length > 0 && report.tests.every(test => test.result === "pass")
  const steps = report.nextSteps.filter(step => step.trim())
  if (greenTests ? steps.some(step => OWNER_DECISION.test(step)) : actionableNextSteps(steps).length > 0) return true
  if (task.branch && report.filesChanged.length > 0) return true
  return false
}
