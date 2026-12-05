/**
 * Transcripts of sub-chats the way the chat view reads them: one entry per sub-chat in memory (least recently
 * used first out), backed by the on-disk cache (`transcript-cache.ts`), revalidated against the server by
 * revision.
 *
 *   open  →  memory entry?  →  disk record?  →  show it   (no network)
 *         →  revision differs from the chat row's `messageRevision`?  →  fetch, swap in, store
 *
 * A transcript is downloaded only when its revision changed (`chats.getSubChatMessages({knownRevision})` answers
 * `messages: null` otherwise) and, for a very large one, only its last page (`chats.getSubChatMessagesPage`);
 * older pages come when the user scrolls up. The entry of a Chat that streams is never replaced from the
 * network: the Chat object is authoritative (see `shouldSwapTranscript`).
 */
import { normalizeSubChatMessages, parseSubChatMessagesShared } from "./chat-detail"
import type { PersistentTranscriptCache, TranscriptRecord } from "./transcript-cache"

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyObj = Record<string, any>

/** Above this many bytes a transcript opens as its last page only. */
export const PAGE_THRESHOLD_BYTES = 2 * 1024 * 1024
/** Messages per page (the server allows up to 200). */
export const PAGE_SIZE = 40
/** A page should carry about this much text, so a transcript of huge messages is paged in smaller steps. */
export const PAGE_TARGET_BYTES = 3 * 1024 * 1024

/** Messages in the first page of a transcript of `bytes` (message sizes are not known before the first call). */
export function firstPageLimit(bytes: number): number {
  if (bytes <= 8 * 1024 * 1024) return PAGE_SIZE
  return bytes <= 32 * 1024 * 1024 ? 10 : 3
}

/** Messages in an older page, from the average size of what is loaded. */
export function olderPageLimit(loadedBytes: number, loadedMessages: number): number {
  const average = loadedBytes / Math.max(1, loadedMessages)
  return Math.max(1, Math.min(PAGE_SIZE, Math.floor(PAGE_TARGET_BYTES / Math.max(1, average))))
}
/**
 * In memory, at most this much stored text and this many sub-chats are kept. Entries hold parsed, normalized
 * objects (about 4x the JSON text), so 32 MB of text is roughly a 128 MB heap.
 */
export const MEMORY_MAX_BYTES = 32 * 1024 * 1024
/** Text size guessed for a message whose real size is not known (a live Chat's growth). */
export const GUESS_MESSAGE_BYTES = 2048
/** How long a stored copy may take to read from disk before the network starts anyway. */
export const DISK_READ_WAIT_MS = 400
export const MEMORY_MAX_ENTRIES = 24
/** A finished live transcript is not re-checked against the server above this size (the check reads the whole row). */
export const LIVE_CONFIRM_MAX_BYTES = 20 * 1024 * 1024

export interface TranscriptEntry {
  subChatId: string
  chatId: string
  /** The server revision these messages are; null for a live Chat's messages not yet confirmed. */
  revision: number | null
  /** Normalized UI messages of the transcript from index `start`. */
  messages: AnyObj[]
  start: number
  total: number
  /** Approximate stored size (text length). */
  bytes: number
  source: "disk" | "net" | "live"
  /** Order in which live (Chat-made) copies were stored; a download that began before it must not replace it. */
  liveSeq?: number
}

// ── memory ───────────────────────────────────────────────────────────────────

const memory = new Map<string, TranscriptEntry>()
const listeners = new Set<() => void>()
let version = 0
let liveClock = 0
const downloading = new Set<string>()
let protectedIds: () => ReadonlySet<string> = () => new Set()

