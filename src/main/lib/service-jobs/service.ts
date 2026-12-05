/**
 * Service jobs (see shared/service-jobs.ts): one entry point that hands machine-written work to a background helper
 * of a chat. The helper is a durable subagent run (target "subagent") recorded under the chat's main sub-chat without
 * claiming it, so no user message is posted, no turn of the main agent starts and the owner keeps chatting. The chat
 * timeline gets one note; the main agent is told the outcome on its next turn.
 *
 * Nothing here knows what a job is for: `kind` is a free string and the prompt is opaque. Everything outside the
 * mechanism (database, registry, model choice, transcript writes) arrives through `ServiceJobDeps`, so the rules are
 * unit-tested without a database or an engine.
 */
import {
  serviceJobContext,
  serviceJobNoteText,
  serviceJobStatusOfRun,
  SERVICE_JOB_NOTE,
  type ServiceJobNote,
  type ServiceJobRefusal,
  type ServiceJobStatus,
  type StartServiceJobInput,
  type StartServiceJobResult,
} from "../../../shared/service-jobs"

/** What the mechanism needs to know about the chat the job belongs to. */
export interface ServiceJobChat {
  chatId: string
  /** The chat belongs to a project (the Hub and document chats do not). */
  hasProject: boolean
  /** The caller may see the chat (private projects hide theirs from other callers). */
  visible: boolean
  /** The main sub-chat the note is written to. */
  subChatId: string | null
  planMode: boolean
  /** The folder the helper works in (the chat's worktree, else the project). */
  folder: string | null
  /** The engine the main agent runs on, the default parent of the helper's selection. */
  engine: { provider: string; model?: string | null } | null
}

export interface ServiceJobSelection {
  provider: string
  model?: string
  effort?: string
  fallbackNote?: string
}

export interface ServiceJobRunState {
  status: string
  errorText: string | null
}

/** Stored per job: what the next-turn context and the reconciliation need after a restart. */
export interface ServiceJobRecord {
  chatId: string
  subChatId: string
  noteId: string
  kind: string
  title: string
  status: ServiceJobStatus
  reason?: string
  summary?: string
}

export interface ServiceJobDeps {
  /** `caller` is whatever the entry point passes through (the viewer): visibility is judged for it. */
  chat(chatId: string, caller: unknown): ServiceJobChat | null
  /** The project's main chat (created when missing); null when the project is unknown. */
  chatOfProject(projectId: string): string | null
  selection(parent: ServiceJobChat["engine"]): Promise<ServiceJobSelection>
  /** Accepts the durable run; throws `Error` with `name === "SubagentLimitError"` when no place is free. */
  startRun(args: {
    runId: string
    chatId: string
    subChatId: string
    cwd: string
    selection: ServiceJobSelection
    kind: string
    title: string
    prompt: string
  }): Promise<{ runId: string }>
  run(runId: string): ServiceJobRunState | null
  whenFinished(runId: string): Promise<ServiceJobRunState>
  /** The helper's last text (its report); null when it is gone (restart). */
  resultText(runId: string): string | null
  appendNote(subChatId: string, message: unknown): boolean
  /** Replaces the note's data and its stored text in place (the transcript row keeps its id and position). */
  patchNote(subChatId: string, noteId: string, note: ServiceJobNote, text: string): boolean
  store: { get<T>(key: string): T | null; set(key: string, value: unknown | null): void }
  newId(): string
  /** Tells the clients of the chat that its transcript or its helper list changed (the existing run-change channel). */
  changed?(chatId: string, subChatId: string, active: boolean): void
  now?(): number
  log?: (message: string, error?: unknown) => void
}

/** A context handed to a turn that has not ended yet is not handed to a second one; a turn that never reports back frees it after this. */
const RESERVE_MS = 60 * 60_000
const OPEN_CAP = 30
const REASON_MAX = 200
const SUMMARY_MAX = 900

const chatKey = (chatId: string) => `service-jobs:chat:${chatId}`
const runKey = (runId: string) => `service-jobs:run:${runId}`
const flat = (text: string, max: number) => {
  const one = text.replace(/\s+/g, " ").trim()
  return one.length > max ? `${one.slice(0, max - 1).trimEnd()}…` : one
}

const refuse = (reason: ServiceJobRefusal, message: string): StartServiceJobResult => ({ ok: false, reason, message })

/** `messages` are the owner-facing texts (`tm(...)` on the server), passed in so this module stays pure. */
export type ServiceJobMessages = Record<ServiceJobRefusal, string> & { busy: string; noEngine: (detail: string) => string }

