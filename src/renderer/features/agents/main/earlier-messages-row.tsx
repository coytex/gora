import { useCallback, useEffect, useRef, useState, type RefObject } from "react"
import type { Chat } from "@ai-sdk/react"
import { useT } from "../../../lib/i18n"
import { useTranscriptWindow } from "../lib/chat-open"
import { createTranscriptClient } from "../lib/transcript-lifecycle"
import { commitOlderPage, fetchOlderPage, peekTranscript } from "../lib/transcript-store"

/**
 * A long transcript opens as its last messages; this row sits above them and loads the page before when the
 * user scrolls up to it (or presses it). The page is put in front of the Chat's messages only while the Chat is
 * idle, so a streaming message is never disturbed; the feed keeps the reader's position because it already
 * compensates for content that grows above the viewport.
 */
export function EarlierMessagesRow({
  subChatId,
  chat,
  isStreaming,
  containerRef,
}: {
  subChatId: string
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  chat: Chat<any>
  isStreaming: boolean
  containerRef: RefObject<HTMLElement | null>
}) {
  const t = useT()
  const win = useTranscriptWindow(subChatId)
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState(false)
  const busy = useRef(false)
  const rowRef = useRef<HTMLDivElement | null>(null)
  const idle = !isStreaming && chat.status === "ready"
  const idleRef = useRef(idle)
  idleRef.current = idle

  const load = useCallback(async () => {
    if (busy.current || !idleRef.current) return
    const entry = peekTranscript(subChatId)
    if (!entry || entry.start <= 0) return
    // The Chat already holds more than the entry's window (a full transcript replaced it): nothing to prepend.
    if (chat.messages[0]?.id !== entry.messages[0]?.id) return
    busy.current = true
    setLoading(true)
    setFailed(false)
    try {
      const firstId = chat.messages[0]?.id
      const page = await fetchOlderPage(subChatId, createTranscriptClient(), entry.start)
      if (!page) {
        setFailed(true)
        return
      }
      // The Chat may have started a turn or been replaced while the page travelled: then it is left alone.
      if (!idleRef.current || chat.messages[0]?.id !== firstId) return
      // Never put a message in twice, whatever the window said.
      const have = new Set(chat.messages.map((m: { id?: string }) => m.id))
      const older = page.older.filter((m: { id?: string }) => !have.has(m.id))
      chat.messages = [...older, ...chat.messages]
      commitOlderPage(subChatId, page)
    } catch {
      setFailed(true)
    } finally {
      busy.current = false
      setLoading(false)
    }
  }, [chat, subChatId])

  // Compared with the Chat's first message, not only the entry: a Chat that holds the whole transcript has no earlier page.
  const hasEarlier = win !== null && win.start > 0 && (chat.messages.length === 0 || chat.messages[0]?.id === win.firstId)
  useEffect(() => {
    const row = rowRef.current
    const root = containerRef.current
    if (!hasEarlier || !row || !root || typeof IntersectionObserver === "undefined") return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting) && !failed) void load()
      },
      { root, rootMargin: "300px 0px 0px 0px" },
    )
    observer.observe(row)
    return () => observer.disconnect()
  }, [hasEarlier, containerRef, load, failed, win?.start])

  if (!hasEarlier) return null
  return (
    <div ref={rowRef} data-earlier-messages className="flex justify-center pb-3 pt-1">
      <button
        type="button"
        disabled={loading || !idle}
        onClick={() => void load()}
        className="rounded-md px-2 py-1 text-meta text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground disabled:opacity-60"
      >
        {loading ? t("chat.open.loadingEarlier") : failed ? t("chat.open.earlierFailed") : t("chat.open.earlierCount", { count: win.start })}
      </button>
    </div>
  )
}
