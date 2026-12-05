/**
 * «Что ждёт вас»: everything across the owner's projects that needs his decision (result cards waiting for «Принять» /
 * «Отклонить» / «Доработать…», and open question cards), as the phone reads it. Wire types and the small pure rules
 * shared by the server and the tests. No sentences here: the phone words everything.
 */
import type { ResultCardView } from "./preview-results"
import type { PassportQuestionView } from "./passport"

export interface WaitingResult {
  kind: "result"
  /** The card id. */
  id: string
  projectId: string
  projectName: string
  chatId: string
  chatName: string
  summary: string
  createdAt: number
  files: number
  added: number
  removed: number
  sizes: ResultCardView["sizes"]
  shotsAt: number
  shotsFailed: boolean
  state: "waiting" | "rework"
  madeUp: ResultCardView["madeUp"]
  madeUpPending: number
  /** Tasks that stand still until this one is decided. */
  blocks: number
}

export interface WaitingQuestion {
  kind: "question"
  /** The need id. */
  id: string
  projectId: string
  projectName: string
  chatId: string
  chatName: string
  what: string
  placeholder: string
  where: string
  createdAt: number
  blocks: number
}

export type WaitingItem = WaitingResult | WaitingQuestion

export interface WaitingList {
  items: WaitingItem[]
  /** All tasks that stand still until the owner decides something. */
  blocked: number
}

/** One row of the live snapshot the phone raises notifications from (no pictures, no lists). */
export interface WaitingLite {
  kind: "result" | "question"
  id: string
  chatId: string
  projectName: string
  /** A result: the chat's name. A question: the question itself. */
  title: string
  summary: string
  madeUpPending: number
  blocks: number
  createdAt: number
}

export interface WaitingSnapshot {
  seq: number
  blocked: number
  items: WaitingLite[]
}

export const WAITING_REWORK_MAX = 2000

export function waitingLite(item: WaitingItem): WaitingLite {
  return item.kind === "result"
    ? { kind: "result", id: item.id, chatId: item.chatId, projectName: item.projectName, title: item.chatName, summary: item.summary, madeUpPending: item.madeUpPending, blocks: item.blocks, createdAt: item.createdAt }
    : { kind: "question", id: item.id, chatId: item.chatId, projectName: item.projectName, title: item.what, summary: "", madeUpPending: 0, blocks: item.blocks, createdAt: item.createdAt }
}

/** Everything the owner can see of the list, in one string: equal strings mean nothing changed (no new event). */
export function waitingFingerprint(list: WaitingList): string {
  return JSON.stringify([list.blocked, list.items.map((item) => (item.kind === "result" ? [item.id, item.state, item.madeUpPending, item.shotsAt, item.summary, item.blocks] : [item.id, item.what, item.blocks]))])
}

export type { PassportQuestionView }