function noteMessage(record: ServiceJobRecord, runId: string) {
  const note: ServiceJobNote = { runId, kind: record.kind, title: record.title, status: record.status, ...(record.reason ? { reason: record.reason } : {}), ...(record.summary ? { summary: record.summary } : {}) }
  return {
    id: record.noteId,
    // The note is Gora's, not the main agent's: an assistant-role line only so it never becomes a turn of the owner;
    // the marker makes every client draw it as «Фоновая задача» and nothing else.
    role: "assistant",
    parts: [{ type: "text", text: serviceJobNoteText(note) }],
    metadata: { gora: SERVICE_JOB_NOTE, serviceJob: note, origin: { kind: "agent", from: "Gora", status: "info" } },
  }
}

/** The transcript with the note's data and text replaced in place (same id, same position); null when the note is not there. */
export function replaceNoteInMessages(messages: readonly unknown[], noteId: string, note: ServiceJobNote, text: string): unknown[] | null {
  const at = messages.findIndex((message) => (message as { id?: unknown } | null)?.id === noteId)
  if (at < 0) return null
  const message = messages[at] as { metadata?: Record<string, unknown> }
  const next = [...messages]
  next[at] = { ...message, parts: [{ type: "text", text }], metadata: { ...message.metadata, serviceJob: note } }
  return next
}

