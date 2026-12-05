/**
 * Who a task agent's question goes to first. The hard rules live in code, not in a model's judgment: a question about
 * money, deleting, publishing, credentials or anything irreversible is the owner's, and so is every question when the
 * owner's policy is «always ask me». Everything else goes to the project's main agent first.
 */
import { kv, type KvSqlite } from "../db/kv"

export type QuestionRisk = "normal" | "high"
/**
 * main-first: the main agent settles the simple, the hard rules go to the owner (default).
 * always-owner: every question goes to the owner.
 * autonomous: the main agent answers everything itself, the hard rules included; the owner is never the deadline fallback.
 */
export type QuestionRouting = "main-first" | "always-owner" | "autonomous"

/** The parts of a question the rules read (the `ask-user-question` format). */
export interface RiskQuestion {
  question?: string
  header?: string
  options?: Array<{ label?: string; description?: string }>
}

export interface RiskAssessment {
  risk: QuestionRisk
  /** Rule names that fired (stable ids, also shown to the main agent). */
  reasons: string[]
}

const RULES: Array<{ id: string; pattern: RegExp }> = [
  // i18n-ignore: pattern over what agents write, not UI
  { id: "money", pattern: /\b(pay(?:ment|ing)?|paid|purchase|buy(?:ing)?|billing|invoice|charge[sd]?|refund|subscription|checkout|credit card|spend(?:ing)?|cost[s]? (?:money|\$)|top[- ]?up|\$\s?\d|€\s?\d|usd|eur)\b|оплат|платёж|платеж|куп(?:ить|им|ить)|покуп|счёт|счет на|списан|подписк|тарифиц|деньг|руб(?:л|\.)|₽/i },
  // i18n-ignore: pattern over what agents write, not UI
  { id: "delete", pattern: /\b(delet(?:e|ing)|remove permanently|drop (?:table|database|the)|wipe|destroy|purge|truncate|rm -rf|force[- ]push|reset --hard|erase)\b|удал[иья]|сотр[её]м|стереть|очист(?:ить|им) (?:баз|все)/i },
  // i18n-ignore: pattern over what agents write, not UI
  { id: "publish", pattern: /\b(publish|deploy(?:ing)? to (?:prod|production|live)|go live|release to|send (?:an? )?(?:e-?mail|message|newsletter)|tweet|announce|merge (?:to|into) (?:main|master|production)|push to (?:main|master|prod))\b|опубликов|выложить|задеплоить на прод|выкатить|разослать|отправить (?:письм|рассылк)|в прод(?:акшен)?\b/i },
  // i18n-ignore: pattern over what agents write, not UI
  { id: "credentials", pattern: /\b(password|passphrase|api[ _-]?key|secret key|access token|private key|credential[s]?|login (?:and|with)|2fa|one-time code)\b|парол|токен доступа|ключ api|api-ключ|секретн|учётн(?:ые|ую) данн|логин и/i },
  // i18n-ignore: pattern over what agents write, not UI
  { id: "irreversible", pattern: /\b(irreversib|cannot be undone|can't be undone|no way back|permanent(?:ly)?|point of no return|production database|live data|migrat(?:e|ion) (?:the )?(?:prod|production|live))\b|необратим|нельзя отменить|без возможности отката|навсегда|боев(?:ую|ой) баз/i },
]

/**
 * A request to leave plan mode (an ACP agent's «Yes, restore previous mode», «Yes, and auto-accept edits», «Ready to
 * implement?», «approve the plan»): a technical step the lead settles, whatever the plan text says (a plan about payments is
 * not a payment). What the plan then does is gated where it runs, not by this question.
 */
const PLAN_MODE_DISTINCT = /restore (?:the )?previous mode|auto-accept edits|manually approve edits/i
const PLAN_MODE_ANY = /^(?:yes|no|да|нет)\b|restore (?:the )?previous mode|auto-accept edits|manually approve edits|keep planning|stay in plan mode/i // i18n-ignore: pattern over option labels, not UI

// i18n-ignore: pattern over what agents write, not UI
const PLAN_BODY_HARD = /\b(rm -rf|drop (?:table|database)|truncate table|force[- ]push|reset --hard|production database|live data|wipe|send (?:the |a )?payment|transfer (?:the )?(?:money|funds))\b|боев(?:ую|ой) баз|переведи деньги/i

/** Only the ACP shape counts: every option is one of the plan-mode choices and at least one is distinctive (not a bare Yes/No). */
export function isPlanModeExit(questions: readonly RiskQuestion[]): boolean {
  if (!questions.length) return false
  const labels = questions.flatMap((item) => (item.options ?? []).map((option) => `${option.label ?? ""}`.trim()))
  return labels.length > 0 && labels.every((label) => PLAN_MODE_ANY.test(label)) && labels.some((label) => PLAN_MODE_DISTINCT.test(label))
}

function questionText(questions: readonly RiskQuestion[]): string {
  return questions
    .map((item) => [item.header, item.question, ...(item.options ?? []).flatMap((option) => [option.label, option.description])]
      .filter((part): part is string => typeof part === "string" && part.length > 0).join(" "))
    .join("\n")
}

/** Read the question (and anything the agent declared about it) against the hard rules. */
export function assessQuestionRisk(questions: readonly RiskQuestion[], declared?: { risk?: unknown }): RiskAssessment {
  // The plan body is not read for a plan-mode exit (a plan about payments is not a payment); the header and the option labels still are.
  const planExit = isPlanModeExit(questions)
  const text = planExit
    ? questions.map((item) => [item.header, ...(item.options ?? []).map((option) => option.label)].filter((part): part is string => typeof part === "string").join(" ")).join("\n")
    : questionText(questions)
  const reasons = RULES.filter((rule) => rule.pattern.test(text)).map((rule) => rule.id)
  // The labels are written by the agent, so a plan-mode look-alike must not hide a body that names a hard-destructive step.
  if (planExit && !reasons.length && questions.some((item) => PLAN_BODY_HARD.test(`${item.question ?? ""}`))) reasons.push("irreversible")
  // An agent that calls its own question high-risk is believed; one that calls it low is not (the rules decide).
  if (declared?.risk === "high" && !reasons.includes("declared")) reasons.push("declared")
  return { risk: reasons.length ? "high" : "normal", reasons }
}

const POLICY_KEY = "question_routing"
const policyKey = (orchestratorChatId?: string) => (orchestratorChatId ? `${POLICY_KEY}:${orchestratorChatId}` : POLICY_KEY)
export const DEFAULT_QUESTION_ROUTING: QuestionRouting = "main-first"

export function isQuestionRouting(value: unknown): value is QuestionRouting {
  return value === "main-first" || value === "always-owner" || value === "autonomous"
}

/** The owner's policy: the project's own setting, else the global one, else main agent first. */
export function getQuestionRouting(orchestratorChatId?: string, sqlite?: KvSqlite): QuestionRouting {
  try {
    for (const key of [policyKey(orchestratorChatId), POLICY_KEY]) {
      const stored = kv.get(key, sqlite)
      if (isQuestionRouting(stored)) return stored
    }
  } catch {
    // No profile open: the default.
  }
  return DEFAULT_QUESTION_ROUTING
}

export function setQuestionRouting(routing: QuestionRouting, orchestratorChatId?: string, sqlite?: KvSqlite): QuestionRouting {
  if (!isQuestionRouting(routing)) throw new Error(`Unknown question routing: ${String(routing)}`)
  kv.set(policyKey(orchestratorChatId), routing, sqlite)
  return routing
}

const DEADLINE_KEY = "question_deadline_minutes"
const deadlineKey = (orchestratorChatId?: string) => (orchestratorChatId ? `${DEADLINE_KEY}:${orchestratorChatId}` : DEADLINE_KEY)
export const DEFAULT_QUESTION_DEADLINE_MINUTES = 10
export const MIN_QUESTION_DEADLINE_MINUTES = 1
export const MAX_QUESTION_DEADLINE_MINUTES = 240

const clampDeadline = (minutes: number): number =>
  Math.min(MAX_QUESTION_DEADLINE_MINUTES, Math.max(MIN_QUESTION_DEADLINE_MINUTES, Math.round(minutes)))

/** What the project itself set (null: it follows the global setting). */
export function getOwnQuestionPolicy(orchestratorChatId: string, sqlite?: KvSqlite): { routing: QuestionRouting | null; deadlineMinutes: number | null } {
  try {
    const routing = kv.get(policyKey(orchestratorChatId), sqlite)
    const deadline = Number(kv.get(deadlineKey(orchestratorChatId), sqlite))
    return {
      routing: isQuestionRouting(routing) ? routing : null,
      deadlineMinutes: Number.isFinite(deadline) && deadline > 0 ? clampDeadline(deadline) : null,
    }
  } catch {
    return { routing: null, deadlineMinutes: null }
  }
}

/** How long the main agent has to answer a task's question before it goes to the owner: the project's own value, else the global one, else 10 minutes. */
export function getQuestionDeadlineMinutes(orchestratorChatId?: string, sqlite?: KvSqlite): number {
  try {
    for (const key of [deadlineKey(orchestratorChatId), DEADLINE_KEY]) {
      const stored = Number(kv.get(key, sqlite))
      if (Number.isFinite(stored) && stored > 0) return clampDeadline(stored)
    }
  } catch {
    // No profile open: the default.
  }
  return DEFAULT_QUESTION_DEADLINE_MINUTES
}

/** `null` drops the project's own value (it follows the global one again); for the global key it restores the default. */
export function setQuestionDeadlineMinutes(minutes: number | null, orchestratorChatId?: string, sqlite?: KvSqlite): number {
  if (minutes === null) kv.remove(deadlineKey(orchestratorChatId), sqlite)
  else kv.set(deadlineKey(orchestratorChatId), String(clampDeadline(minutes)), sqlite)
  return getQuestionDeadlineMinutes(orchestratorChatId, sqlite)
}

/** Drop the project's own routing so it follows the global one again. */
export function clearQuestionRouting(orchestratorChatId: string, sqlite?: KvSqlite): void {
  kv.remove(policyKey(orchestratorChatId), sqlite)
}

/** One line for the main agent's context: which question mode the owner chose for this project. */
export function questionRoutingContextLine(routing: QuestionRouting): string {
  // i18n-ignore: text for the main agent
  switch (routing) {
    case "autonomous":
      return "Question mode: AUTONOMOUS. You answer every task question yourself, including money, publishing and irreversible ones; the owner is not asked and nothing escalates to them on a deadline. Record each decision with a one-line rationale (action=answer). ask_owner only for what you physically cannot do without the owner: a password, credential, 2FA code or access they must enter."
    case "always-owner":
      return "Question mode: ALWAYS ASK THE OWNER. Every task question goes straight to the owner; do not answer them, you may add context in your next message."
    default:
      return "Question mode: MAIN AGENT FIRST. You settle technical, reversible, tiny-cost questions; money, publishing, deleting, credentials and irreversible ones are the owner's (marked, do not answer them), and unanswered ones go to the owner after the deadline."
  }
}

export interface QuestionRoute {
  to: "main" | "owner"
  risk: QuestionRisk
  reasons: string[]
}

/** Decide who is asked first: the hard rules, then the owner's policy, then the main agent. */
export function routeQuestion(
  questions: readonly RiskQuestion[],
  options: { routing?: QuestionRouting; declared?: { risk?: unknown } } = {},
): QuestionRoute {
  const assessment = assessQuestionRisk(questions, options.declared)
  if (options.routing === "always-owner") return { to: "owner", risk: assessment.risk, reasons: [...assessment.reasons, "owner_policy"] }
  // «Decides everything itself»: the rules still name the risk (the main agent reads it), but the owner is not asked.
  if (options.routing === "autonomous") return { to: "main", risk: assessment.risk, reasons: assessment.reasons }
  if (assessment.risk === "high") return { to: "owner", risk: "high", reasons: assessment.reasons }
  return { to: "main", risk: "normal", reasons: [] }
}
