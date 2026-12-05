/**
 * The layout pipeline's profile half, in the key/value store (no tables): the owner's acceptances and the notes written to screen cards
 * (`design.pipeline.v1:<project>`), and the registry of the build tasks plan_build made (`design.tasks.v1:<project>`). Shots have their own
 * key (shots.ts). All of it is temporary or the owner's, never git.
 * Every function takes the kv handle last so tests can pass an in-memory one.
 */
import { randomBytes } from "node:crypto"
import { z } from "zod"
import { getJson, setJson, type KvSqlite } from "../../db/kv"
import {
  acceptanceSchema, addNote, pipelineStateSchema, PIPELINE_LIMITS, type ScreenAcceptance, type ScreenNote, type ScreenNoteKind,
} from "../../../../shared/design-pipeline"

export const pipelineKeys = {
  state: (projectId: string) => `design.pipeline.v1:${projectId}`,
  tasks: (projectId: string) => `design.tasks.v1:${projectId}`,
}

// ---- acceptances and notes ----
export interface PipelineState { acceptances: ScreenAcceptance[]; notes: ScreenNote[] }
const EMPTY: PipelineState = { acceptances: [], notes: [] }

/** Tolerant: a malformed value reads as empty, never throws. */
export function loadPipelineState(projectId: string, sqlite?: KvSqlite): PipelineState {
  try {
    const parsed = pipelineStateSchema.safeParse(getJson<unknown>(pipelineKeys.state(projectId), sqlite) ?? EMPTY)
    return parsed.success ? parsed.data : { acceptances: [], notes: [] }
  } catch {
    return { acceptances: [], notes: [] }
  }
}

const savePipelineState = (projectId: string, state: PipelineState, sqlite?: KvSqlite) => setJson(pipelineKeys.state(projectId), pipelineStateSchema.parse(state), sqlite)

const noteId = () => `note-${randomBytes(5).toString("hex")}`

export interface AcceptInput { screen: string; hash: string; shotIds: readonly string[]; comment?: string; withoutShots?: boolean }

/** Record the owner's acceptance of a screen as it is now (a second acceptance replaces the first); a comment becomes a note on the card. */
export function acceptScreen(projectId: string, input: AcceptInput, now: number, sqlite?: KvSqlite): ScreenAcceptance {
  const state = loadPipelineState(projectId, sqlite)
  const comment = input.comment?.trim().slice(0, PIPELINE_LIMITS.noteText) || undefined
  const acceptance = acceptanceSchema.parse({
    screen: input.screen, hash: input.hash, shotIds: [...input.shotIds].sort(), at: now,
    ...(comment ? { comment } : {}), ...(input.withoutShots ? { withoutShots: true } : {}),
  })
  let notes = state.notes
  if (comment) notes = addNote(notes, { id: noteId(), screen: input.screen, text: comment, kind: "accepted", at: now })
  savePipelineState(projectId, { acceptances: [...state.acceptances.filter((a) => a.screen !== input.screen), acceptance], notes }, sqlite)
  return acceptance
}

/** Take the acceptance back; the comment (what to fix) becomes a note on the card. False when the screen was not accepted. */
export function unacceptScreen(projectId: string, screen: string, comment: string | undefined, now: number, sqlite?: KvSqlite): boolean {
  const state = loadPipelineState(projectId, sqlite)
  const had = state.acceptances.some((a) => a.screen === screen)
  const text = comment?.trim().slice(0, PIPELINE_LIMITS.noteText)
  if (!had && !text) return false
  const notes = text ? addNote(state.notes, { id: noteId(), screen, text, kind: "unaccepted", at: now }) : state.notes
  savePipelineState(projectId, { acceptances: state.acceptances.filter((a) => a.screen !== screen), notes }, sqlite)
  return had
}

/** A comment on a screen card that changes no acceptance. */
export function noteScreen(projectId: string, screen: string, text: string, now: number, sqlite?: KvSqlite, kind: ScreenNoteKind = "comment"): ScreenNote {
  const state = loadPipelineState(projectId, sqlite)
  const note: ScreenNote = { id: noteId(), screen, text: text.trim().slice(0, PIPELINE_LIMITS.noteText), kind, at: now }
  savePipelineState(projectId, { acceptances: state.acceptances, notes: addNote(state.notes, note) }, sqlite)
  return note
}