export const transcriptsVersion = (): number => version
export function subscribeTranscripts(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
function publish(): void {
  version += 1
  for (const listener of [...listeners]) listener()
}

/** Sub-chats whose entries must stay in memory (they have a live Chat). */
export function setTranscriptProtection(provider: () => ReadonlySet<string>): void {
  protectedIds = provider
}

/** A download that replaces an already shown copy is running: a reply sent now would be built on an outdated view. */
export const isTranscriptDownloading = (subChatId: string): boolean => downloading.has(subChatId)

/**
 * Index in the full transcript of a message at `index` of a Chat's messages whose first message is `firstId`:
 * the Chat shows the entry's window only while its first message is the entry's first message.
 */
export function windowOffset(subChatId: string, firstId: string | undefined): number {
  const entry = peekTranscript(subChatId)
  if (!entry || entry.start <= 0 || !firstId) return 0
  return entry.messages[0]?.id === firstId ? entry.start : 0
}

export function peekTranscript(subChatId: string): TranscriptEntry | undefined {
  return memory.get(subChatId)
}

/** Read and mark as recently used. */
export function getTranscript(subChatId: string): TranscriptEntry | undefined {
  const entry = memory.get(subChatId)
  if (entry) {
    memory.delete(subChatId)
    memory.set(subChatId, entry)
  }
  return entry
}

export function setTranscript(entry: TranscriptEntry): void {
  memory.delete(entry.subChatId)
  memory.set(entry.subChatId, entry)
  evictMemory(entry.subChatId)
  publish()
}

function evictMemory(keep: string): void {
  let bytes = 0
  for (const e of memory.values()) bytes += e.bytes
  const protect = protectedIds()
  for (const [id, e] of memory) {
    if (memory.size <= MEMORY_MAX_ENTRIES && bytes <= MEMORY_MAX_BYTES) break
    if (id === keep || protect.has(id)) continue
    memory.delete(id)
    bytes -= e.bytes
  }
}

export function dropTranscript(subChatId: string): void {
  if (memory.delete(subChatId)) publish()
}

/** Forget everything in memory (sign-out, server change). */
export function clearTranscriptMemory(): void {
  memory.clear()
  pendingConfirm.clear()
  inflight.clear()
  downloading.clear()
  publish()
}

export const transcriptMemoryIds = (): string[] => [...memory.keys()]

// ── disk record ↔ entry ──────────────────────────────────────────────────────

export function entryFromRecord(record: TranscriptRecord): TranscriptEntry {
  const messages = parseSubChatMessagesShared({ id: record.subChatId, messages: record.text, messageRevision: record.revision })
  return {
    subChatId: record.subChatId,
    chatId: record.chatId,
    revision: record.revision,
    messages,
    start: record.start,
    total: Math.max(record.total, record.start + messages.length),
    bytes: record.bytes,
    source: "disk",
  }
}

// ── loading ──────────────────────────────────────────────────────────────────

/** The two calls the loader makes; the app wires them to tRPC, tests to fakes. */
export interface TranscriptClient {
  getMessages(input: { subChatId: string; knownRevision?: number }): Promise<{ subChatId: string; revision: number; messages: string | null } | null>
  getPage(input: { id: string; before?: number; limit: number; maxBytes?: number }): Promise<{ messages: AnyObj[]; start: number; total: number; hasMore: boolean; revision: number } | null>
}

type DiskLike = Pick<PersistentTranscriptCache, "getTranscript" | "putTranscript">

export interface SyncArgs {
  subChatId: string
  chatId: string
  /** The chat row's `messageRevision`; undefined while the row is not known yet (disk only). */
  revision?: number
  /** The chat row's `messagesBytes`: decides whole transcript or last page. */
  bytes?: number
  client: TranscriptClient
  disk: DiskLike | null
}

export interface SyncResult {
  entry: TranscriptEntry | undefined
  /** The memory/disk copy already had the row's revision: nothing was downloaded. */
  upToDate: boolean
  /** Bytes of transcript the network call carried (0 when none). */
  downloadedBytes: number
}

const inflight = new Map<string, Promise<SyncResult>>()
const pendingConfirm = new Map<string, Promise<void>>()

/**
 * Bring `subChatId` to the row's `revision`: memory, else disk, else network. Calls for the same sub-chat and
 * revision share one run. Rejects on a network failure (an entry from disk may still have been published).
 */
export function syncTranscript(args: SyncArgs): Promise<SyncResult> {
  const key = `${args.subChatId}@${args.revision ?? "?"}`
  const running = inflight.get(key)
  if (running) return running
  const run = doSync(args).finally(() => {
    if (inflight.get(key) === run) inflight.delete(key)
  })
  inflight.set(key, run)
  return run
}

async function doSync(args: SyncArgs): Promise<SyncResult> {
  const { subChatId, chatId, revision, client, disk } = args
  const startedSeq = liveClock
  let entry = peekTranscript(subChatId)
  if (entry && entry.chatId !== chatId) entry = undefined
  if (!entry && disk) {
    // A disk that never answers (blocked or stalled IndexedDB) must not hold the network back.
    let record: TranscriptRecord | null = null
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      record = await Promise.race([
        disk.getTranscript(subChatId),
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), DISK_READ_WAIT_MS)
        }),
      ])
    } catch {
      record = null
    } finally {
      clearTimeout(timer)
    }
    // A live entry may have appeared while the disk was read: it wins.
    entry = peekTranscript(subChatId)
    if (!entry && record && record.chatId === chatId) {
      entry = entryFromRecord(record)
      setTranscript(entry)
    }
  }
  if (revision === undefined) return { entry, upToDate: false, downloadedBytes: 0 }
  if (entry && entry.revision === revision) return { entry, upToDate: true, downloadedBytes: 0 }
  // A finished live turn is being matched to its revision: wait for that instead of downloading it all again.
  const confirming = pendingConfirm.get(subChatId)
  if (confirming) {
    await confirming
    entry = peekTranscript(subChatId)
    if (entry && entry.revision === revision) return { entry, upToDate: true, downloadedBytes: 0 }
  }

  if (entry) {
    downloading.add(subChatId)
    publish()
  }
  try {
    return await download(args, entry, startedSeq)
  } finally {
    if (downloading.delete(subChatId)) publish()
  }
}

