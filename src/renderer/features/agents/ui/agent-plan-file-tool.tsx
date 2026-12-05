"use client"

import { useAtom, useAtomValue, useSetAtom } from "jotai"
import { dockDispatchAtom, dockScopeAtom } from "../../dock/dock-atoms"
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useT } from "../../../lib/i18n"
import { ChatMarkdownRenderer } from "../../../components/chat-markdown-renderer"
import { Button } from "../../../components/ui/button"
import { CheckIcon, CollapseIcon, CopyIcon, ExpandIcon, PlanIcon } from "../../../components/ui/icons"
import { IconAction } from "../../../components/ui/icon-action"
import { Kbd } from "../../../components/ui/kbd"
import { TextShimmer } from "../../../components/ui/text-shimmer"
import { Tooltip, TooltipContent, TooltipTrigger } from "../../../components/ui/tooltip"
import { ListTodo } from "../../../icons/gora"
import { cn } from "../../../lib/utils"
import { trpc } from "../../../lib/trpc"
import {
  currentPlanPathAtomFamily,
  pendingBuildPlanSubChatIdAtom,
  planEditRefetchTriggerAtomFamily,
} from "../atoms"
import { planTurnVersion, resolvePlanCardContent } from "./plan-card-content"
import { planFileOpsPerChatAtomFamily } from "../stores/message-store"
import { useSubChatMode } from "../lib/sub-chat-state"
import { useAgentSubChatStore } from "../stores/sub-chat-store"
import { getToolStatus } from "./agent-tool-registry"
import { areToolPropsEqual } from "./agent-tool-utils"

interface AgentPlanFileToolProps {
  part: {
    type: string // "tool-Write" | "tool-Edit"
    toolCallId?: string
    state?: string
    input?: {
      file_path?: string
      content?: string
      new_string?: string
    }
  }
  chatStatus?: string
  subChatId: string
  isEdit?: boolean // Whether this represents an edit operation (for messaging)
}

/**
 * AgentPlanFileTool - Unified component for plan files.
 * Shows plan content during streaming and after completion.
 * Features: expand/collapse, View plan (sidebar), Build button.
 */
