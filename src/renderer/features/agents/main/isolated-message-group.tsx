"use client"

import { useT, translate } from "../../../lib/i18n"
import { memo, useCallback, useMemo } from "react"
import { attachmentSummary } from "../utils/attachment-summary"
import { useAtomValue } from "jotai"
import {
  getPerChatMessageKey,
  messageAtomFamily,
  assistantIdsPerChatAtomFamily,
  isLastUserMessagePerChatAtomFamily,
  rollbackTargetPerChatAtomFamily,
  isRollingBackAtom,
} from "../stores/message-store"
import { MemoizedAssistantMessages } from "./messages-list"
import { ForkContext } from "./fork-context"
import { extractTextMentions, TextMentionBlocks, TextMentionBlock } from "../mentions/render-file-mentions"
import { AgentImageItem } from "../ui/agent-image-item"
import { ChatAttachedFile } from "../ui/chat-file-card"
import { IconTextUndo } from "../../../components/ui/icons"
import { Tooltip, TooltipContent, TooltipTrigger } from "../../../components/ui/tooltip"
import { cn } from "../../../lib/utils"
import { subChatStatusAtomFamily } from "../stores/sub-chat-status"
import { hasStoredImage, storedImageUrl } from "../lib/stored-image"
import { describeAgentMessage } from "../../../../shared/agent-origin"
import { AgentMessageRow } from "../ui/agent-message-row"
import { SecretCapturedNotice } from "../ui/secret-captured-notice"
import { AgentWaitingRow } from "../ui/agent-waiting-row"
import { RouteNoteLine } from "../ui/route-note-line"
import { MessageHistoryButtons, NotInContextRow } from "../ui/message-history-buttons"
import { isContextExcluded } from "../../../../shared/chat-context"

// ============================================================================
// ISOLATED MESSAGE GROUP (LAYER 4)
// ============================================================================
// Renders ONE user message and its associated assistant messages.
// Subscribes to Jotai atoms for:
// - The specific user message
// - Assistant message IDs for this group
// - Whether this is the last user message
// - Streaming status
//
// Only re-renders when:
// - User message content changes (rare)
// - New assistant message is added to this group
// - This becomes/stops being the last group
// - Streaming starts/stops (for planning indicator)
// ============================================================================

