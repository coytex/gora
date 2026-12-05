/**
 * Renderer side of durable runs (server-runtime slice S13, plan §5.4; design
 * "Durable execution and reconnection"; spec "Viewer reconnects").
 *
 * A turn is `runs.start` (accepted and persisted by the runtime before any
 * provider call) followed by `runs.attach` (this window is one *viewer* of the
 * run). The three chat transports share the pieces here:
 *
 *  - `startRun`: sends a stable `clientMessageId` per user message. The id of
 *    an attempt whose outcome this window has not seen is kept in
 *    `agentChatStore` so a retry after a lost ack reuses it (the runtime
 *    returns the same run, nothing executes twice). An explicit resend of a
 *    message whose run already ended gets a fresh id and a new run.
 *  - `attachRun`: snapshot + events after a cursor. Every applied `seq` is
 *    recorded per sub-chat; anything at or below it is ignored, which makes a
 *    replayed stream (tRPC's WebSocket client re-sends a subscription after a
 *    reconnect; our own re-attach after SERVER_OFFLINE) idempotent. A run the
 *    runtime recovered as `interrupted` / `uncertain` is shown as an inline
 *    notice instead of a generic error toast.
 *  - `reconnectToRun`: the `ChatTransport.reconnectToStream` logic. Finds the
 *    sub-chat's active run, hydrates the Chat from the authoritative
 *    transcript and attaches; with no active run the transcript already holds
 *    the final message of a finished run, and an interrupted/uncertain last run
 *    replays its persisted partial output under the notice.
 *
 * Why `reconnectToStream` replays from the first event instead of the cursor:
 * the AI SDK builds a response from one continuous stream (a `text-delta` for a
 * part that was not opened in the same stream is an error), and the Chat it
 * resumes into holds the transcript, never a half-built assistant message. The
 * cursor is for re-attaching *inside* one open stream, where that state is
 * intact; `attachRun` does exactly that.
 *
 * One run, one assistant message: the viewer stamps the run's `start` chunk
 * with `runMessageId(runId)`. The AI SDK appends a new message whenever the
 * streamed message's id differs from the Chat's last one, so two viewers of the
 * same run (or a replay into a Chat that already shows the run) would each push
 * their own copy on every chunk, the "same tool rows again and again" bug. With
 * one id per run every viewer writes into the same message, and a replay from
 * seq 0 first drops this run's half-built copy so it is rebuilt, not doubled.
 *
 * Chunks reach the Chat through `run-chunk-buffer`: the SDK deep-clones the
 * streaming message per chunk, so appended text waits up to 50 ms for more of
 * the same. Everything that waited is released, in order, before any other
 * chunk and before the attachment closes or fails. A viewer that detaches must
 * not write into the Chat any more (a new turn may already own it), so what
 * waits is dropped there; Stop calls `flush()` first.
 */
import type { RunRecord, RunStatus, RunViewerEvent, StartRunResult } from "../../../../main/lib/runs/registry"
import { appStore } from "../../../lib/jotai-store"
import { runNoticesAtom, type RunNotice } from "../atoms/run-notices"
import { routeNotesAtom } from "../atoms/route-notes"
import { parseRouteNote } from "../../../../shared/route-note"
import { agentChatStore } from "../stores/agent-chat-store"
import { setStreamingContext } from "../../../lib/perf/perf-log"
import { createRunChunkBuffer, RUN_CHUNK_COALESCE_MS } from "./run-chunk-buffer"

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type UIMessageChunk = any

export type { RunRecord, RunStatus, RunViewerEvent, StartRunResult }

/** The procedures the viewer uses; the real `trpcClient` satisfies it, tests pass a fake. */
export interface RunsClient {
  runs: {
    start: { mutate(input: any): Promise<StartRunResult> }
    attach: {
      subscribe(
        input: { runId: string; afterSeq: number },
        handlers: {
          onData: (event: RunViewerEvent) => void
          onError: (error: unknown) => void
          onComplete: () => void
        },
      ): { unsubscribe(): void }
    }
    cancel: { mutate(input: { runId: string }): Promise<unknown> }
    listActive: { query(input: { subChatId: string }): Promise<RunRecord[]> }
    latestForSubChat: { query(input: { subChatId: string }): Promise<RunRecord | null> }
  }
  chats: {
    getSubChat: { query(input: { id: string }): Promise<{ messages: unknown } | null> }
    /** Optional: lets `hydrateFromTranscript` look at the last message only instead of downloading the whole transcript. */
    getSubChatMessagesPage?: {
      query(input: { id: string; limit: number; compact?: boolean }): Promise<{ messages: unknown[]; total: number } | null>
    }
  }
}

