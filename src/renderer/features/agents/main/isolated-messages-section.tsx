"use client"

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef } from "react"
import { useAtomValue, useSetAtom } from "jotai"
import { leadingAssistantIdsPerChatAtom, userMessageIdsPerChatAtom } from "../stores/message-store"
import { MemoizedAssistantMessages } from "./messages-list"
import {
  LOAD_MORE_STEP,
  visibleGroupCountAtomFamily,
} from "../stores/message-windowing"
import { IsolatedMessageGroup } from "./isolated-message-group"
import { useT } from "../../../lib/i18n"

// ============================================================================
// ISOLATED MESSAGES SECTION (LAYER 3)
// ============================================================================
// Renders ALL message groups by subscribing to userMessageIdsPerChatAtom.
// Only re-renders when a new user message is added (new conversation turn).
// Each group independently subscribes to its own data via IsolatedMessageGroup.
//
// During streaming:
// - This component does NOT re-render (userMessageIds don't change)
// - Individual groups don't re-render (their user msg + assistant IDs don't change)
// - Only the AssistantMessageItem for the streaming message re-renders
// ============================================================================

interface IsolatedMessagesSectionProps {
  subChatId: string
  chatId: string
  onRollback?: (msg: any) => void
  onFork?: (messageId: string) => void
  // Components passed from parent - must be stable references
  UserBubbleComponent: React.ComponentType<{
    messageId: string
    textContent: string
    imageParts: any[]
    skipTextMentionBlocks?: boolean
  }>
  ToolCallComponent: React.ComponentType<{
    icon: any
    title: string
    isPending: boolean
    isError: boolean
  }>
  MessageGroupWrapper: React.ComponentType<{ children: React.ReactNode; isLastGroup?: boolean }>
  toolRegistry: Record<string, { icon: any; title: (args: any) => string }>
}

function areSectionPropsEqual(
  prev: IsolatedMessagesSectionProps,
  next: IsolatedMessagesSectionProps
): boolean {
  return (
    prev.subChatId === next.subChatId &&
    prev.chatId === next.chatId &&
    prev.onRollback === next.onRollback &&
    prev.onFork === next.onFork &&
    prev.UserBubbleComponent === next.UserBubbleComponent &&
    prev.ToolCallComponent === next.ToolCallComponent &&
    prev.MessageGroupWrapper === next.MessageGroupWrapper &&
    prev.toolRegistry === next.toolRegistry
  )
}

export const IsolatedMessagesSection = memo(function IsolatedMessagesSection({
  subChatId,
  chatId,
  onRollback,
  onFork,
  UserBubbleComponent,
  ToolCallComponent,
  MessageGroupWrapper,
  toolRegistry,
}: IsolatedMessagesSectionProps) {
  const t = useT()
  // Per-subchat selector - split panes render fully independently.
  const userMsgIds = useAtomValue(userMessageIdsPerChatAtom(subChatId))
  const total = userMsgIds.length
  // Assistant-side messages before the first user message (a background-job note in a chat nobody wrote to yet)
  const leadingIds = useAtomValue(leadingAssistantIdsPerChatAtom(subChatId))

  // Windowing: only mount the most-recent N groups; older ones load on demand.
  // The bottom (where streaming/auto-scroll happen) is always rendered.
  const visibleCount = useAtomValue(visibleGroupCountAtomFamily(subChatId))
  const setVisibleCount = useSetAtom(visibleGroupCountAtomFamily(subChatId))
  const hasMore = total > visibleCount

  const visibleIds = useMemo(
    () => (hasMore ? userMsgIds.slice(total - visibleCount) : userMsgIds),
    [userMsgIds, total, visibleCount, hasMore],
  )
  const hiddenCount = total - visibleIds.length

  // Sentinel sits above the oldest rendered group. It's used both to locate the
  // scroll container and to auto-load older groups when scrolled near the top.
  const sentinelRef = useRef<HTMLDivElement | null>(null)
  // Captured scroll metrics (+ container) so the viewport stays anchored after
  // older groups are prepended. The container is captured at load time because
  // the sentinel unmounts once everything has been revealed.
  const anchorRef = useRef<{
    container: HTMLElement
    scrollHeight: number
    scrollTop: number
  } | null>(null)
  const lastLoadRef = useRef(0)

  const loadMore = useCallback(() => {
    // Debounce rapid re-triggers (e.g. IntersectionObserver bursts).
    const now = Date.now()
    if (now - lastLoadRef.current < 250) return
    lastLoadRef.current = now

    const container = sentinelRef.current?.closest(
      "[data-chat-container]",
    ) as HTMLElement | null
    if (container) {
      anchorRef.current = {
        container,
        scrollHeight: container.scrollHeight,
        scrollTop: container.scrollTop,
      }
    }
    setVisibleCount((c) => c + LOAD_MORE_STEP)
  }, [setVisibleCount])

  // Keep the viewport anchored after older groups are prepended (before paint).
  useLayoutEffect(() => {
    const anchor = anchorRef.current
    if (!anchor) return
    anchorRef.current = null
    const delta = anchor.container.scrollHeight - anchor.scrollHeight
    if (delta > 0) {
      anchor.container.scrollTop = anchor.scrollTop + delta
    }
  }, [visibleCount])

  // Auto-load older groups when the sentinel scrolls near the top.
  useEffect(() => {
    if (!hasMore) return
    const sentinel = sentinelRef.current
    const container = sentinel?.closest("[data-chat-container]") as
      | HTMLElement
      | null
    if (!sentinel || !container) return

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) loadMore()
      },
      { root: container, rootMargin: "300px 0px 0px 0px", threshold: 0 },
    )
    observer.observe(sentinel)
    return () => observer.disconnect()
  }, [hasMore, visibleCount, loadMore])

  return (
    <>
      {hasMore && (
        <div ref={sentinelRef} className="flex justify-center py-3">
          <button
            type="button"
            onClick={loadMore}
            className="flex items-center gap-2 rounded-full border bg-input-background px-3 py-1 text-meta text-muted-foreground transition-colors hover:text-foreground"
          >
            <svg
              width="12"
              height="12"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="m18 15-6-6-6 6" />
            </svg>
            {t("uiMisc.misc.showEarlier", { count: hiddenCount })}
          </button>
        </div>
      )}
      {leadingIds.length > 0 && (
        <div className="mb-4" data-leading-messages>
          <MemoizedAssistantMessages assistantMsgIds={leadingIds} subChatId={subChatId} chatId={chatId} />
        </div>
      )}
      {visibleIds.map((userMsgId) => (
        <IsolatedMessageGroup
          key={userMsgId}
          userMsgId={userMsgId}
          subChatId={subChatId}
          chatId={chatId}
          onRollback={onRollback}
          onFork={onFork}
          UserBubbleComponent={UserBubbleComponent}
          ToolCallComponent={ToolCallComponent}
          MessageGroupWrapper={MessageGroupWrapper}
          toolRegistry={toolRegistry}
        />
      ))}
    </>
  )
}, areSectionPropsEqual)