export const AgentPlanFileTool = memo(function AgentPlanFileTool({
  part,
  chatStatus,
  subChatId,
  isEdit = false,
}: AgentPlanFileToolProps) {
  const t = useT()
  const [isExpanded, setIsExpanded] = useState(false)
  const [copied, setCopied] = useState(false)
  const { isPending } = getToolStatus(part, chatStatus)
  const isWrite = part.type === "tool-Write"
  // Mode from the chats.get cache (lib/sub-chat-state)
  const [subChatMode] = useSubChatMode(subChatId)
  const setPendingBuildPlanSubChatId = useSetAtom(pendingBuildPlanSubChatIdAtom)

  // Refs for scroll gradients (avoid re-renders)
  const contentRef = useRef<HTMLDivElement>(null)
  const topGradientRef = useRef<HTMLDivElement>(null)
  const bottomGradientRef = useRef<HTMLDivElement>(null)

  // The plan path of this sub-chat; «Открыть план» opens the «План» tab of the dock
  const currentPlanPathAtom = useMemo(
    () => currentPlanPathAtomFamily(subChatId),
    [subChatId],
  )
  const [, setCurrentPlanPath] = useAtom(currentPlanPathAtom)
  const dockScope = useAtomValue(dockScopeAtom)
  const dispatchDock = useSetAtom(dockDispatchAtom)

  // Only consider streaming if chat is actively streaming
  const isActivelyStreaming = chatStatus === "streaming" || chatStatus === "submitted"
  const isInputStreaming = part.state === "input-streaming" && isActivelyStreaming

  const filePath = part.input?.file_path || ""

  // Show shimmer during streaming/pending
  const shouldShowShimmer = isPending || isInputStreaming

  // An Edit carries only the replaced fragment: once it is done, the card shows the whole plan as it was after
  // this Edit. The latest one shows the plan file (the same query the «План» tab uses, refetched after every
  // completed plan Edit); an earlier one rebuilds its own version from the chat's plan operations.
  const planRefetchTrigger = useAtomValue(
    useMemo(() => planEditRefetchTriggerAtomFamily(subChatId), [subChatId]),
  )
  const { data: fileContent, isError: fileUnavailable, refetch: refetchPlanFile } = trpc.files.readFile.useQuery(
    { filePath },
    { enabled: !isWrite && !!filePath && !shouldShowShimmer },
  )
  useEffect(() => {
    if (!isWrite && filePath && !shouldShowShimmer && planRefetchTrigger) refetchPlanFile()
  }, [planRefetchTrigger, isWrite, filePath, shouldShowShimmer, refetchPlanFile])

  const planOps = useAtomValue(useMemo(() => planFileOpsPerChatAtomFamily(subChatId), [subChatId]))
  const toolCallId = part.toolCallId
  const turn = useMemo(
    () => (isWrite || !toolCallId ? null : planTurnVersion(planOps, toolCallId, fileContent)),
    [isWrite, toolCallId, planOps, fileContent],
  )

  const planContent = resolvePlanCardContent({
    isWrite,
    isPending: shouldShowShimmer,
    input: part.input,
    fileContent,
    fileUnavailable,
    turn,
  })

  // View plan button enabled when there's content
  const viewPlanEnabled = planContent.length > 0

  // Build button disabled during streaming
  const buildDisabled = shouldShowShimmer

  // Check if we have content to show
  const hasVisibleContent = planContent.length > 0

  // Update scroll gradients via DOM (no state, no re-renders)
  const updateScrollGradients = useCallback(() => {
    const content = contentRef.current
    const topGradient = topGradientRef.current
    const bottomGradient = bottomGradientRef.current
    if (!content || !topGradient || !bottomGradient) return

    const { scrollTop, scrollHeight, clientHeight } = content
    const isScrollable = scrollHeight > clientHeight
    const isAtTop = scrollTop <= 1
    const isAtBottom = scrollTop + clientHeight >= scrollHeight - 1

    // Show top gradient when scrolled down
    topGradient.style.opacity = isScrollable && !isAtTop ? "1" : "0"
    // Show bottom gradient when not at bottom
    bottomGradient.style.opacity = isScrollable && !isAtBottom ? "1" : "0"
  }, [])

  // Update gradients on scroll and expand state change
  useEffect(() => {
    const content = contentRef.current
    if (!content) return

    content.addEventListener("scroll", updateScrollGradients)
    // Initial check
    updateScrollGradients()

    return () => content.removeEventListener("scroll", updateScrollGradients)
  }, [updateScrollGradients, isExpanded])

  // Also update gradients when content changes
  useEffect(() => {
    updateScrollGradients()
  }, [planContent, updateScrollGradients])

  // Auto-set current plan path when plan file appears (so Details sidebar can show it immediately)
  useEffect(() => {
    if (filePath && hasVisibleContent) {
      setCurrentPlanPath(filePath)
    }
  }, [filePath, hasVisibleContent, setCurrentPlanPath])

  // Handle expand/collapse
  const handleToggleExpand = useCallback(() => {
    setIsExpanded((prev) => !prev)
  }, [])

  // Rule 10: the card opens «План». The path is set in the same tick, so the tab applies already
  const handleOpenSidebar = useCallback(() => {
    if (filePath) {
      setCurrentPlanPath(filePath)
      dispatchDock({
        type: "open",
        tab: "plan",
        ctx: { ...dockScope.ctx, hasPlan: true },
        reveal: { kind: "plan", planPath: filePath },
      })
    }
  }, [filePath, setCurrentPlanPath, dispatchDock, dockScope])

  // Handle build plan - triggers via atom, consumed by ChatViewInner
  const handleBuildPlan = useCallback(() => {
    const activeSubChatId = useAgentSubChatStore.getState().activeSubChatId
    if (activeSubChatId) {
      setPendingBuildPlanSubChatId(activeSubChatId)
    }
  }, [setPendingBuildPlanSubChatId])

  // Handle copy plan
  const handleCopy = useCallback(() => {
    navigator.clipboard.writeText(planContent)
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }, [planContent])

  // If no content yet, show minimal view with shimmer (no icon during shimmer)
  if (!hasVisibleContent) {
    return (
      <div className="flex items-center gap-2 px-2 py-0 min-h-5">
        {!shouldShowShimmer && (
          <PlanIcon className="w-4 h-4 flex-shrink-0 text-muted-foreground" />
        )}
        <span className="text-meta text-muted-foreground">
          {shouldShowShimmer ? (
            <TextShimmer as="span" duration={1.2}>
              {isEdit ? t("chatTools.planFile.updating") : t("chatTools.planFile.creating")}
            </TextShimmer>
          ) : (
            isEdit ? t("chatTools.planFile.updated") : t("chatTools.planFile.plan")
          )}
        </span>
      </div>
    )
  }

  return (
    <div className="rounded-lg border border-border bg-muted/30 overflow-hidden mx-2">
      {/* Header - title + expand/collapse button */}
      <div
        onClick={handleToggleExpand}
        className="flex items-center justify-between pl-2 pr-1 h-7 cursor-pointer hover:bg-muted/50 transition-colors duration-150"
      >
        <div className="flex items-center gap-2 text-meta truncate flex-1 min-w-0">
          <PlanIcon className="w-4 h-4 flex-shrink-0 text-muted-foreground" />
          {shouldShowShimmer ? (
            <TextShimmer as="span" duration={1.2} className="truncate">
              {isEdit ? t("chatTools.planFile.updating") : t("chatTools.planFile.creating")}
            </TextShimmer>
          ) : (
            <span className="truncate text-foreground font-medium">
              {isEdit ? t("chatTools.planFile.updated") : t("chatTools.planFile.plan")}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1">
          {viewPlanEnabled && (
            <IconAction
              label={t("chatTools.planFile.open")}
              size="sm"
              side="top"
              onClick={(e) => {
                e.stopPropagation()
                handleOpenSidebar()
              }}
              className="[&_svg]:size-4"
            >
              <ListTodo />
            </IconAction>
          )}

          {/* Copy button */}
          {hasVisibleContent && (
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  onClick={(e) => {
                    e.stopPropagation()
                    handleCopy()
                  }}
                  className="group p-1 rounded-md hover:bg-accent transition-colors duration-150 ease-out"
                >
                  <div className="relative w-4 h-4">
                    <CopyIcon
                      className={cn(
                        "absolute inset-0 w-4 h-4 text-muted-foreground group-hover:text-foreground transition-[opacity,color] duration-200 ease-out",
                        copied ? "opacity-0" : "opacity-100",
                      )}
                    />
                    <CheckIcon
                      className={cn(
                        "absolute inset-0 w-4 h-4 text-muted-foreground group-hover:text-foreground transition-[opacity,color] duration-200 ease-out",
                        copied ? "opacity-100" : "opacity-0",
                      )}
                    />
                  </div>
                </button>
              </TooltipTrigger>
              <TooltipContent side="top" showArrow={false}>
                {t("chatTools.planFile.copy")}
              </TooltipContent>
            </Tooltip>
          )}

          {/* Expand/Collapse button */}
          <button
            onClick={(e) => {
              e.stopPropagation()
              handleToggleExpand()
            }}
            className="group p-1 rounded-md hover:bg-accent transition-colors duration-150 ease-out"
          >
            <div className="relative w-4 h-4">
              <ExpandIcon
                className={cn(
                  "absolute inset-0 w-4 h-4 text-muted-foreground group-hover:text-foreground transition-[opacity,color] duration-200 ease-out",
                  isExpanded ? "opacity-0" : "opacity-100",
                )}
              />
              <CollapseIcon
                className={cn(
                  "absolute inset-0 w-4 h-4 text-muted-foreground group-hover:text-foreground transition-[opacity,color] duration-200 ease-out",
                  isExpanded ? "opacity-100" : "opacity-0",
                )}
              />
            </div>
          </button>
        </div>
      </div>

      {/* Content - markdown preview with scroll gradients */}
      <div className="relative">
        {/* Top scroll gradient - matches card background (muted/30) */}
        <div
          ref={topGradientRef}
          className="absolute top-0 left-0 right-0 h-6 pointer-events-none z-10 transition-opacity duration-150"
          style={{ opacity: 0, background: "linear-gradient(to bottom, color-mix(in srgb, hsl(var(--muted)) 30%, hsl(var(--background))) 0%, transparent 100%)" }}
        />

        <div
          ref={contentRef}
          onClick={() => !isExpanded && setIsExpanded(true)}
          className={cn(
            "text-meta overflow-hidden",
            isExpanded
              ? "max-h-[300px] overflow-y-auto"
              : "h-[72px] cursor-pointer hover:bg-muted/50",
          )}
        >
          <div className="px-3 py-2">
            <ChatMarkdownRenderer content={planContent} size="sm" />
          </div>
        </div>

        {/* Bottom scroll gradient - matches card background (muted/30) */}
        <div
          ref={bottomGradientRef}
          className="absolute bottom-0 left-0 right-0 h-6 pointer-events-none z-10 transition-opacity duration-150"
          style={{ opacity: 1, background: "linear-gradient(to top, color-mix(in srgb, hsl(var(--muted)) 30%, hsl(var(--background))) 0%, transparent 100%)" }}
        />
      </div>

      {/* Footer - the approve action */}
      {subChatMode === "plan" && (
        <div className="flex items-center justify-end p-1">
          <Button
            size="sm"
            onClick={handleBuildPlan}
            disabled={buildDisabled}
            className="h-6 px-3 text-meta font-medium rounded-md disabled:opacity-50"
          >
            {t("chatTools.planFile.approve")}
            <Kbd className="ml-1 text-primary-foreground/70">⌘↵</Kbd>
          </Button>
        </div>
      )}
    </div>
  )
}, areToolPropsEqual)