/** What `reconnectToRun` needs from the Chat it resumes (the AI SDK `Chat`). */
export interface ResumableChat {
  status: string
  messages: any[]
  readonly lastMessage: any
}

const TERMINAL_RUN_STATUSES: ReadonlySet<string> = new Set<RunStatus>([
  "completed",
  "failed",
  "cancelled",
  "interrupted",
  "uncertain",
])

/** The id of the assistant message a run streams into, the same for every viewer and replay of it. */
export function runMessageId(runId: string): string {
  return `run-${runId}`
}

/**
 * Give the run's `start` chunk the run's message id, unless the Chat's last
 * message is another assistant message: the AI SDK then continues that message
 * (a resume without the turn's user message), and renaming it would copy it.
 */
export function stampRunMessageId(chunk: UIMessageChunk, runId: string, chat: ResumableChat | undefined): UIMessageChunk {
  if (chunk?.type !== "start" || chunk.messageId != null) return chunk
  const id = runMessageId(runId)
  const last = chat?.lastMessage
  if (last?.role === "assistant" && last.id !== id) return chunk
  return { ...chunk, messageId: id }
}

/** The Chat a sub-chat's viewer streams into: the one handed in, else the one in agentChatStore. */
export function viewedChat(subChatId: string, chat?: ResumableChat): ResumableChat | undefined {
  return chat ?? (agentChatStore.get(subChatId) as ResumableChat | undefined)
}

export function isTerminalRunStatus(status: string): boolean {
  return TERMINAL_RUN_STATUSES.has(status)
}

/** Ended without an outcome the engine reported itself (runtime restart; recovery.ts). */
export function isAbnormalRunStatus(status: string): status is "interrupted" | "uncertain" {
  return status === "interrupted" || status === "uncertain"
}

// ── notices ────────────────────────────────────────────────────────────────

export function runNoticeFor(run: RunRecord): RunNotice | null {
  if (run.status === "failed" && run.errorText) {
    return { runId: run.id, status: "failed", reason: run.errorText, at: run.finishedAt ?? run.updatedAt }
  }
  if (!isAbnormalRunStatus(run.status)) return null
  return {
    runId: run.id,
    status: run.status,
    reason: run.status === "uncertain" ? run.uncertainty ?? run.errorText : run.errorText,
    at: run.finishedAt ?? run.updatedAt,
  }
}

/** Show (or refresh) the inline notice for an interrupted/uncertain run. */
export function publishRunNotice(subChatId: string, run: RunRecord): void {
  const notice = runNoticeFor(run)
  if (!notice) return
  const current = appStore.get(runNoticesAtom)
  const existing = current.get(subChatId)
  if (existing && existing.runId === notice.runId && existing.status === notice.status) return
  const next = new Map(current)
  next.set(subChatId, notice)
  appStore.set(runNoticesAtom, next)
}

/** A live error chunk of this window's own run: the card appears before the run row is read back. */
export function publishFailedNotice(subChatId: string, errorText: string): void {
  const current = appStore.get(runNoticesAtom)
  const next = new Map(current)
  next.set(subChatId, { runId: `live-${Date.now()}`, status: "failed", reason: errorText, at: Date.now() })
  appStore.set(runNoticesAtom, next)
}

/** A route note the server returned for a turn of this window (the stored copy on the message is read after a reload). */
export function publishRouteNote(messageId: string, note: unknown): void {
  const parsed = parseRouteNote(note)
  if (!parsed) return
  appStore.set(routeNotesAtom, new Map(appStore.get(routeNotesAtom)).set(messageId, parsed))
}

export function clearRunNotice(subChatId: string): void {
  const current = appStore.get(runNoticesAtom)
  if (!current.has(subChatId)) return
  const next = new Map(current)
  next.delete(subChatId)
  appStore.set(runNoticesAtom, next)
}

export function getRunNotice(subChatId: string): RunNotice | undefined {
  return appStore.get(runNoticesAtom).get(subChatId)
}

// ── start ──────────────────────────────────────────────────────────────────

function errorCode(error: unknown): string | null {
  const candidate = error as { data?: { code?: unknown }; shape?: { data?: { code?: unknown } } } | null
  const code = candidate?.data?.code ?? candidate?.shape?.data?.code
  return typeof code === "string" ? code : null
}

