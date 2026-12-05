/**
 * «Цель»: the board of a project's goal. The owner states a goal, the main chat's agent inspects the site and puts
 * concrete things to do on the board, asks the missing facts in one questionnaire, and «Запустить всё» turns the
 * items into project tasks. Wire types and the pure rules shared by the server and the screen. No sentences for the
 * owner here: states, numbers and the instructions for the model.
 */
import type { PassportField } from "./passport"

export type GoalItemState = "waiting" | "working" | "you" | "done"

export const GOAL_TEXT_MAX = 2000
export const GOAL_ITEMS_MAX = 24
export const GOAL_QUESTIONS_MAX = 12

export interface GoalQuestionView {
  id: string
  label: string
  hint: string
  field: PassportField | null
  answer: string
}

export interface GoalItemView {
  id: string
  title: string
  why: string
  state: GoalItemState
  /** The task chat doing it (null until the item is started). */
  chatId: string | null
  chatName: string
  /** The result card of that chat, once there is one. */
  cardId: string | null
  /** Titles of the items this one waits for. */
  waitsFor: string[]
  /** The task failed or was stopped: the owner decides what next. */
  problem: boolean
}

export type GoalPhase = "none" | "inspecting" | "ready" | "launched" | "clear"

export interface GoalBoardView {
  goal: string
  phase: GoalPhase
  /** The main chat of the project (where the inspection ran); null before the first goal. */
  chatId: string | null
  questions: GoalQuestionView[]
  /** All questions answered. */
  answered: boolean
  items: GoalItemView[]
  total: number
  done: number
  needYou: number
  working: number
  /** Items not started yet. */
  startable: number
}

export interface GoalItemInput {
  key: string
  title: string
  why: string
  objective: string
  scopePaths?: string[]
  dependsOn?: string[]
}

export interface GoalQuestionInput {
  key: string
  label: string
  hint?: string
  field?: PassportField | null
}

/** The words the agent is given for the board tool (model-facing, English). */
export const GOAL_BOARD_TOOL_NAME = "goal_board"
