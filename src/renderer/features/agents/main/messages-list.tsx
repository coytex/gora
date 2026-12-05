"use client"

import { useAtomValue } from "jotai"
import { memo, useCallback } from "react"
import {
  getPerChatMessageKey,
  isLastMessagePerChatAtomFamily,
  messageAtomFamily,
} from "../stores/message-store"
import { subChatStatusAtomFamily } from "../stores/sub-chat-status"
import { AssistantMessageItem } from "./assistant-message-item"

// ============================================================================
// MESSAGE ITEM - Subscribes to its own message only
// ============================================================================

interface MessageItemWrapperProps {
  messageId: string
  subChatId: string
  chatId: string
}

// For non-last messages - no streaming subscription needed
// Subscribes to message via Jotai messageAtomFamily, passes message as prop to AssistantMessageItem
const NonStreamingMessageItem = memo(function NonStreamingMessageItem({
  messageId,
  subChatId,
  chatId,
}: {
  messageId: string
  subChatId: string
  chatId: string
}) {
  // Subscribe to this specific message via Jotai - only re-renders when THIS message changes
  const messageKey = getPerChatMessageKey(subChatId, messageId)
  const message = useAtomValue(messageAtomFamily(messageKey))

  if (!message) return null

  return (
    <AssistantMessageItem
      message={message}
      isLastMessage={false}
      isStreaming={false}
      status="ready"
      subChatId={subChatId}
      chatId={chatId}
    />
  )
})

// For the last message - subscribes to streaming status AND message via Jotai
// Passes message as prop to AssistantMessageItem
const StreamingMessageItem = memo(function StreamingMessageItem({
  messageId,
  subChatId,
  chatId,
}: {
  messageId: string
  subChatId: string
  chatId: string
}) {
  // Subscribe to this specific message via Jotai - only re-renders when THIS message changes
  const messageKey = getPerChatMessageKey(subChatId, messageId)
  const message = useAtomValue(messageAtomFamily(messageKey))

  // Subscribe to per-subchat streaming status
  const status = useAtomValue(subChatStatusAtomFamily(subChatId))
  const isStreaming = status === "streaming" || status === "submitted"

  if (!message) return null

  return (
    <AssistantMessageItem
      message={message}
      isLastMessage={true}
      isStreaming={isStreaming}
      status={status}
      subChatId={subChatId}
      chatId={chatId}
    />
  )
})

const MessageItemWrapper = memo(function MessageItemWrapper({
  messageId,
  subChatId,
  chatId,
}: MessageItemWrapperProps) {

  // Only subscribe to isLast - NOT to message content!
  // StreamingMessageItem and NonStreamingMessageItem will subscribe to message themselves
  const perChatKey = `${subChatId}:${messageId}`
  const isLast = useAtomValue(isLastMessagePerChatAtomFamily(perChatKey))

  // Only the last message subscribes to streaming status
  if (isLast) {
    // StreamingMessageItem subscribes to messageAtomFamily internally
    return (
      <StreamingMessageItem
        messageId={messageId}
        subChatId={subChatId}
        chatId={chatId}
      />
    )
  }

  // NonStreamingMessageItem subscribes to messageAtomFamily internally
  return (
    <NonStreamingMessageItem
      messageId={messageId}
      subChatId={subChatId}
      chatId={chatId}
    />
  )
})

// ============================================================================
// MEMOIZED ASSISTANT MESSAGES - Only re-renders when message IDs change
// ============================================================================

// This is the KEY optimization component.
// By wrapping the assistant messages .map() in a memoized component that
// compares ONLY the message IDs (not the full message objects), we prevent
// the parent's re-render from causing MessageItemWrapper to be called.

interface MemoizedAssistantMessagesProps {
  assistantMsgIds: string[]
  subChatId: string
  chatId?: string
}

function areMemoizedAssistantMessagesEqual(
  prev: MemoizedAssistantMessagesProps,
  next: MemoizedAssistantMessagesProps
): boolean {
  // Only re-render if IDs changed (new message added/removed)
  if (prev.assistantMsgIds.length !== next.assistantMsgIds.length) {
    return false
  }

  // Check if all IDs are the same
  for (let i = 0; i < prev.assistantMsgIds.length; i++) {
    if (prev.assistantMsgIds[i] !== next.assistantMsgIds[i]) {
      return false
    }
  }

  // Also check static props
  if (prev.subChatId !== next.subChatId) return false
  if (prev.chatId !== next.chatId) return false

  return true
}

export const MemoizedAssistantMessages = memo(function MemoizedAssistantMessages({
  assistantMsgIds,
  subChatId,
  chatId,
}: MemoizedAssistantMessagesProps) {
  // This component only re-renders when assistantMsgIds changes
  // During streaming, IDs stay the same, so this doesn't re-render
  // Therefore, MessageItemWrapper is never called, and the per-message
  // Jotai atom subscriptions handle updates directly
  return (
    <>
      {assistantMsgIds.map((id) => (
        <MessageItemWrapper
          key={id}
          messageId={id}
          subChatId={subChatId}
          chatId={chatId ?? subChatId}
        />
      ))}
    </>
  )
}, areMemoizedAssistantMessagesEqual)
