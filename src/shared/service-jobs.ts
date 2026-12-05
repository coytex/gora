import { z } from "zod"

/**
 * Service jobs: machine-written work (grouping the backend structure, reading the steps of one action, …) that Gora
 * hands to a background helper instead of posting a prompt as the owner's message into the main chat. The helper is a
 * durable subagent run of the chat; the chat's timeline gets one note about it (a message whose metadata carries
 * `gora: "service-job"`), and the main agent is told about the outcome on its next turn. One module for the server
 * and the clients, so they never disagree about the shape of the note.
 */

/** `message.metadata.gora` of the note in the chat timeline. */
export const SERVICE_JOB_NOTE = "service-job"

/** Gora's note about a background job: a transcript row for people, not something an engine said or was told. */
export function isServiceJobNote(message: unknown): boolean {
  return (message as { metadata?: { gora?: unknown } } | null | undefined)?.metadata?.gora === SERVICE_JOB_NOTE
}

/**
 * An answer an engine gave: an assistant message that is not a service-job note. Every "newest assistant message"
 * lookup (the resumable session, the fork cut, the pending plan, the result line) and every history built for a
 * model uses this, so a note in between never hides the real last answer or is replayed as the assistant's words.
 */
export function isEngineAnswer(message: unknown): boolean {
  return (message as { role?: unknown } | null | undefined)?.role === "assistant" && !isServiceJobNote(message)
}

export const SERVICE_JOB_STATUSES = ["running", "done", "failed", "stopped"] as const
export type ServiceJobStatus = (typeof SERVICE_JOB_STATUSES)[number]

/** Why a job did not start; the UI shows `message`, never falls back to a user message. */
export const SERVICE_JOB_REFUSALS = ["chat-not-found", "no-project", "private", "plan-mode", "no-folder", "no-engine", "busy"] as const
export type ServiceJobRefusal = (typeof SERVICE_JOB_REFUSALS)[number]

/** A free string id of the work (`structure.groups`): the dedup key together with the chat. */
const kindSchema = z.string().min(1).max(80).regex(/^[a-z0-9][a-z0-9._-]*$/i)

export const startServiceJobInputSchema = z
  .object({
    chatId: z.string().min(1).max(200).optional(),
    projectId: z.string().min(1).max(200).optional(),
    kind: kindSchema,
    /** Short human title, shown in the chat note and in «Фоновые задачи». */
    title: z.string().trim().min(1).max(120),
    prompt: z.string().min(1).max(30_000),
  })
  .strict()
  .refine((value) => !!value.chatId || !!value.projectId, { message: "chatId or projectId is required" })
export type StartServiceJobInput = z.infer<typeof startServiceJobInputSchema>

export type StartServiceJobResult =
  | { ok: true; runId: string; chatId: string; kind: string; /** A job of this kind was already running: it is returned instead of a second one. */ already: boolean }
  | { ok: false; reason: ServiceJobRefusal; message: string }

/** What the chat note carries in `message.metadata.serviceJob`. */
export interface ServiceJobNote {
  runId: string
  kind: string
  title: string
  status: ServiceJobStatus
  /** One line: why it failed or stopped. */
  reason?: string
  /** One paragraph: what the helper reported (finished jobs). */
  summary?: string
}

export function isServiceJobStatus(value: unknown): value is ServiceJobStatus {
  return typeof value === "string" && (SERVICE_JOB_STATUSES as readonly string[]).includes(value)
}

/** The note on a message's metadata; null for any other message. */
export function readServiceJobNote(metadata: unknown): ServiceJobNote | null {
  const meta = metadata as { gora?: unknown; serviceJob?: Record<string, unknown> } | null | undefined
  if (!meta || meta.gora !== SERVICE_JOB_NOTE || !meta.serviceJob || typeof meta.serviceJob !== "object") return null
  const { runId, kind, title, status, reason, summary } = meta.serviceJob
  if (typeof runId !== "string" || typeof kind !== "string" || typeof title !== "string" || !isServiceJobStatus(status)) return null
  return {
    runId, kind, title, status,
    ...(typeof reason === "string" && reason ? { reason } : {}),
    ...(typeof summary === "string" && summary ? { summary } : {}),
  }
}

/** The run statuses of `BackgroundRun` as the note's four. */
export function serviceJobStatusOfRun(status: string): ServiceJobStatus {
  if (status === "succeeded" || status === "completed") return "done"
  if (status === "stopped" || status === "cancelled") return "stopped"
  if (status === "failed" || status === "interrupted" || status === "uncertain") return "failed"
  return "running"
}

const oneLine = (text: string, max: number): string => {
  const flat = text.replace(/\s+/g, " ").trim()
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat
}

/**
 * The text stored with the note (what a client that does not know the note, or a reader of the transcript, sees).
 * English: the clients draw the row from the metadata in the owner's language.
 */
export function serviceJobNoteText(note: ServiceJobNote): string {
  // i18n-ignore: transcript text; the row is drawn from the metadata
  const state = note.status === "running" ? "running" : note.status === "done" ? "finished" : note.status === "stopped" ? "stopped" : "failed"
  return `[Gora] Background job: ${oneLine(note.title, 120)} (${state})${note.reason ? `: ${oneLine(note.reason, 160)}` : ""}`
}

/** The prompt the model of the main agent gets: the owner's words, then what the background jobs did meanwhile. Not what is stored. */
export function appendServiceJobContext(prompt: string, context: string | null): string {
  return context ? `${prompt}${prompt ? "\n\n" : ""}${context}` : prompt
}

/**
 * The lines the main agent is told on its next turn about jobs that ended while it was not involved (English, model-only).
 * Null when there is nothing to tell.
 */
export function serviceJobContext(notes: readonly ServiceJobNote[]): string | null {
  const ended = notes.filter((note) => note.status !== "running")
  if (ended.length === 0) return null
  // i18n-ignore: text sent to the AI model
  const lines = ended.map((note) => {
    const outcome = note.status === "done" ? "finished" : note.status === "stopped" ? "was stopped" : "failed"
    const detail = note.status === "done" ? note.summary : note.reason ?? note.summary
    return `- ${note.kind} "${oneLine(note.title, 120)}" ${outcome}${detail ? `. Result: ${oneLine(detail, 700)}` : ""}`
  })
  // i18n-ignore: text sent to the AI model
  return `[Gora background jobs] Since your last turn Gora ran service jobs for this project in background helpers. You did not do this work and the owner did not ask you for it in this chat; the changes below are already in the project:\n${lines.join("\n")}`
}