async function download(args: SyncArgs, entry: TranscriptEntry | undefined, startedSeq: number): Promise<SyncResult> {
  const { subChatId, chatId, client, disk } = args
  const asPage = args.bytes !== undefined && args.bytes > PAGE_THRESHOLD_BYTES
  let fetched: { entry: TranscriptEntry; text: string; start: number; total: number; downloadedBytes: number } | null = null
  if (asPage) {
    const page = await client.getPage({ id: subChatId, limit: firstPageLimit(args.bytes!), maxBytes: PAGE_TARGET_BYTES })
    if (!page) return { entry, upToDate: false, downloadedBytes: 0 }
    const text = JSON.stringify(page.messages)
    fetched = {
      entry: {
        subChatId,
        chatId,
        revision: page.revision,
        messages: normalizeSubChatMessages(page.messages, subChatId),
        start: page.start,
        total: page.total,
        bytes: text.length,
        source: "net",
      },
      text,
      start: page.start,
      total: page.total,
      downloadedBytes: text.length,
    }
  } else {
    // The cached revision tells the server it may skip the transcript; a partial copy cannot stand in for the whole.
    const known = entry && entry.start === 0 && entry.revision !== null ? entry.revision : undefined
    const answer = await client.getMessages({ subChatId, knownRevision: known })
    if (!answer) return { entry, upToDate: false, downloadedBytes: 0 }
    if (answer.messages === null && entry) {
      fetched = { entry: { ...entry, revision: answer.revision, source: "net" }, text: "", start: entry.start, total: entry.total, downloadedBytes: 0 }
    } else {
      const text = answer.messages ?? "[]"
      const messages = parseSubChatMessagesShared({ id: subChatId, messages: text, messageRevision: answer.revision })
      fetched = {
        entry: { subChatId, chatId, revision: answer.revision, messages, start: 0, total: messages.length, bytes: text.length, source: "net" },
        text,
        start: 0,
        total: messages.length,
        downloadedBytes: text.length,
      }
    }
  }

  // Never go backwards: a live entry that already holds a newer revision (or live messages of a Chat that finished
  // after this request started) keeps its place. A live copy that was never confirmed and is OLDER than this
  // request does not: the server's copy replaces it (a phone or task agent wrote meanwhile), otherwise it would
  // stay unconfirmed for good and every open would download the transcript again for nothing.
  const current = peekTranscript(subChatId)
  if (
    current &&
    current.source === "live" &&
    ((current.liveSeq ?? 0) > startedSeq || (current.revision !== null && current.revision > fetched.entry.revision!))
  ) {
    return { entry: current, upToDate: false, downloadedBytes: fetched.downloadedBytes }
  }
  if (!current || current.revision !== fetched.entry.revision || current.start !== fetched.entry.start || fetched.downloadedBytes > 0) {
    setTranscript(fetched.entry)
  }
  if (disk && fetched.text) {
    void disk
      .putTranscript({ subChatId, chatId, revision: fetched.entry.revision!, text: fetched.text, start: fetched.start, total: fetched.total })
      .catch(() => {})
  }
  return { entry: fetched.entry, upToDate: false, downloadedBytes: fetched.downloadedBytes }
}

