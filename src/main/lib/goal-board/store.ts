/**
 * «Цель» on the server, storage half: the board of a project's goal (the owner's words, the things to do the main
 * chat's agent put on it, the questionnaire of missing facts) in the key/value store, and the `goal_board` tool the
 * agent fills it with. No tables: the board is small and lives with the backup like the passport. Starting items
 * and the live view are in ./launch.ts and ./view.ts (they need the task runner).
 */
import { z } from "zod"
import { applyFact, PASSPORT_FIELDS, type PassportField } from "../../../shared/passport"
import { GOAL_ITEMS_MAX, GOAL_QUESTIONS_MAX, GOAL_TEXT_MAX } from "../../../shared/goal-board"
import { getJson, setJson } from "../db/kv"
import { getPassport, savePassport } from "../passport"
import { getProjectChat } from "../project-orchestrator/repository"

export interface StoredGoalItem {
  key: string
  title: string
  why: string
  objective: string
  scopePaths: string[]
  dependsOn: string[]
  /** Set when the item was started as a project task: the task's idempotency key. */
  taskKey?: string
  createdAt: number
}

export interface StoredGoalQuestion {
  key: string
  label: string
  hint: string
  field: PassportField | null
  answer?: string
}

export interface StoredGoalBoard {
  goal: string
  chatId: string | null
  /** inspecting: the agent was asked to look; ready: it put things on the board; clear: it found nothing left. */
  phase: "inspecting" | "ready" | "clear"
  startedAt: number
  items: StoredGoalItem[]
  questions: StoredGoalQuestion[]
}

const boardKey = (projectId: string) => `goal.board.v1:${projectId}`

export function emptyBoard(): StoredGoalBoard {
  return { goal: "", chatId: null, phase: "ready", startedAt: 0, items: [], questions: [] }
}

export function loadBoard(projectId: string): StoredGoalBoard {
  const raw = getJson<Partial<StoredGoalBoard>>(boardKey(projectId))
  if (!raw || typeof raw !== "object") return emptyBoard()
  return {
    goal: typeof raw.goal === "string" ? raw.goal : "",
    chatId: typeof raw.chatId === "string" ? raw.chatId : null,
    phase: raw.phase === "inspecting" || raw.phase === "clear" ? raw.phase : "ready",
    startedAt: typeof raw.startedAt === "number" ? raw.startedAt : 0,
    items: Array.isArray(raw.items) ? raw.items : [],
    questions: Array.isArray(raw.questions) ? raw.questions : [],
  }
}

export function saveBoard(projectId: string, board: StoredGoalBoard): void {
  setJson(boardKey(projectId), board)
}

/** A new goal replaces the board (tasks already started keep running; they just leave the board). */
export function startGoal(projectId: string, chatId: string, goal: string, now = Date.now()): StoredGoalBoard {
  const board: StoredGoalBoard = { goal: goal.trim().slice(0, GOAL_TEXT_MAX), chatId, phase: "inspecting", startedAt: now, items: [], questions: [] }
  saveBoard(projectId, board)
  return board
}

/** Another inspection of the same goal: the items stay, the agent adds what is left or says it is clear. */
export function startRecheck(projectId: string, chatId: string, now = Date.now()): StoredGoalBoard {
  const board = loadBoard(projectId)
  board.chatId = chatId
  board.phase = "inspecting"
  board.startedAt = now
  saveBoard(projectId, board)
  return board
}