function freshClientMessageId(messageId: string): string {
  const salt = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
  return `${messageId}:${salt}`
}

export interface StartRunOptions {
  client: RunsClient
  subChatId: string
  /** The user message this turn answers (UIMessage.id); the first attempt uses it as clientMessageId. */
  messageId: string | undefined
  /** `runs.provider` discriminator (`claude-code`, `codex`, an ACP engine id). */
  provider: string
  /** Engine input (`runs.start` → `input`). */
  input: Record<string, unknown>
  /** `"user"`: the provider and model are this window's own pick, so the server (hub chats) honours them over a stale stored choice. */
  providerSource?: "user"
  log?: (line: string) => void
}

export interface StartedRun {
  started: StartRunResult
  clientMessageId: string
}

/**
 * Accept a turn. Retry rules (see module doc): a pending id is reused; a
 * CONFLICT (same id, changed payload — the user changed mode/model and resent)
 * and a dedupe hit on an already finished run this window never watched both
 * get a fresh id, because the user explicitly asked for a new turn.
 */
export async function startRun(options: StartRunOptions): Promise<StartedRun> {
  const { client, subChatId, messageId, provider, input, providerSource } = options
  const log = options.log ?? (() => {})
  const pending = messageId ? agentChatStore.getPendingClientMessageId(subChatId, messageId) : undefined
  let clientMessageId = pending ?? messageId ?? crypto.randomUUID()

  const attempt = (id: string) => client.runs.start.mutate({ provider, clientMessageId: id, input, ...(providerSource ? { providerSource } : {}) })

  let started: StartRunResult
  try {
    started = await attempt(clientMessageId)
  } catch (error) {
    if (messageId && errorCode(error) === "CONFLICT") {
      clientMessageId = freshClientMessageId(messageId)
      log(`start: payload changed for ${messageId.slice(-8)}; new run as ${clientMessageId.slice(-8)}`)
      started = await attempt(clientMessageId)
    } else {
      throw error
    }
  }

  if (started.deduplicated && isTerminalRunStatus(started.status) && pending === undefined && messageId) {
    // Already answered by a run this window never watched (e.g. before a
    // reload); an explicit resend wants a new turn, not a replay of the old one.
    clientMessageId = freshClientMessageId(messageId)
    log(`start: ${messageId.slice(-8)} already ${started.status}; new run as ${clientMessageId.slice(-8)}`)
    started = await attempt(clientMessageId)
  } else if (started.deduplicated) {
    log(`start: reattached to run ${started.runId.slice(-8)} (${started.status})`)
  }

  if (messageId) agentChatStore.setPendingClientMessageId(subChatId, messageId, clientMessageId)
  clearRunNotice(subChatId)
  // The server moved this turn off what was asked (limit fallback, the chat's own choice, Settings): the chat says so at once.
  publishRouteNote(messageId ?? clientMessageId, (started as { resolved?: { routeNote?: unknown } }).resolved?.routeNote)
  return { started, clientMessageId }
}

// ── attach ─────────────────────────────────────────────────────────────────

/** Connectivity failures the viewer rides out by re-attaching from its cursor. */
export function isRecoverableAttachError(error: unknown): boolean {
  const candidate = error as { data?: { cause?: unknown }; message?: unknown } | null
  if (candidate?.data?.cause === "SERVER_OFFLINE") return true
  const message = typeof candidate?.message === "string" ? candidate.message : ""
  return /unreachable|WebSocket closed|connection closed|socket hang up|ECONNRESET|ECONNREFUSED|network error/i.test(
    message,
  )
}

export const REATTACH_DELAYS_MS: readonly number[] = [1_000, 2_000, 4_000, 8_000, 15_000, 30_000]

/** Handed to `transform`: ends the stream on a chunk the transport cannot continue after. */
export interface RunViewerControls {
  fail(error: Error): void
  close(): void
}

