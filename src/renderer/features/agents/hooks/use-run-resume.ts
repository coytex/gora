/**
 * Keep an open sub-chat attached to its durable run (server-runtime S13).
 *
 * `useChat({ resume })` resumes once on mount when the sub-chat had a
 * `stream_id` at Chat creation. This hook covers the other moments the viewer
 * must look again, each by asking the transport's `reconnectToStream` through
 * the SDK's `resumeStream()` (which returns null when there is nothing to do):
 *
 *  - the server came back (`offline` → `connected`) or its event stream was
 *    resynced (`runtime:events-resync`): a stream that is still open re-attaches
 *    from its cursor right away; an idle chat checks for a run that kept going
 *    (or finished) while the connection was down;
 *  - mount of a chat that ends in a user message with no `stream_id`: the last
 *    run may have been recovered as interrupted/uncertain after a restart
 *    (recovery clears `stream_id`), which the chat then says so inline.
 *
 * Never triggers while this window is already streaming, and never while the
 * SDK's own mount-time resume is pending for the same chat.
 */
import { useEffect, useRef } from "react"
import { useRuntimeTarget } from "../../../lib/runtime-target"
import { reattachLiveRuns } from "../lib/run-replay"
import { CHATS_REFRESH_EVENT } from "../lib/focus-refresh"

export interface UseRunResumeParams {
  subChatId: string
  status: string
  /** `agentChatStore.getStreamId(subChatId)` at Chat creation (drives `useChat({ resume })`). */
  streamId: string | null | undefined
  messagesCount: number
  lastMessageRole: string | undefined
  resumeStream: () => Promise<void> | void
}

export function useRunResume(params: UseRunResumeParams): void {
  const { subChatId, status, streamId, messagesCount, lastMessageRole, resumeStream } = params
  const { target } = useRuntimeTarget()
  const connection = target?.kind === "server" ? target.status : "local"
  const previousConnection = useRef(connection)
  const statusRef = useRef(status)
  statusRef.current = status
  const resumeRef = useRef(resumeStream)
  resumeRef.current = resumeStream
  const checkedOnMount = useRef<string | null>(null)
  const pendingRun = useRef<{ subChatId: string; runId: string } | null>(null)
  const lastNotifiedRun = useRef<string | null>(null)
  /** The transcript changed elsewhere while this window was streaming: look again once it is idle. */
  const changedWhileBusy = useRef(false)

  const resumeIfIdle = (why: string) => {
    const current = statusRef.current
    if (current === "streaming" || current === "submitted") return
    console.log(`[run-resume] sub=${subChatId.slice(-8)} ${why}`)
    void resumeRef.current()
  }

  // Initial transcript hydration can finish after mount. A first user turn
  // started by another viewer has no local stream id either; query its run
  // without sending a second prompt. Leave SDK-owned or active sends alone.
  useEffect(() => {
    if (checkedOnMount.current === subChatId) return
    if (streamId) {
      checkedOnMount.current = subChatId
      return // the SDK's own resume handles it
    }
    if (messagesCount < 1 || lastMessageRole !== "user") return
    if (status === "streaming" || status === "submitted") return
    checkedOnMount.current = subChatId
    resumeIfIdle("ends in a user message; checking the last run")
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subChatId, streamId, messagesCount, lastMessageRole, status])

  // Server reconnect.
  useEffect(() => {
    const was = previousConnection.current
    previousConnection.current = connection
    if (connection !== "connected" || was === "connected" || was === "local") return
    reattachLiveRuns()
    resumeIfIdle("server reconnected")
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connection, subChatId])

  // Server event stream resynced (gap or server restart).
  useEffect(() => {
    return window.desktopApi?.onRuntimeEventsResync?.((payload) => {
      reattachLiveRuns()
      resumeIfIdle(`events resync (${payload?.reason ?? "unknown"})`)
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subChatId])

  // A second viewer (including a server agent) may start another turn while
  // this chat is already open with a completed transcript. Resume is read-only.
  useEffect(() => {
    pendingRun.current = null
    changedWhileBusy.current = false
    lastNotifiedRun.current = null
    return window.desktopApi?.onRunStatusChanged?.((event) => {
      if (event.subChatId !== subChatId || event.target === "subagent" || event.status !== "accepted") return
      if (lastNotifiedRun.current === event.runId) return
      lastNotifiedRun.current = event.runId
      if (statusRef.current === "streaming" || statusRef.current === "submitted") {
        pendingRun.current = { subChatId, runId: event.runId }
        return
      }
      resumeIfIdle("another viewer started a turn")
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subChatId])

  // Any client or channel (Telegram, phone, CLI, a task note) wrote into this transcript, or the window is back
  // on screen: compare with the stored transcript (a one-message read when nothing changed).
  useEffect(() => {
    const check = (why: string) => {
      if (statusRef.current === "streaming" || statusRef.current === "submitted") return
      resumeIfIdle(why)
    }
    const off = window.desktopApi?.onChatMessagesChanged?.((event) => {
      if (event.subChatId !== subChatId) return
      if (statusRef.current === "streaming" || statusRef.current === "submitted") changedWhileBusy.current = true
      else check("transcript changed elsewhere")
    })
    const onRefresh = () => check("window back on screen")
    window.addEventListener(CHATS_REFRESH_EVENT, onRefresh)
    return () => {
      off?.()
      window.removeEventListener(CHATS_REFRESH_EVENT, onRefresh)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subChatId])

  useEffect(() => {
    if (status === "streaming" || status === "submitted") return
    const deferredRun = pendingRun.current?.subChatId === subChatId
    if (!deferredRun && !changedWhileBusy.current) return
    pendingRun.current = null
    changedWhileBusy.current = false
    resumeIfIdle(deferredRun ? "checking a deferred turn notification" : "transcript changed while streaming")
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subChatId, status])
}