export function notesOf(state: PipelineState, screen: string): ScreenNote[] {
  return state.notes.filter((n) => n.screen === screen).sort((a, b) => a.at - b.at)
}

/** Forget the acceptance and the notes of removed screens. */
export function dropScreenState(projectId: string, screens: readonly string[], sqlite?: KvSqlite): void {
  const state = loadPipelineState(projectId, sqlite)
  if (!state.acceptances.some((a) => screens.includes(a.screen)) && !state.notes.some((n) => screens.includes(n.screen))) return
  savePipelineState(projectId, { acceptances: state.acceptances.filter((a) => !screens.includes(a.screen)), notes: state.notes.filter((n) => !screens.includes(n.screen)) }, sqlite)
}

// ---- the registry of build tasks plan_build made ----
export const DESIGN_BUILD_PREFIX = "design-build:"
const TERMINAL = new Set(["done", "failed", "cancelled"])
const MAX_TASKS = 600

const taskEntrySchema = z.object({
  /** The idempotency key of the task. */
  key: z.string().min(1).max(200),
  taskId: z.string().min(1).max(120),
  /** The task's own chat: a claim `by` it belongs to this task. */
  taskChatId: z.string().min(1).max(200),
  kind: z.enum(["base", "screen"]),
  screen: z.string().max(400).optional(),
  status: z.string().min(1).max(40),
  title: z.string().max(200).optional(),
  at: z.number().int().nonnegative(),
}).strict()
export type DesignTaskEntry = z.infer<typeof taskEntrySchema>
const tasksSchema = z.object({ tasks: z.array(taskEntrySchema).max(MAX_TASKS) }).strict()

export function loadDesignTasks(projectId: string, sqlite?: KvSqlite): DesignTaskEntry[] {
  try {
    const parsed = tasksSchema.safeParse(getJson<unknown>(pipelineKeys.tasks(projectId), sqlite) ?? { tasks: [] })
    return parsed.success ? parsed.data.tasks : []
  } catch {
    return []
  }
}

const saveDesignTasks = (projectId: string, tasks: DesignTaskEntry[], sqlite?: KvSqlite) => {
  // over the cap the finished ones go first, oldest first
  let next = tasks
  if (next.length > MAX_TASKS) {
    const drop = next.filter((t) => TERMINAL.has(t.status)).sort((a, b) => a.at - b.at).slice(0, next.length - MAX_TASKS)
    next = next.filter((t) => !drop.includes(t)).slice(-MAX_TASKS)
  }
  setJson(pipelineKeys.tasks(projectId), { tasks: next }, sqlite)
}

/** Remember a task plan_build made (or found already made under its key). */
export function registerDesignTask(projectId: string, entry: DesignTaskEntry, sqlite?: KvSqlite): void {
  const parsed = taskEntrySchema.parse(entry)
  const current = loadDesignTasks(projectId, sqlite)
  saveDesignTasks(projectId, [...current.filter((t) => t.key !== parsed.key), parsed], sqlite)
}

/** The task's new status, from the orchestrator's own bookkeeping (see task-lifecycle.ts). No-op for a task the registry does not know. */
export function setDesignTaskStatus(projectId: string, taskId: string, status: string, sqlite?: KvSqlite): boolean {
  const current = loadDesignTasks(projectId, sqlite)
  const hit = current.find((t) => t.taskId === taskId)
  if (!hit || hit.status === status) return false
  saveDesignTasks(projectId, current.map((t) => (t === hit ? { ...t, status } : t)), sqlite)
  return true
}

/** The newest registered task of each screen. */
export function latestTaskByScreen(tasks: readonly DesignTaskEntry[]): Map<string, DesignTaskEntry> {
  const out = new Map<string, DesignTaskEntry>()
  for (const t of [...tasks].sort((a, b) => a.at - b.at)) if (t.screen) out.set(t.screen, t)
  return out
}

/** The screens a task chat was made for (the closing gate holds the task to them even when it never claimed). */
export const screensOfTaskChat = (tasks: readonly DesignTaskEntry[], chatId: string): string[] => tasks.filter((t) => t.taskChatId === chatId && t.screen).map((t) => t.screen!)

export const RUNNING_TASK_STATUSES: ReadonlySet<string> = new Set(["running", "needs_input", "stalled"])
