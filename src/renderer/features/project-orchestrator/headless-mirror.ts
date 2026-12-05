/**
 * Mirrors a sub-chat's persisted transcript into the open Chat while the main
 * process runs a turn for it (background task, orchestrator auto-react).
 *
 * The transcript is megabytes of JSON and the tunnel carries about 0.4 MB/s,
 * so the mirror never asks for it blindly:
 *
 *  - one pull at a time. A pull requested while another is in flight runs
 *    once after it, instead of a new download every 1.5 s stacking behind the
 *    first;
 *  - each pull first reads the sub-chat row without its transcript (a few
 *    hundred bytes) and downloads the transcript only when `messageRevision`
 *    moved. Every transcript write bumps the revision (sub-chat-messages.ts),
 *    and a turn writes it when it starts and when it ends.
 */

export interface MirroredSubChat {
  messages: unknown
  messageRevision?: number | null
}

export interface TranscriptMirrorOptions {
  subChatId: string
  getSubChat: (input: { id: string; includeMessages?: boolean }) => Promise<MirroredSubChat | null | undefined>
  apply: (messages: any[], revision: number | null) => void
}

export interface TranscriptMirror {
  /** `isLive` is asked before the Chat is written to: a pull that outlived its caller changes nothing. */
  pull(isLive: () => boolean): Promise<void>
}

function parseMessages(raw: unknown): any[] {
  if (Array.isArray(raw)) return raw
  if (typeof raw !== "string") return []
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function revisionOf(subChat: MirroredSubChat): number | null {
  return typeof subChat.messageRevision === "number" ? subChat.messageRevision : null
}

export function createTranscriptMirror(options: TranscriptMirrorOptions): TranscriptMirror {
  const { subChatId, getSubChat, apply } = options
  let inFlight = false
  let queued: (() => boolean) | null = null
  let appliedRevision: number | null = null

  const pull = async (isLive: () => boolean): Promise<void> => {
    if (inFlight) {
      queued = isLive
      return
    }
    inFlight = true
    try {
      const head = await getSubChat({ id: subChatId, includeMessages: false })
      if (!head || !isLive()) return
      const revision = revisionOf(head)
      if (revision !== null && revision === appliedRevision) return
      const subChat = await getSubChat({ id: subChatId })
      if (!subChat || !isLive()) return
      appliedRevision = revisionOf(subChat)
      apply(parseMessages(subChat.messages), appliedRevision)
    } catch {
      // The next pull retries.
    } finally {
      inFlight = false
      const next = queued
      queued = null
      if (next) void pull(next)
    }
  }

  return { pull }
}