// ── older pages ──────────────────────────────────────────────────────────────

export interface OlderPage {
  older: AnyObj[]
  /** Index of the first message of `older` in the full transcript. */
  start: number
}

/**
 * The page of messages just before what is loaded. Null: nothing older, or the transcript was rewritten since
 * (its revision moved), in which case the caller reloads from the end.
 */
export async function fetchOlderPage(subChatId: string, client: TranscriptClient, beforeStart: number): Promise<OlderPage | null> {
  const entry = peekTranscript(subChatId)
  if (!entry || beforeStart <= 0) return null
  const page = await client.getPage({ id: subChatId, before: beforeStart, limit: olderPageLimit(entry.bytes, entry.messages.length), maxBytes: PAGE_TARGET_BYTES })
  if (!page || page.messages.length === 0) return null
  if (entry.revision !== null && page.revision !== entry.revision) return null
  return { older: normalizeSubChatMessages(page.messages, subChatId), start: page.start }
}

/**
 * The Chat's messages were replaced by the server's WHOLE transcript (a reconnect hydrate, the headless mirror, a
 * rollback). A paged entry would otherwise keep saying `start > 0` and offer to prepend a page the Chat already
 * holds. `revision` is the server revision of those messages when known.
 */
export function noteFullTranscript(args: { subChatId: string; messages: AnyObj[]; revision?: number | null }): void {
  const previous = peekTranscript(args.subChatId)
  if (!previous || previous.start <= 0) return
  const revision = typeof args.revision === "number" ? args.revision : null
  setTranscript({
    ...previous,
    revision,
    messages: args.messages,
    start: 0,
    total: args.messages.length,
    bytes: Math.max(previous.bytes, args.messages.length * GUESS_MESSAGE_BYTES),
    source: revision === null ? "live" : "net",
    liveSeq: ++liveClock,
  })
}

/**
 * The owner removed or hid messages (chat-history): the Chat's messages, already patched, are the transcript at
 * the server's `revision`. A paged entry cannot say where the removed ones were (earlier pages are not loaded): it is
 * dropped and loads again.
 */
export function notePatchedTranscript(args: { subChatId: string; messages: AnyObj[]; revision: number }): void {
  const previous = peekTranscript(args.subChatId)
  if (!previous) return
  if (previous.start > 0) {
    dropTranscript(args.subChatId)
    return
  }
  setTranscript({ ...previous, revision: args.revision, messages: args.messages, total: args.messages.length, source: "net", liveSeq: ++liveClock })
}

/** The page was put in front of the Chat's messages: the entry now starts earlier. */
export function commitOlderPage(subChatId: string, page: OlderPage): void {
  const entry = peekTranscript(subChatId)
  if (!entry || page.start + page.older.length !== entry.start) return
  setTranscript({ ...entry, messages: [...page.older, ...entry.messages], start: page.start })
}

// ── a Chat that ran ──────────────────────────────────────────────────────────

/**
 * The Chat of `subChatId` finished a turn: its messages are the freshest copy. They replace the entry at once
 * (revision unknown), and the revision is read back cheaply when the server's last message and count match.
 */