export interface AttachRunOptions {
  client: RunsClient
  subChatId: string
  runId: string
  /** Newest `seq` already applied to the stream's consumer (0 = from the beginning). */
  afterSeq: number
  controller: ReadableStreamDefaultController<UIMessageChunk>
  /**
   * Transport-specific handling: side effects (atoms, toasts), normalisation.
   * Returns the chunk to enqueue, or null to drop it.
   */
  transform: (chunk: UIMessageChunk, viewer: RunViewerControls) => UIMessageChunk | null
  onSnapshot?: (run: RunRecord) => void
  /** Called before the stream is failed with a non-recoverable subscription error. */
  onFailure?: (error: unknown) => void
  /** Called once when the attachment ends: closed, failed or detached. */
  onSettled?: () => void
  /** User message whose pending attempt this run answers; cleared on the terminal event. */
  messageId?: string
  log?: (line: string) => void
  retryDelaysMs?: readonly number[]
  isRecoverable?: (error: unknown) => boolean
  /** How long text / reasoning / tool-input deltas and metadata wait to be merged (0: every chunk at once). */
  coalesceMs?: number
}

export interface RunAttachment {
  /** Stop viewing. Never cancels the run, and writes nothing more into the stream. */
  detach(): void
  /** Hand the stream what still waits to be merged (Stop: what arrived before it is shown). */
  flush(): void
  /** Re-attach now from the cursor (connection is back). No-op unless a retry is pending. */
  retryNow(): void
  readonly lastSeq: number
  readonly attempts: number
}

const liveAttachments = new Set<RunAttachment>()

/** Every attachment waiting out a connection failure re-attaches now. */
export function reattachLiveRuns(): void {
  for (const attachment of [...liveAttachments]) attachment.retryNow()
}

export function attachRun(options: AttachRunOptions): RunAttachment {
  const { client, subChatId, runId, controller, transform } = options
  const log = options.log ?? (() => {})
  const isRecoverable = options.isRecoverable ?? isRecoverableAttachError
  const delays = options.retryDelaysMs ?? REATTACH_DELAYS_MS

  let lastSeq = Math.max(0, Math.floor(options.afterSeq))
  let snapshot: RunRecord | null = null
  let subscription: { unsubscribe(): void } | null = null
  let retryTimer: ReturnType<typeof setTimeout> | null = null
  let attempts = 0
  let closed = false

  // Size of what this run has streamed into the Chat so far (delta text and string outputs), for the perf log
  let streamedBytes = 0
  const buffer = createRunChunkBuffer((chunk) => {
    if (typeof chunk?.delta === "string") streamedBytes += chunk.delta.length
    else if (typeof chunk?.output === "string") streamedBytes += chunk.output.length
    if (streamedBytes > 0) setStreamingContext({ subChatId, messageBytes: streamedBytes })
    try {
      controller.enqueue(chunk)
    } catch (error) {
      log(`enqueue failed seq<=${lastSeq} type=${chunk?.type}: ${String(error)}`)
    }
  }, options.coalesceMs ?? RUN_CHUNK_COALESCE_MS)

  const clearRetry = () => {
    if (retryTimer !== null) {
      clearTimeout(retryTimer)
      retryTimer = null
    }
  }
  const settle = (pending: "deliver" | "drop" = "deliver") => {
    closed = true
    // What still waits arrived before this point: it reaches the Chat first,
    // unless the viewer was told to stop writing.
    if (pending === "deliver") buffer.flush()
    else buffer.discard()
    clearRetry()
    if (streamedBytes > 0) setStreamingContext(null)
    liveAttachments.delete(attachment)
    const current = subscription
    subscription = null
    current?.unsubscribe()
    options.onSettled?.()
  }
  const close = () => {
    if (closed) return
    settle()
    try {
      controller.close()
    } catch {
      // already closed
    }
  }
  const fail = (error: Error) => {
    if (closed) return
    settle()
    try {
      controller.error(error)
    } catch {
      // already closed
    }
  }
  const viewer: RunViewerControls = { fail, close }

  const subscribe = () => {
    if (closed) return
    subscription = client.runs.attach.subscribe(
      { runId, afterSeq: lastSeq },
      {
        onData: (envelope) => {
          if (closed) return
          if (envelope.type === "snapshot") {
            snapshot = envelope.run
            attempts = 0
            if (isAbnormalRunStatus(envelope.run.status) || envelope.run.status === "failed") publishRunNotice(subChatId, envelope.run)
            else if (!isTerminalRunStatus(envelope.run.status)) clearRunNotice(subChatId)
            options.onSnapshot?.(envelope.run)
            return
          }
          if (envelope.type !== "event") return
          // Already applied: a re-sent subscription or our own re-attach replayed it.
          if (envelope.seq <= lastSeq) return
          lastSeq = envelope.seq
          agentChatStore.setRunCursor(subChatId, runId, lastSeq)

          const chunk = envelope.event as UIMessageChunk
          const isFinish = chunk.type === "finish"
          if (isFinish) {
            if (options.messageId) agentChatStore.clearPendingClientMessageId(subChatId, options.messageId)
            agentChatStore.clearRunCursor(subChatId)
          }
          if (chunk.type === "error" && snapshot && isAbnormalRunStatus(snapshot.status)) {
            // recovery.ts's synthetic error: the notice already says it.
            return
          }
          const output = transform(chunk, viewer)
          if (closed) return
          if (output !== null && output !== undefined) buffer.push(output)
          if (isFinish) close()
        },
        onError: (error) => {
          if (closed) return
          subscription = null
          if (!isRecoverable(error)) {
            options.onFailure?.(error)
            fail(error instanceof Error ? error : new Error(String(error)))
            return
          }
          const delay = delays[Math.min(attempts, delays.length - 1)] ?? 30_000
          attempts += 1
          log(`attach run=${runId.slice(-8)} lost (${(error as Error)?.message ?? error}); retry #${attempts} in ${delay}ms from seq ${lastSeq}`)
          clearRetry()
          retryTimer = setTimeout(() => {
            retryTimer = null
            subscribe()
          }, delay)
        },
        // The registry completes after the terminal event (immediately for a finished run).
        onComplete: close,
      },
    )
  }

  const attachment: RunAttachment = {
    detach: () => {
      if (closed) return
      settle("drop")
    },
    flush: () => {
      if (!closed) buffer.flush()
    },
    retryNow: () => {
      if (closed || retryTimer === null) return
      clearRetry()
      subscribe()
    },
    get lastSeq() {
      return lastSeq
    },
    get attempts() {
      return attempts
    },
  }
  liveAttachments.add(attachment)
  subscribe()
  return attachment
}