export function createServiceJobs(deps: ServiceJobDeps, getMessages: () => ServiceJobMessages) {
  /** Starts in flight in this process: two calls of the same chat and kind that overlap share one start. */
  const starting = new Map<string, Promise<StartServiceJobResult>>()
  /** Runs of jobs in flight with their chat and main sub-chat: the clients mirror those transcripts live. */
  const live = new Map<string, { chatId: string; subChatId: string }>()
  /** Jobs whose lines went into a turn that is still running: run id to the time the claim lapses. */
  const reserved = new Map<string, number>()
  const now = () => (deps.now ?? Date.now)()

  const openRuns = (chatId: string): string[] => deps.store.get<string[]>(chatKey(chatId)) ?? []
  const setOpen = (chatId: string, runIds: string[]) => deps.store.set(chatKey(chatId), runIds.length ? runIds.slice(-OPEN_CAP) : null)

  /** Brings the stored record (and the chat note) of a job in line with its run; true when it changed. */
  function settle(runId: string, state: ServiceJobRunState | null): ServiceJobRecord | null {
    const record = deps.store.get<ServiceJobRecord>(runKey(runId))
    if (!record) { live.delete(runId); return null }
    if (record.status !== "running") { live.delete(runId); return record }
    if (!state) return record
    const status = serviceJobStatusOfRun(state.status)
    if (status === "running") return record
    const next: ServiceJobRecord = { ...record, status }
    if (status === "done") {
      const result = deps.resultText(runId)
      next.summary = result ? flat(result, SUMMARY_MAX) : undefined
    } else {
      next.reason = flat(state.errorText || (status === "stopped" ? "Stopped" : "The helper failed"), REASON_MAX) // i18n-ignore: stored fallback, replaced by the run's own reason when it has one
      const result = deps.resultText(runId)
      if (result) next.summary = flat(result, SUMMARY_MAX)
    }
    if (!next.summary) delete next.summary
    deps.store.set(runKey(runId), next)
    const note: ServiceJobNote = { runId, kind: next.kind, title: next.title, status: next.status, ...(next.reason ? { reason: next.reason } : {}), ...(next.summary ? { summary: next.summary } : {}) }
    deps.patchNote(next.subChatId, next.noteId, note, serviceJobNoteText(note))
    // Only now is the job no longer live: a client that pulls once more when it ends reads the rewritten note.
    live.delete(runId)
    deps.changed?.(next.chatId, next.subChatId, false)
    return next
  }

  function findRunning(chatId: string, kind: string): { runId: string } | null {
    for (const runId of openRuns(chatId)) {
      const record = deps.store.get<ServiceJobRecord>(runKey(runId))
      if (!record || record.kind !== kind || record.status !== "running") continue
      const state = deps.run(runId)
      // The run is gone or ended without our watcher (a restart): settle it and look further.
      if (!state || serviceJobStatusOfRun(state.status) !== "running") {
        settle(runId, state ?? { status: "interrupted", errorText: "The server restarted while the helper worked" }) // i18n-ignore: stored fallback
        continue
      }
      return { runId }
    }
    return null
  }

  async function begin(input: StartServiceJobInput, caller: unknown): Promise<StartServiceJobResult> {
    const messages = getMessages()
    const chatId = input.chatId ?? (input.projectId ? deps.chatOfProject(input.projectId) : null)
    const chat = chatId ? deps.chat(chatId, caller) : null
    if (!chatId || !chat) return refuse("chat-not-found", messages["chat-not-found"])
    if (!chat.visible) return refuse("private", messages.private)
    if (!chat.hasProject) return refuse("no-project", messages["no-project"])
    if (!chat.subChatId) return refuse("chat-not-found", messages["chat-not-found"])
    if (chat.planMode) return refuse("plan-mode", messages["plan-mode"])
    if (!chat.folder) return refuse("no-folder", messages["no-folder"])

    const running = findRunning(chatId, input.kind)
    if (running) return { ok: true, runId: running.runId, chatId, kind: input.kind, already: true }

    let selection: ServiceJobSelection
    try {
      selection = await deps.selection(chat.engine)
    } catch (error) {
      return refuse("no-engine", messages.noEngine(error instanceof Error ? error.message : String(error)))
    }
    // The selection awaited: another start of this chat and kind may have got in meanwhile through another path.
    const raced = findRunning(chatId, input.kind)
    if (raced) return { ok: true, runId: raced.runId, chatId, kind: input.kind, already: true }

    const runId = deps.newId()
    const record: ServiceJobRecord = { chatId, subChatId: chat.subChatId, noteId: `service-job:${runId}`, kind: input.kind, title: input.title, status: "running" }
    live.set(runId, { chatId, subChatId: chat.subChatId })
    try {
      await deps.startRun({ runId, chatId, subChatId: chat.subChatId, cwd: chat.folder, selection, kind: input.kind, title: input.title, prompt: input.prompt })
    } catch (error) {
      live.delete(runId)
      if (error instanceof Error && error.name === "SubagentLimitError") return refuse("busy", messages.busy)
      return refuse("no-engine", messages.noEngine(error instanceof Error ? error.message : String(error)))
    }
    deps.store.set(runKey(runId), record)
    setOpen(chatId, [...openRuns(chatId), runId])
    if (!deps.appendNote(record.subChatId, noteMessage(record, runId))) deps.log?.(`service job ${runId}: the chat note was not written`)
    deps.changed?.(chatId, chat.subChatId, true)
    // The note says what happened whenever the run ends; a restart in between is settled on the next read.
    void deps.whenFinished(runId).then(
      (state) => settle(runId, state),
      (error) => { deps.log?.(`service job ${runId}: watcher failed`, error); settle(runId, { status: "failed", errorText: error instanceof Error ? error.message : String(error) }) },
    )
    return { ok: true, runId, chatId, kind: input.kind, already: false }
  }

  /** Settles jobs of the chat whose run ended while nobody watched (a server restart). */
  function reconcile(chatId: string): void {
    for (const runId of openRuns(chatId)) {
      const record = deps.store.get<ServiceJobRecord>(runKey(runId))
      if (record?.status !== "running") continue
      const state = deps.run(runId)
      if (!state || serviceJobStatusOfRun(state.status) !== "running") {
        settle(runId, state ?? { status: "interrupted", errorText: "The server restarted while the helper worked" }) // i18n-ignore: stored fallback
      }
    }
  }

  return {
    /** Starts the job, or returns the one of this chat and kind that already runs. Never posts a user message. */
    start(input: StartServiceJobInput, caller?: unknown): Promise<StartServiceJobResult> {
      const chatId = input.chatId ?? (input.projectId ? deps.chatOfProject(input.projectId) : null)
      const key = `${chatId ?? input.projectId}\n${input.kind}`
      const pending = starting.get(key)
      if (pending) return pending
      const started = begin(input, caller).finally(() => { if (starting.get(key) === started) starting.delete(key) })
      starting.set(key, started)
      return started
    },

    reconcile,

    /** Sub-chats whose transcript a job is writing to right now (`headlessRuns` lists them for the open clients). */
    activeSubChats(): { chatId: string; subChatId: string }[] {
      const seen = new Set<string>()
      return [...live.values()].filter((entry) => !seen.has(entry.subChatId) && !!seen.add(entry.subChatId))
    },

    /**
     * What the main agent is told on its next turn: the jobs that ended since it last ran, minus those a running turn
     * already carries. The lines are claimed for the caller's turn: `commit` once that turn completed (they are told
     * for good), `release` when it failed or was cancelled (the next turn gets them). Never handed out twice.
     */
    pendingContext(chatId: string): { text: string; commit(): void; release(): void } | null {
      reconcile(chatId)
      const at = now()
      for (const [runId, until] of reserved) if (until <= at) reserved.delete(runId)
      const ended: { runId: string; record: ServiceJobRecord }[] = []
      for (const runId of openRuns(chatId)) {
        if (reserved.has(runId)) continue
        const record = deps.store.get<ServiceJobRecord>(runKey(runId))
        if (record && record.status !== "running") ended.push({ runId, record })
      }
      const text = serviceJobContext(ended.map(({ runId, record }) => ({ runId, kind: record.kind, title: record.title, status: record.status, reason: record.reason, summary: record.summary })))
      if (!text) return null
      const ids = ended.map((entry) => entry.runId)
      for (const id of ids) reserved.set(id, at + RESERVE_MS)
      return {
        text,
        commit: () => {
          const told = new Set(ids)
          setOpen(chatId, openRuns(chatId).filter((id) => !told.has(id)))
          for (const id of told) { deps.store.set(runKey(id), null); reserved.delete(id) }
        },
        release: () => { for (const id of ids) reserved.delete(id) },
      }
    },
  }
}

export type ServiceJobs = ReturnType<typeof createServiceJobs>
