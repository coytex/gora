import {
  CLAUDE_EFFORT_LEVELS,
  isReasoningLevel,
  parseModelVariant,
  reasoningLevelLabel,
  REASONING_LEVELS,
  type ClaudeEffortLevel,
  type ReasoningCapability,
  type ReasoningSelection,
  type UltraMode,
} from "./model-config"
import type { Translate } from "./i18n"

/**
 * The reasoning level of one project task (`project_tasks action=create
 * effort`) or one managed Task child (`Task effort`). The same vocabulary as
 * the composer's levels (`ReasoningLevel` in model-config.ts) plus «Ультракод»:
 * `ultra` (the mode at its own level) and `ultra:<level>` (the mode at a
 * chosen level, where it keeps one: Claude's ultracode, Gora's fan-out).
 * Checked per provider and model against the engine catalog:
 *   - Codex / Cursor: the level is the model id's suffix (`gpt-6-luna[high]`,
 *     `…[ultra]`), so the allowed words are the suffixes its catalog offers;
 *     a model without `[ultra]` fans out at the level its id carries.
 *   - Claude: the model's own `--effort` levels (CLAUDE_EFFORT_LEVELS, or
 *     off/on for a budget-only model) and `ultra` (native ultracode where
 *     the CLI runs it for that model, else Gora's fan-out guide).
 *   - Kimi: its ACP `thinking` option values for that model; `ultra` fans out.
 *   - Other providers take no level.
 * At turn time a stored effort becomes a `ReasoningSelection`
 * (`taskEffortSelection`), the one input every engine already maps.
 */
export const CLAUDE_TASK_EFFORTS = CLAUDE_EFFORT_LEVELS
export type ClaudeTaskEffort = ClaudeEffortLevel

/** «Ультракод» as a task effort. */
export const ULTRA_EFFORT = "ultra" as const

/** The plain words a task or child effort can be: a reasoning level or `ultra` (`ultra:<level>` combines them). */
export const TASK_EFFORT_VALUES = [...REASONING_LEVELS, ULTRA_EFFORT] as const
export type TaskEffort = (typeof TASK_EFFORT_VALUES)[number]

export const TASK_EFFORT_MAX_LENGTH = 40

const ULTRA_LEVEL_PREFIX = `${ULTRA_EFFORT}:`

/** «Ультракод» as a stored effort: `ultra`, or `ultra:<level>` when a level is chosen under it. */
export function ultraTaskEffort(level?: string | null): string {
  return level ? `${ULTRA_LEVEL_PREFIX}${level}` : ULTRA_EFFORT
}

/**
 * The two parts of an effort word: `high` → level; `ultra` → the mode alone;
 * `ultra:high` → both. The level is not checked here (a provider's own words
 * pass). Null: empty or malformed (`ultra:`).
 */
export function splitTaskEffort(effort: string | null | undefined): { level: string | null; ultra: boolean } | null {
  const value = effort?.trim()
  if (!value) return null
  if (value === ULTRA_EFFORT) return { level: null, ultra: true }
  if (value.startsWith(ULTRA_LEVEL_PREFIX)) {
    const level = value.slice(ULTRA_LEVEL_PREFIX.length).trim()
    return level && level !== ULTRA_EFFORT ? { level, ultra: true } : null
  }
  return { level: value, ultra: false }
}

/**
 * A stored effort as the owner reads it, with the shared level names:
 * `high` → «Высокий», `ultra` → «Ультракод», `ultra:low` → «Ультракод · Низкий».
 * A provider's own word that is not a known level is shown as it is.
 */
export function taskEffortLabel(effort: string, t: Translate): string {
  const parts = splitTaskEffort(effort)
  if (!parts) return effort
  const level = parts.level === null ? null : isReasoningLevel(parts.level) ? reasoningLevelLabel(parts.level, t) : parts.level
  if (!parts.ultra) return level ?? effort
  const ultra = t("shared.model.ultra.label")
  return level ? `${ultra} · ${level}` : ultra
}

export function isClaudeTaskEffort(value: unknown): value is ClaudeTaskEffort {
  return typeof value === "string" && (CLAUDE_TASK_EFFORTS as readonly string[]).includes(value)
}

/** A stored effort every engine can read: a level, `ultra` or `ultra:<level>`. */
export function isTaskEffort(value: unknown): value is string {
  return typeof value === "string" && taskEffortSelection(value) !== null
}

/** The engine's reasoning selection for a stored effort; null = none (the model's default). */
export function taskEffortSelection(effort: string | null | undefined): ReasoningSelection | null {
  const parts = splitTaskEffort(effort)
  if (!parts) return null
  if (parts.level === null) return { level: null, ultra: true }
  return isReasoningLevel(parts.level) ? { level: parts.level, ultra: parts.ultra } : null
}

/**
 * The task efforts of a Claude model: its real levels when discovery knows
 * them (a budget-only model: off/on), else the five `--effort` levels (the
 * CLI lowers an unsupported one itself). `ultra` is listed separately.
 */
export function claudeTaskEfforts(reasoning: ReasoningCapability | null | undefined): string[] {
  if (!reasoning) return [...CLAUDE_TASK_EFFORTS]
  return reasoning.levels.filter(level => level === "off" || level === "on" || isClaudeTaskEffort(level))
}

/** How «Ультракод» runs on a Claude model (unknown: fan-out). Budget-only models have none. */
export function claudeTaskUltra(reasoning: ReasoningCapability | null | undefined): UltraMode | null {
  return reasoning ? reasoning.ultra : "fanout"
}

/**
 * A task's stored effort as the default selection of its own chat: a turn the
 * owner types there (no selection of its own) runs as the task's turns do, and
 * the composer shows that level. Only in the task's sub-chat and on its
 * provider. A level in the model id (Codex) travels there, so only a
 * fanned-out «Ультракод» is a selection then. Undefined: nothing to apply.
 */
export function taskChatSelection(
  task: { taskSubChatId?: string | null; provider: string; model?: string | null; effort?: string | null } | null | undefined,
  subChatId: string,
  provider: string,
): ReasoningSelection | undefined {
  if (!task?.effort || task.provider !== provider) return undefined
  if (task.taskSubChatId && task.taskSubChatId !== subChatId) return undefined
  const selection = taskEffortSelection(task.effort)
  if (!selection) return undefined
  const inId = task.model ? parseModelVariant(task.model).effort : null
  if (inId) return selection.ultra && inId !== ULTRA_EFFORT ? { level: null, ultra: true } : undefined
  return selection
}