// i18n-ignore: slug regex over model text, not UI
const cleanKey = (text: string) => text.toLowerCase().replace(/[^a-z0-9а-яё]+/gi, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "item"

/** The answers of the questionnaire go to the passport; returns how many were saved. */
export function answerQuestions(projectId: string, answers: Record<string, string>): number {
  const board = loadBoard(projectId)
  let saved = 0
  let passport = getPassport(projectId)
  for (const question of board.questions) {
    const value = (answers[question.key] ?? "").trim()
    if (!value || value === question.answer) continue
    question.answer = value.slice(0, 500)
    const field: PassportField = question.field ?? "extra"
    passport = applyFact(passport, field, value, question.label)
    saved += 1
  }
  if (saved > 0) {
    const patch: Partial<Record<PassportField, string>> = {}
    for (const field of PASSPORT_FIELDS) patch[field] = passport[field]
    savePassport(projectId, patch)
    saveBoard(projectId, board)
  }
  return saved
}

export const goalBoardToolShape = {
  action: z.enum(["set", "read", "all_clear"]).describe("set: put things to do (items) and missing facts (questions) on the owner's board, adding to what is there (same key = update; started items are not changed). read: the board as it stands. all_clear: you inspected again and nothing is left to do."),
  items: z
    .array(
      z.object({
        key: z.string().min(1).max(80).describe("Stable short key (slug). Other items name it in dependsOn."),
        title: z.string().min(1).max(120).describe("What to do, as the owner reads it in one line (e.g. 'The booking form does not send the order'). Russian when the owner writes Russian."),
        why: z.string().min(1).max(240).describe("One line: why it matters for the goal."),
        objective: z.string().min(1).max(4000).describe("The brief for the agent that will do it: what is wrong, what done looks like, where to look. Self-contained: that agent does not see this chat."),
        scopePaths: z.array(z.string().max(300)).max(40).optional().describe("Files or folders it will change. Items that share files run one after another."),
        dependsOn: z.array(z.string().max(80)).max(20).optional().describe("Keys of items that must be done first."),
      }),
    )
    .max(GOAL_ITEMS_MAX)
    .optional(),
  questions: z
    .array(
      z.object({
        key: z.string().min(1).max(80),
        label: z.string().min(1).max(160).describe("The question for the owner, short, in the owner's language (e.g. 'Which contact address should the site show?')."),
        hint: z.string().max(200).optional().describe("What kind of answer, or an example."),
        field: z.enum(PASSPORT_FIELDS).optional().describe("The passport field the answer belongs in (phone, address, hours, links, name, about, tone), else it goes to extra facts."),
      }),
    )
    .max(GOAL_QUESTIONS_MAX)
    .optional()
    .describe("Every fact the items need and the passport lacks: ask them ALL here, once. Never ask the owner in chat."),
}

export const GOAL_BOARD_TOOL_DESCRIPTION =
  "The owner's goal board of this project. When the owner states a goal, inspect the site as a visitor (screenshot at phone and desktop width, read the page source and the passport) and put what must be done on the board with action=set: one item per concrete problem (title, one-line why, a self-contained objective, scopePaths, dependsOn), and ALL missing facts as questions in the same call. Do not describe the list in chat and do not change files yourself: the owner starts the items with one button and each runs as its own task in its own copy of the site."

export function runGoalBoardTool(rawArgs: unknown, context: { chatId: string }): Record<string, unknown> {
  const parsed = z.object(goalBoardToolShape).safeParse(rawArgs ?? {})
  if (!parsed.success) return { ok: false, error: parsed.error.issues.map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`).join("; ") }
  const chat = getProjectChat(context.chatId)
  if (!chat) return { ok: false, error: "goal_board is only available in the project's main chat." }
  const projectId = chat.projectId
  const input = parsed.data
  const board = loadBoard(projectId)
  const now = Date.now()
  if (input.action === "read") return { ok: true, goal: board.goal, phase: board.phase, items: board.items.map((item) => ({ key: item.key, title: item.title, started: Boolean(item.taskKey), dependsOn: item.dependsOn })), questions: board.questions.map((q) => ({ key: q.key, label: q.label, answer: q.answer ?? null })), passport: getPassport(projectId) }
  if (input.action === "all_clear") {
    if (board.items.some((item) => !item.taskKey)) return { ok: false, error: "There are items on the board that were not started yet; the owner decides on them first." }
    board.phase = "clear"
    board.chatId = context.chatId
    saveBoard(projectId, board)
    return { ok: true, phase: "clear" }
  }
  const items = input.items ?? []
  const questions = input.questions ?? []
  if (items.length === 0 && questions.length === 0) return { ok: false, error: "set needs items and/or questions." }
  board.chatId = context.chatId
  const keys = new Set([...board.items.map((item) => item.key), ...items.map((item) => cleanKey(item.key))])
  for (const item of items) {
    const key = cleanKey(item.key)
    const stored: StoredGoalItem = {
      key,
      title: item.title.trim(),
      why: item.why.trim(),
      objective: item.objective.trim(),
      scopePaths: item.scopePaths ?? [],
      dependsOn: [...new Set((item.dependsOn ?? []).map(cleanKey))].filter((dep) => dep !== key && keys.has(dep)),
      createdAt: now,
    }
    const index = board.items.findIndex((existing) => existing.key === key)
    if (index < 0) board.items.push(stored)
    else if (!board.items[index]!.taskKey) board.items[index] = { ...stored, createdAt: board.items[index]!.createdAt }
  }
  if (board.items.length > GOAL_ITEMS_MAX) board.items = board.items.slice(-GOAL_ITEMS_MAX)
  const passport = getPassport(projectId)
  for (const question of questions) {
    const key = cleanKey(question.key)
    // A fact the passport already has is not asked again
    if (question.field && passport[question.field].trim()) continue
    const index = board.questions.findIndex((existing) => existing.key === key)
    const stored: StoredGoalQuestion = { key, label: question.label.trim(), hint: (question.hint ?? "").trim(), field: question.field ?? null, ...(index >= 0 && board.questions[index]!.answer ? { answer: board.questions[index]!.answer } : {}) }
    if (index < 0) board.questions.push(stored)
    else board.questions[index] = stored
  }
  board.phase = "ready"
  saveBoard(projectId, board)
  return { ok: true, items: board.items.length, questions: board.questions.length, note: "The owner sees the board now. Say in one short sentence that the board is ready; do not repeat the list." }
}
