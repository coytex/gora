"use client"

import { useAtom } from "jotai"
import { memo, useEffect, useRef, useState } from "react"
import { toast } from "sonner"
import { Loader2 } from "../../icons/gora"
import { useT } from "../../lib/i18n"
import { trpc } from "../../lib/trpc"
import { Button } from "../../components/ui/button"
import { Switch } from "../../components/ui/switch"
import { ResultCard } from "./result-card"
import { QuestionCard } from "./question-card"
import { orderCards } from "./results-lib"
import { focusedResultCardAtom } from "./passport-atoms"
import { useResultActions } from "./use-result-actions"
import { useAutoApply } from "../work-projects/project-settings-hooks"

/**
 * «Результаты»: the cards of all the project's chats, newest first, each with its state. The owner comes back, scrolls
 * the cards and answers yes or no; the chats stay closed. A chat whose agent is still working shows as a live row.
 */
export const ResultsTab = memo(function ResultsTab({ chatId }: { chatId: string }) {
  const t = useT()
  const project = trpc.preview.project.useQuery({ chatId }, { retry: false, staleTime: Number.POSITIVE_INFINITY })
  const projectId = project.data?.projectId ?? null
  const list = trpc.results.list.useQuery({ projectId: projectId ?? "" }, { enabled: projectId !== null, retry: false, refetchInterval: 4_000 })
  const actions = useResultActions()
  const auto = useAutoApply(projectId)
  const autoApply = auto.on ?? list.data?.autoApply ?? false
  const cards = orderCards(list.data?.cards ?? [])
  const live = list.data?.live ?? []
  const questions = list.data?.questions ?? []
  const [focusId, setFocusId] = useAtom(focusedResultCardAtom)
  const [marked, setMarked] = useState<string | null>(null)
  const [askHide, setAskHide] = useState(false)
  const utils = trpc.useUtils()
  const hide = trpc.results.hideCards.useMutation()
  const waitingIds = cards.filter((card) => card.state === "waiting").map((card) => card.id)
  const hideOld = async () => {
    setAskHide(false)
    try {
      await hide.mutateAsync({ projectId: projectId ?? "", cardIds: waitingIds.slice(0, 200) })
      toast.success(t("chat.preview.results.hidden"))
    } catch {
      toast.error(t("chat.preview.results.hideFailed"))
    }
    void utils.results.list.invalidate({ projectId: projectId ?? "" })
  }
  const scroller = useRef<HTMLDivElement>(null)
  const hasFocused = focusId !== null && cards.some((card) => card.id === focusId)
  // The board's «Результат» link: scroll to that very card and mark it for a moment
  useEffect(() => {
    if (!focusId || !hasFocused) return
    const target = scroller.current?.querySelector<HTMLElement>(`[data-card-id="${CSS.escape(focusId)}"]`)
    target?.scrollIntoView({ block: "start" })
    setMarked(focusId)
    setFocusId(null)
    const timer = setTimeout(() => setMarked(null), 2_500)
    return () => clearTimeout(timer)
  }, [focusId, hasFocused, setFocusId])

  return (
    <div ref={scroller} className="flex h-full min-h-0 flex-col overflow-y-auto bg-tl-background p-3" data-testid="results-tab">
      <div className="flex flex-col gap-3">
        {projectId ? (
          <div className="flex min-w-0 items-start gap-2" data-testid="results-auto-apply">
            <div className="min-w-0 flex-1">
              <label htmlFor="results-auto-apply-switch" className="block text-body text-foreground">
                {t("chat.preview.results.autoApplyLabel")}
              </label>
              <p className="text-meta text-muted-foreground">{t("chat.preview.results.autoApplyHint")}</p>
            </div>
            <Switch id="results-auto-apply-switch" checked={autoApply} disabled={auto.busy} onCheckedChange={(on) => void auto.set(on)} />
            <Button variant="ghost" size="sm" className="h-6 px-2 text-meta" onClick={() => actions.openPassport(projectId)} data-testid="results-passport-link">
              {t("chat.preview.results.passport")}
            </Button>
          </div>
        ) : null}
        {questions.map((question) => (
          <QuestionCard key={question.id} question={question} onAnswer={(value) => void actions.answerQuestion(question, value)} onStub={() => void actions.stubQuestion(question)} />
        ))}
        {live.map((row) => (
          <div key={row.chatId} className="flex items-center gap-2 rounded-md border border-hairline px-3 py-2 text-meta text-muted-foreground" data-testid="result-live">
            <Loader2 className="h-3.5 w-3.5 flex-shrink-0 animate-spin" />
            <span className="min-w-0 truncate">
              {row.chatName || t("chat.preview.results.chatFallback")} · {t("chat.preview.results.live")}
            </span>
          </div>
        ))}
        {projectId && waitingIds.length > 0 ? (
          <div className="flex min-w-0 flex-wrap items-center justify-end gap-1" data-testid="results-hide-old">
            {askHide ? (
              <>
                <span className="min-w-0 flex-1 text-meta text-muted-foreground">{t("chat.preview.results.hideAsk", { count: waitingIds.length })}</span>
                <Button size="sm" className="h-6 px-2 text-meta" disabled={hide.isPending} onClick={() => void hideOld()} data-testid="results-hide-yes">
                  {t("chat.preview.results.hideYes")}
                </Button>
                <Button variant="ghost" size="sm" className="h-6 px-2 text-meta" onClick={() => setAskHide(false)}>
                  {t("chat.preview.results.hideNo")}
                </Button>
              </>
            ) : (
              <Button variant="ghost" size="sm" className="h-6 px-2 text-meta" onClick={() => setAskHide(true)} data-testid="results-hide-button">
                {t("chat.preview.results.hideOld")}
              </Button>
            )}
          </div>
        ) : null}
        {cards.map((card) => (
          <div key={card.id} data-card-id={card.id} className={marked === card.id ? "rounded-md ring-2 ring-primary/60" : undefined}>
          <ResultCard
            card={card}
            showChat
            busy={actions.busyId === card.id}
            conflict={!!actions.conflicts[card.id]}
            onAccept={() => void actions.accept(card)}
            onReject={() => void actions.reject(card)}
            onUndo={() => void actions.undo(card)}
            autoApply={autoApply}
            onRework={(text) => void actions.rework(card, text)}
            onAskResolve={() => void actions.askResolve(card)}
            onOpenChat={() => actions.openChat(card)}
            onResolve={(item, action, replacement) => void actions.resolve(card, item, action, replacement)}
            onOpenPassport={() => actions.openPassport(card.projectId)}
          />
          </div>
        ))}
        {list.isSuccess && cards.length === 0 && live.length === 0 && questions.length === 0 ? <p className="px-1 py-6 text-center text-meta text-muted-foreground">{t("chat.preview.results.empty")}</p> : null}
        {list.isLoading ? (
          <div className="flex justify-center py-6">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
          </div>
        ) : null}
      </div>
    </div>
  )
})
