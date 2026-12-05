"use client"

import { useSetAtom } from "jotai"
import { toast } from "sonner"
import { Button } from "../../../components/ui/button"
import { useConfirm } from "../../../components/ui/confirm-dialog"
import { Loader2 } from "../../../icons/gora"
import { useT } from "../../../lib/i18n"
import { cn } from "../../../lib/utils"
import { PreviewResultPopover, resultHasMore, useOpenResultCard } from "../../results/preview-result-panel"
import { pendingConflictResolutionMessageAtom } from "../atoms"
import { useAgentSubChatStore } from "../stores/sub-chat-store"
import { applyErrorLine } from "../../results/results-lib"
import { canAccept, decisionRowVisible, versionLabel } from "./preview-version-lib"
import type { PreviewVersionHandle } from "./use-preview-version"

interface PreviewVersionBarProps {
  chatId: string
  version: PreviewVersionHandle
  /** The agent is still working in this chat's copy */
  working: boolean
  compare: boolean
  onToggleCompare: () => void
  className?: string
}

/**
 * The one decision row over the preview, 32 px and a single line, there only when there is something to decide or to warn
 * about (`decisionRowVisible`). Left: the label («Версия из этого чата · +7 −1»), which truncates. Then «Было / Стало»
 * and, when the result card says more, «Что изменилось» (a popover over the page). Right: «Отклонить» and «Принять в
 * сайт». A conflict, a rejected version and an agent still working keep their words and actions in the same row. No git
 * words anywhere.
 */
export function PreviewVersionBar({ chatId, version, working, compare, onToggleCompare, className }: PreviewVersionBarProps) {
  const t = useT()
  const confirm = useConfirm()
  const setConflictMessage = useSetAtom(pendingConflictResolutionMessageAtom)
  const card = useOpenResultCard(chatId)
  const status = version.status
  if (!status) return null
  if (!decisionRowVisible(status, { working, conflict: !!version.conflict })) return null
  const label = versionLabel(status)
  // «Версия из этого чата · +25 −3»: the words truncate, the counts after « · » stay whole
  const text = t(label.key, label.params)
  const cut = text.lastIndexOf(" · ")
  const words = cut > 0 ? text.slice(0, cut + 3) : text
  const counts = cut > 0 ? text.slice(cut + 3) : ""
  const own = status.hasCopy
  const busy = working && own

  const askAgent = () => {
    const subChatId = useAgentSubChatStore.getState().activeSubChatId
    if (!subChatId) {
      toast.error(t("chat.active.noActiveChat"))
      return
    }
    setConflictMessage({ message: t("chat.preview.version.resolveMessage", { branch: status.mainBranch ?? "main" }), subChatId })
  }
  const rejectAsk = async () => {
    const ok = await confirm({
      title: t("chat.preview.version.rejectTitle"),
      description: t("chat.preview.version.rejectBody"),
      confirmText: t("chat.preview.version.reject"),
      destructive: false,
    })
    if (ok) version.reject()
  }
  const accepting = canAccept(status) && !version.conflict
  const auto = !!status.autoApply
  const errorLine = status.applyError ? applyErrorLine(status.applyError) : null
  const errorText = errorLine ? t(errorLine.key, errorLine.params) + (errorLine.agentAsked ? t("chat.preview.results.applyAgentAsked") : "") : ""
  const errorTone = status.applyError?.code === "main-dirty" ? "text-muted-foreground" : "text-foreground"

  return (
    <div className={cn("relative flex h-8 min-w-0 flex-shrink-0 items-center gap-1 border-b border-hairline px-2", className)} data-testid="preview-version-bar">
      {version.conflict ? (
        <span className="min-w-0 flex-1 truncate text-meta text-destructive" role="alert" title={t("chat.preview.version.conflict")}>
          {t("chat.preview.version.conflict")}
        </span>
      ) : errorLine ? (
        <span className={cn("min-w-0 flex-1 truncate text-meta", errorTone)} role="alert" title={errorText} data-testid="preview-apply-error">
          {errorText}
        </span>
      ) : (
        <span className="flex min-w-0 flex-1 items-center gap-1.5 text-meta text-foreground" title={[t("chat.preview.version.labelTitle"), t(label.key, label.params), label.behind ? t("chat.preview.version.behind") : ""].filter(Boolean).join(" ")}>
          <span className="min-w-0 truncate">{words}</span>
          {counts ? <span className="flex-shrink-0 whitespace-nowrap tabular-nums">{counts}</span> : null}
          {label.behind ? <span className="min-w-0 truncate text-muted-foreground">{t("chat.preview.version.behind")}</span> : null}
          {busy ? (
            <span className="flex flex-shrink-0 items-center gap-1 text-muted-foreground">
              <Loader2 className="h-3 w-3 animate-spin" aria-hidden />
              {t("chat.preview.version.working")}
            </span>
          ) : null}
        </span>
      )}
      {own && status.state !== "accepted" ? (
        <Button variant="ghost" size="sm" className={cn("h-6 flex-shrink-0 px-1.5 text-meta", compare && "bg-accent")} onClick={onToggleCompare} aria-pressed={compare} title={t("chat.preview.version.compareHint")}>
          {t("chat.preview.version.compare")}
        </Button>
      ) : null}
      {card && resultHasMore(card) ? <PreviewResultPopover card={card} autoApply={auto} /> : null}
      {status.state === "rejected" ? (
        <Button variant="ghost" size="sm" className="h-6 flex-shrink-0 px-1.5 text-meta" disabled={version.pending} onClick={version.reopen}>
          {t("chat.preview.version.reopen")}
        </Button>
      ) : null}
      {version.conflict || status.applyError?.code === "conflict" ? (
        <>
          <Button variant="outline" size="sm" className="h-6 flex-shrink-0 px-1.5 text-meta" onClick={askAgent}>
            {t("chat.preview.version.askAgent")}
          </Button>
          {auto ? null : <Button variant="ghost" size="sm" className="h-6 flex-shrink-0 px-1.5 text-meta" disabled={version.pending} onClick={() => void rejectAsk()}>
            {t("chat.preview.version.reject")}
          </Button>}
        </>
      ) : null}
      {accepting ? (
        <>
          <Button variant="ghost" size="sm" className="h-6 flex-shrink-0 px-1.5 text-meta" disabled={version.pending} onClick={() => void rejectAsk()}>
            {t("chat.preview.version.reject")}
          </Button>
          <Button size="sm" className="h-6 flex-shrink-0 px-1.5 text-meta" disabled={version.pending} onClick={version.accept}>
            {version.pending ? <Loader2 className="mr-1 h-3 w-3 animate-spin" /> : null}
            {t("chat.preview.version.accept")}
          </Button>
        </>
      ) : null}
      {busy ? (
        <div className="pointer-events-none absolute -bottom-px left-0 right-0 h-[2px] overflow-hidden" aria-hidden>
          <div className="h-full w-1/3 bg-primary/70 animate-[preview-progress_1.1s_ease-in-out_infinite]" />
        </div>
      ) : null}
    </div>
  )
}