export function noteLiveTranscript(args: {
  subChatId: string
  chatId: string
  messages: AnyObj[]
  client: TranscriptClient
  disk: DiskLike | null
  /** The sub-chat's `messagesBytes` as last known, to skip the confirmation for a giant one. */
  bytes?: number
}): Promise<void> {
  const { subChatId, chatId, messages, client, disk } = args
  const previous = peekTranscript(subChatId)
  const sameChat = previous && previous.chatId === chatId
  const start = sameChat ? previous.start : 0
  // The stored size grows by a guess for every message the Chat added (it is only a memory-budget figure).
  const grown = sameChat ? Math.max(0, messages.length - previous.messages.length) * GUESS_MESSAGE_BYTES : 0
  const known = (sameChat ? previous.bytes : undefined) ?? args.bytes
  const entry: TranscriptEntry = {
    subChatId,
    chatId,
    revision: null,
    messages,
    start,
    total: start + messages.length,
    bytes: known !== undefined ? known + grown : messages.length * GUESS_MESSAGE_BYTES,
    source: "live",
    liveSeq: ++liveClock,
  }
  setTranscript(entry)
  if ((args.bytes ?? previous?.bytes ?? 0) > LIVE_CONFIRM_MAX_BYTES) return Promise.resolve()
  const task = (async () => {
    const page = await client.getPage({ id: subChatId, limit: 1 })
    const now = peekTranscript(subChatId)
    if (!page || !now || now !== entry) return
    const last = messages[messages.length - 1]
    const theirs = page.messages[page.messages.length - 1] as AnyObj | undefined
    if (page.total !== start + messages.length || !last || !theirs || theirs.id !== last.id) return
    const text = JSON.stringify(messages)
    const confirmed: TranscriptEntry = { ...entry, revision: page.revision, bytes: text.length }
    setTranscript(confirmed)
    if (disk) await disk.putTranscript({ subChatId, chatId, revision: page.revision, text, start, total: start + messages.length })
  })()
    .catch(() => {})
    .finally(() => {
      if (pendingConfirm.get(subChatId) === task) pendingConfirm.delete(subChatId)
    })
  pendingConfirm.set(subChatId, task)
  return task
}

// ── when a Chat may take newer data ──────────────────────────────────────────

/** What a Chat was seeded with. */
export interface SeededFrom {
  revision: number | null
  length: number
  lastId: string | undefined
  /** The stream id the Chat was created with. */
  streamId?: string | null
  /** The chat row it was created from was not yet confirmed by the server (it may carry an old stream id). */
  staleMeta?: boolean
}

/**
 * May the messages of a Chat that was created from an older cached copy be replaced by `fresh` (the server's
 * newer revision)? Only when the Chat is idle, was never touched since it was seeded, and the data really is a
 * different revision. A Chat that streams, has queued sends, or has received anything of its own is left alone.
 */
export function shouldSwapTranscript(input: {
  seeded: SeededFrom | undefined
  fresh: Pick<TranscriptEntry, "revision" | "source">
  chat: { status: string; messages: ReadonlyArray<{ id?: string }> }
  streaming: boolean
  queued: number
}): boolean {
  const { seeded, fresh, chat } = input
  if (!seeded) return false
  if (fresh.source === "live" || fresh.revision === null || fresh.revision === seeded.revision) return false
  if (input.streaming || input.queued > 0) return false
  if (chat.status !== "ready") return false
  if (chat.messages.length !== seeded.length) return false
  return chat.messages[chat.messages.length - 1]?.id === seeded.lastId
}

/**
 * A Chat was created from a row that the server had not confirmed yet, and the confirmed row names a different
 * run (`streamId`): the Chat is recreated so it attaches to that run. Only an idle, untouched Chat is recreated.
 */
export function shouldRecreateForStream(input: {
  seeded: SeededFrom | undefined
  freshStreamId: string | null
  chat: { status: string; messages: ReadonlyArray<{ id?: string }> }
  streaming: boolean
  queued: number
}): boolean {
  const { seeded, chat } = input
  if (!seeded || !seeded.staleMeta) return false
  if ((seeded.streamId ?? null) === input.freshStreamId) return false
  if (input.streaming || input.queued > 0 || chat.status !== "ready") return false
  if (chat.messages.length !== seeded.length) return false
  return chat.messages[chat.messages.length - 1]?.id === seeded.lastId
}