// ── reconnect ──────────────────────────────────────────────────────────────

export function parseTranscript(raw: unknown): any[] {
  if (Array.isArray(raw)) return raw
  if (typeof raw !== "string") return []
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

/**
 * Replace the Chat's messages with the persisted transcript when they differ.
 * The transcript is authoritative for everything a run persisted; a
 * half-built assistant message this window streamed is dropped (its run's
 * events rebuild it) and the final message of a finished run appears.
 */
/**
 * Told whenever the Chat's messages were replaced by the server's whole transcript, so a paged transcript entry
 * stops claiming that earlier messages are missing (wired by transcript-lifecycle).
 */
type FullTranscriptListener = (subChatId: string, messages: any[], revision: number | null) => void
let fullTranscriptListener: FullTranscriptListener | null = null
export function setFullTranscriptListener(listener: FullTranscriptListener | null): void {
  fullTranscriptListener = listener
}

export async function hydrateFromTranscript(
  client: RunsClient,
  subChatId: string,
  chat: ResumableChat | undefined,
  log: (line: string) => void = () => {},
): Promise<boolean> {
  if (!chat) return false
  // A long chat is not downloaded just to learn that this window already holds it: compare the last message first (a paged window that ends at the stored last message is current too).
  const page = chat.messages.length > 0 ? client.chats.getSubChatMessagesPage : undefined
  if (page) {
    try {
      // compact: only the id is compared, a very large last message must not travel whole
      const tail = await page.query({ id: subChatId, limit: 1, compact: true })
      const lastStored = (tail?.messages?.[tail.messages.length - 1] as { id?: unknown } | undefined)?.id
      if (tail && tail.total >= chat.messages.length && typeof lastStored === "string" && lastStored === chat.messages[chat.messages.length - 1]?.id) return false
    } catch {
      // The full read below decides.
    }
  }
  let subChat: { messages: unknown; messageRevision?: number | null } | null
  try {
    subChat = await client.chats.getSubChat.query({ id: subChatId })
  } catch (error) {
    log(`hydrate: transcript unavailable (${(error as Error)?.message ?? error})`)
    return false
  }
  const persisted = parseTranscript(subChat?.messages)
  if (persisted.length === 0) return false
  const current = chat.messages
  const same =
    current.length === persisted.length && current[current.length - 1]?.id === persisted[persisted.length - 1]?.id
  if (same) return false
  chat.messages = persisted
  fullTranscriptListener?.(subChatId, persisted, typeof subChat?.messageRevision === "number" ? subChat.messageRevision : null)
  log(`hydrate: ${current.length} → ${persisted.length} messages`)
  return true
}

/**
 * A replay from seq 0 rebuilds the run's message from scratch. A half-built
 * copy of it still in the Chat (a stream cut without `finish` and no transcript
 * to hydrate from) would otherwise be continued, and every text and step part
 * replayed into it a second time.
 */
function dropRunMessage(chat: ResumableChat | undefined, runId: string, log: (line: string) => void): void {
  if (!chat) return
  const last = chat.lastMessage
  if (last?.role !== "assistant" || last.id !== runMessageId(runId)) return
  chat.messages = chat.messages.slice(0, -1)
  log(`reconnect: dropped the partial message of run ${runId.slice(-8)} before replaying it`)
}

export interface ReconnectToRunOptions {
  client: RunsClient
  subChatId: string
  /** The Chat being resumed (defaults to the one in agentChatStore). */
  chat?: ResumableChat
  /** True for the `runs.provider` values this transport can render. */
  acceptsProvider: (provider: string) => boolean
  /** Open a viewer stream of `run` from `afterSeq`. */
  buildStream: (run: RunRecord, afterSeq: number) => ReadableStream<UIMessageChunk>
  log?: (line: string) => void
}

const reconnectsInFlight = new Map<string, Promise<ReadableStream<UIMessageChunk> | null>>()

/**
 * `ChatTransport.reconnectToStream`: resume viewing the sub-chat's run, if any.
 * Returns null when there is nothing to stream (the AI SDK then leaves the
 * Chat as it is). Concurrent calls for one sub-chat collapse into the first.
 */
export function reconnectToRun(options: ReconnectToRunOptions): Promise<ReadableStream<UIMessageChunk> | null> {
  const inFlight = reconnectsInFlight.get(options.subChatId)
  if (inFlight) return Promise.resolve(null)
  const promise = doReconnect(options).finally(() => {
    reconnectsInFlight.delete(options.subChatId)
  })
  reconnectsInFlight.set(options.subChatId, promise)
  return promise
}

async function doReconnect(options: ReconnectToRunOptions): Promise<ReadableStream<UIMessageChunk> | null> {
  const { client, subChatId, acceptsProvider, buildStream } = options
  const log = options.log ?? (() => {})
  const chat = viewedChat(subChatId, options.chat)
  if (chat && (chat.status === "streaming" || chat.status === "submitted")) {
    // Already viewing (background streaming survives tab switches).
    return null
  }

  let active: RunRecord | undefined
  try {
    const running = await client.runs.listActive.query({ subChatId })
    active = running.find((run) => run.target !== "subagent")
  } catch (error) {
    log(`reconnect: runtime unavailable (${(error as Error)?.message ?? error})`)
    return null
  }

  if (active) {
    if (!acceptsProvider(active.provider)) {
      log(`reconnect: run ${active.id.slice(-8)} belongs to ${active.provider}; not this transport`)
      return null
    }
    await hydrateFromTranscript(client, subChatId, chat, log)
    dropRunMessage(chat, active.id, log)
    log(`reconnect: attaching to run ${active.id.slice(-8)} (${active.status}, seq ${active.lastSeq})`)
    return buildStream(active, 0)
  }

  // Nothing running: the transcript holds the final message of a finished run.
  agentChatStore.setStreamId(subChatId, null)
  let latest: RunRecord | null = null
  try {
    latest = await client.runs.latestForSubChat.query({ subChatId })
  } catch (error) {
    log(`reconnect: latest run unavailable (${(error as Error)?.message ?? error})`)
  }
  await hydrateFromTranscript(client, subChatId, chat, log)
  // A provider failure leaves no message to replay; its card says what happened.
  if (latest?.status === "failed") publishRunNotice(subChatId, latest)
  if (!latest || !isAbnormalRunStatus(latest.status)) return null

  // Interrupted / uncertain: the engine never saved its answer. Say so, and
  // show the partial output its persisted events hold (once per window).
  const alreadyShown = getRunNotice(subChatId)?.runId === latest.id
  publishRunNotice(subChatId, latest)
  if (alreadyShown || !acceptsProvider(latest.provider)) return null
  const last = chat?.lastMessage
  const answersLastMessage =
    !chat ||
    (last?.role === "user" &&
      typeof last.id === "string" &&
      (latest.clientMessageId === last.id || latest.clientMessageId.startsWith(`${last.id}:`)))
  if (!answersLastMessage) return null
  // A replay is not a completion: no sound / notification for it.
  agentChatStore.setManuallyAborted(subChatId, true)
  log(`reconnect: replaying ${latest.status} run ${latest.id.slice(-8)}`)
  return buildStream(latest, 0)
}
