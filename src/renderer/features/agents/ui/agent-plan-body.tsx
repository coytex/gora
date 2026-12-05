"use client"

import { useAtom } from "jotai"
import { useCallback, useEffect, useMemo, useState } from "react"
import { useT } from "../../../lib/i18n"
import { ChatMarkdownRenderer } from "../../../components/chat-markdown-renderer"
import { Button } from "../../../components/ui/button"
import { CodeIcon, MarkdownIcon } from "../../../components/ui/icons"
import { Kbd } from "../../../components/ui/kbd"
import { Skeleton } from "../../../components/ui/skeleton"
import { Tooltip, TooltipContent, TooltipTrigger } from "../../../components/ui/tooltip"
import { trpc } from "../../../lib/trpc"
import { cn } from "../../../lib/utils"
import { planContentCacheAtomFamily } from "../../details-sidebar/atoms"
import { summarizePlan } from "../../dock/tabs/overview-model"
import type { AgentMode } from "../atoms"
import { CopyButton } from "./message-action-buttons"

interface AgentPlanBodyProps {
  /** Sub-chat whose plan this is (the plan cache is kept per sub-chat) */
  chatId: string
  planPath: string | null
  /** Timestamp that triggers a refetch when it changes (after a plan Edit completes) */
  refetchTrigger?: number
  mode?: AgentMode
  /** «Собрать по плану»: only offered while the sub-chat is in plan mode */
  onBuildPlan?: () => void
}

/**
 * The body of the «План» tab: the active sub-chat's plan document over the full height of the dock, with a slim
 * toolbar (title, source/rendered, copy, «Собрать по плану»). The close button and display modes of the old
 * plan sidebar are gone: the dock header closes the dock.
 */
export function AgentPlanBody({ chatId, planPath, refetchTrigger, mode = "agent", onBuildPlan }: AgentPlanBodyProps) {
  const t = useT()
  const [viewMode, setViewMode] = useState<"rendered" | "plaintext">("rendered")
  const [cache, setCache] = useAtom(useMemo(() => planContentCacheAtomFamily(chatId), [chatId]))

  const { data, isLoading, error, refetch } = trpc.files.readFile.useQuery(
    { filePath: planPath! },
    { enabled: !!planPath },
  )

  useEffect(() => {
    if (data && planPath) setCache({ content: data, planPath, isReady: true })
  }, [data, planPath, setCache])

  useEffect(() => {
    if (refetchTrigger && planPath) refetch()
  }, [refetchTrigger, planPath, refetch])

  // The cached text of the same plan keeps the document on screen while a refetch runs
  const content = data ?? (cache?.isReady && cache.planPath === planPath ? cache.content : null)
  const title = useMemo(() => summarizePlan(content).title, [content])
  const toggleViewMode = useCallback(() => setViewMode((prev) => (prev === "rendered" ? "plaintext" : "rendered")), [])

  return (
    <div className="flex h-full min-w-0 flex-col bg-tl-background">
      <div className="flex h-8 flex-shrink-0 items-center gap-1 border-b border-hairline px-3">
        <span className="min-w-0 flex-1 truncate text-caption text-foreground">{planPath ? title : t("chatTools.planBody.title")}</span>
        {content && (
          <>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={toggleViewMode}
                  className="size-6 flex-shrink-0 rounded-sm p-0 text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground"
                  aria-label={viewMode === "rendered" ? t("chatTools.planBody.showSource") : t("chatTools.planBody.showRendered")}
                >
                  {viewMode === "rendered" ? <CodeIcon className="size-4" /> : <MarkdownIcon className="size-4" />}
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom" showArrow={false}>
                {viewMode === "rendered" ? t("chatTools.planBody.source") : t("chatTools.planBody.rendered")}
              </TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <div>
                  <CopyButton text={content} />
                </div>
              </TooltipTrigger>
              <TooltipContent side="bottom" showArrow={false}>
                {t("chatTools.planBody.copy")}
              </TooltipContent>
            </Tooltip>
          </>
        )}
        {mode === "plan" && onBuildPlan && (
          <Button size="sm" className="ml-1 h-6 flex-shrink-0 px-2 text-meta font-medium" onClick={onBuildPlan}>
            {t("chatTools.planBody.build")}
            <Kbd className="ml-1 text-primary-foreground/70">⌘↵</Kbd>
          </Button>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {!planPath ? (
          <div className="px-4 py-6 text-meta text-muted-foreground">
            {t("chatTools.planBody.empty")}
          </div>
        ) : isLoading && !content ? (
          <div role="status" aria-label={t("chatTools.planBody.loading")} className="flex flex-col gap-2 p-4">
            {["w-[60%]", "w-[95%]", "w-[88%]", "w-[92%]", "w-[45%]", "w-[90%]", "w-[70%]"].map((width, index) => (
              <Skeleton key={index} className={cn("h-4", width)} />
            ))}
          </div>
        ) : error && !content ? (
          <div className="px-4 py-6">
            <p className="text-caption text-foreground">{t("chatTools.planBody.loadFailed")}</p>
            <p className="mt-1 text-meta text-muted-foreground">{error.message || t("chatTools.planBody.unreadable")}</p>
          </div>
        ) : (
          <div className="allow-text-selection px-4 py-3" data-plan-path={planPath}>
            {viewMode === "rendered" ? (
              <ChatMarkdownRenderer content={content ?? ""} size="sm" />
            ) : (
              <pre className="whitespace-pre-wrap font-mono text-body text-foreground">{content ?? ""}</pre>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