interface IsolatedMessageGroupProps {
  userMsgId: string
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

function areGroupPropsEqual(
  prev: IsolatedMessageGroupProps,
  next: IsolatedMessageGroupProps
): boolean {
  return (
    prev.userMsgId === next.userMsgId &&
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

export const IsolatedMessageGroup = memo(function IsolatedMessageGroup({
  userMsgId,
  subChatId,
  chatId,
  onRollback,
  onFork,
  UserBubbleComponent,
  ToolCallComponent,
  MessageGroupWrapper,
  toolRegistry,
}: IsolatedMessageGroupProps) {
  const t = useT()
  // Subscribe to specific atoms - NOT the whole messages array
  const perChatKey = `${subChatId}:${userMsgId}`
  const userMsg = useAtomValue(messageAtomFamily(getPerChatMessageKey(subChatId, userMsgId)))
  const assistantIds = useAtomValue(assistantIdsPerChatAtomFamily(perChatKey))
  const isLastGroup = useAtomValue(isLastUserMessagePerChatAtomFamily(perChatKey))
  const rollbackTargetSdkUuid = useAtomValue(rollbackTargetPerChatAtomFamily(perChatKey))
  const subChatStatus = useAtomValue(subChatStatusAtomFamily(subChatId))
  const isStreaming = subChatStatus === "streaming" || subChatStatus === "submitted"
  const isRollingBack = useAtomValue(isRollingBackAtom)

  // Show rollback button only when this user turn has a valid rollback target.
  const canRollback = onRollback && !!rollbackTargetSdkUuid && !isStreaming
  const canFork = !!onFork
  const excluded = isContextExcluded(userMsg)

  // Extract user message content
  // Note: file-content parts are hidden from UI but sent to agent
  const rawTextContent =
    userMsg?.parts
      ?.filter((p: any) => p.type === "text")
      .map((p: any) => p.text)
      .join("\n") || ""

  const imageParts =
    userMsg?.parts?.filter((p: any) => p.type === "data-image") || []

  // Documents the user attached (uploaded as assets): the same cards as files from agents
  const fileParts =
    userMsg?.parts?.filter((p: any) => p.type === "data-file") || []

  // Extract text mentions (quote/diff) to render separately above the message
  // NOTE: useMemo must be called before any early returns to follow Rules of Hooks
  const { textMentions, cleanedText: textContent } = useMemo(
    () => extractTextMentions(rawTextContent),
    [rawTextContent]
  )

  // Written by an agent or by Gora, not by the owner: one compact row instead of an owner-looking bubble.
  const agentInfo = useMemo(
    () => (userMsg ? describeAgentMessage(userMsg, rawTextContent) : null),
    [userMsg, rawTextContent],
  )

  if (!userMsg) return null

  // Check if this is an image-only message (no text content and no text mentions)
  const isImageOnlyMessage = imageParts.length > 0 && !textContent.trim() && textMentions.length === 0

  // Check if this is an attachment-only message (no text but has images or text mentions)
  const isAttachmentOnlyMessage = !textContent.trim() && (imageParts.length > 0 || textMentions.length > 0)

  return (
    <MessageGroupWrapper isLastGroup={isLastGroup}>
      {/* All attachments in one row - NOT sticky (only when there's also text) */}
      {((!isImageOnlyMessage && imageParts.length > 0) || textMentions.length > 0 || fileParts.length > 0) && (
        <div className="mb-2 pointer-events-auto flex flex-wrap items-end gap-2">
          {fileParts.map((part: any, idx: number) => (
            <ChatAttachedFile key={`${userMsgId}-file-${idx}`} part={part} />
          ))}
          {imageParts.length > 0 && !isImageOnlyMessage && (() => {
            const resolveImgUrl = (img: any) => storedImageUrl(img.data)
            const allImages = imageParts
              .filter((img: any) => hasStoredImage(img.data))
              .map((img: any, idx: number) => ({
                id: `${userMsgId}-img-${idx}`,
                filename: img.data?.filename || "image",
                url: resolveImgUrl(img),
              }))
            return imageParts.map((img: any, idx: number) => (
              <AgentImageItem
                key={`${userMsgId}-img-${idx}`}
                id={`${userMsgId}-img-${idx}`}
                filename={img.data?.filename || "image"}
                url={resolveImgUrl(img)}
                allImages={allImages}
                imageIndex={idx}
              />
            ))
          })()}
          {textMentions.map((mention, idx) => (
            <TextMentionBlock key={`mention-${idx}`} mention={mention} />
          ))}
        </div>
      )}

      {/* User message text (or attachment-only summary bubble) */}
      <div
        data-user-message-id={userMsgId}
        className="group/user-message min-w-0 max-w-full [&>div]:!mb-4 pointer-events-auto"
      >
        {/* Attachment summary when there is no text */}
        <div className="relative">
          <div className={cn(excluded && "opacity-50")} data-context-excluded={excluded ? "" : undefined}>
          {isAttachmentOnlyMessage && !isImageOnlyMessage ? (
            <div className="flex justify-start min-w-0 max-w-full" data-user-bubble>
              <div className="space-y-2 w-full">
                <div className="bg-input-background border px-3 py-2 rounded-lg text-body text-muted-foreground">
                  {attachmentSummary({
                    images: imageParts.length,
                    quotes: textMentions.filter(m => m.type === "quote").length,
                    pasted: textMentions.filter(m => m.type === "pasted").length,
                    code: textMentions.filter(m => m.type === "diff").length,
                  })}
                </div>
              </div>
            </div>
          ) : agentInfo && imageParts.length === 0 && fileParts.length === 0 && textMentions.length === 0 ? (
            <AgentMessageRow messageId={userMsgId} info={agentInfo} text={rawTextContent} />
          ) : (
            <UserBubbleComponent
              messageId={userMsgId}
              textContent={textContent}
              imageParts={isImageOnlyMessage ? imageParts : []}
              skipTextMentionBlocks={!isImageOnlyMessage}
            />
          )}
          <RouteNoteLine messageId={userMsgId} metadata={userMsg?.metadata} />
          </div>
          {excluded && <NotInContextRow subChatId={subChatId} messageId={userMsgId} />}

          {/* Rollback and history buttons - overlay bottom-right of user bubble */}
          {(canRollback || !isStreaming) && (
            <div data-hover-tools="" className="absolute bottom-1 right-1 z-20 flex items-center gap-1 opacity-0 transition-opacity duration-150 group-hover/user-message:opacity-100 focus-within:opacity-100 has-[[data-state=open]]:opacity-100">
              {canRollback && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      onClick={() => onRollback(userMsg)}
                      disabled={isRollingBack}
                      aria-label={t("chat.group.rollbackHere")}
                      className={cn(
                        "p-1 rounded-md transition-[background-color,opacity] duration-150 ease-out hover:bg-accent/80 opacity-0 group-hover/user-message:opacity-100 focus-visible:opacity-100",
                        isRollingBack && "!opacity-50 cursor-not-allowed",
                      )}
                    >
                      <IconTextUndo className="w-4 h-4 text-muted-foreground" />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent side="bottom">
                    {isRollingBack ? t("chat.group.rollingBack") : t("chat.group.rollbackHere")}
                  </TooltipContent>
                </Tooltip>
              )}
              {!isStreaming && <MessageHistoryButtons subChatId={subChatId} messageId={userMsgId} role="user" excluded={excluded} size="sm" />}
            </div>
          )}
        </div>

      </div>

      <SecretCapturedNotice parts={userMsg.parts} />

      {/* Assistant messages - memoized, only re-renders when IDs change */}
      {assistantIds.length > 0 && (
        <ForkContext.Provider value={canFork ? onFork : null}>
          <MemoizedAssistantMessages
            assistantMsgIds={assistantIds}
            subChatId={subChatId}
            chatId={chatId}
          />
        </ForkContext.Provider>
      )}

      {/* Planning indicator */}
      {isStreaming &&
        isLastGroup &&
        assistantIds.length === 0 && (
          <div className="mt-4">
            <AgentWaitingRow
              icon={toolRegistry["tool-planning"]?.icon}
              title={toolRegistry["tool-planning"]?.title({}) || t("chat.group.thinking")}
              waitKey={subChatId}
            />
          </div>
        )}
    </MessageGroupWrapper>
  )
}, areGroupPropsEqual)
