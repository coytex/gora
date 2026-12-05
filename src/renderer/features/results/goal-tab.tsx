"use client"

import { memo, useEffect, useState } from "react"
import { toast } from "sonner"
import type { GoalBoardView, GoalItemState, GoalItemView } from "../../../shared/goal-board"
import { Button } from "../../components/ui/button"
import { Loader2 } from "../../icons/gora"
import { appStore } from "../../lib/jotai-store"
import { useT } from "../../lib/i18n"
import { trpc } from "../../lib/trpc"
import { dockDispatchAtom } from "../dock/dock-atoms"
import { forceFreshCodexSession } from "../agents/lib/transports/acp-chat-transport"
import { forceFreshAcpEngineSession } from "../agents/lib/transports/acp-engine-transport"
import { focusedResultCardAtom } from "./passport-atoms"
import { openChatOf, sendMessageToChat } from "./use-result-actions"

const STATE_DOT: Record<GoalItemState, string> = {
  waiting: "bg-muted-foreground/50",
  working: "bg-primary",
  you: "bg-amber-500",
  done: "bg-emerald-500",
}

/** «Готово 6 из 9 · ждут вас 2 решения»: one line for the whole board. */
export function GoalStatusLine({ board }: { board: GoalBoardView }) {
  const t = useT()
  const parts = [t("chat.goal.status.done", { done: board.done, total: board.total })]
  if (board.needYou > 0) parts.push(t("chat.goal.status.needYou", { count: board.needYou }))
  else if (board.done === board.total && board.total > 0) parts.push(t("chat.goal.status.allDone"))
  else if (board.working > 0) parts.push(t("chat.goal.status.working", { count: board.working }))
  return (
    <p className="text-body font-medium text-foreground" data-testid="goal-status">
      {parts.join(" · ")}
    </p>
  )
}

function ItemRow({ item }: { item: GoalItemView }) {
  const t = useT()
  return (
    <li className="flex min-w-0 flex-col gap-1 rounded-md border border-hairline px-3 py-2" data-testid="goal-item" data-state={item.state}>
      <div className="flex min-w-0 items-start gap-2">
        <span className={`mt-1.5 h-2 w-2 flex-shrink-0 rounded-full ${STATE_DOT[item.state]}`} />
        <p className="min-w-0 flex-1 break-words text-body font-medium text-foreground">{item.title}</p>
        <span className="flex-shrink-0 text-meta text-muted-foreground">{t(`chat.goal.state.${item.state}`)}</span>
      </div>
      <p className="break-words pl-4 text-meta text-muted-foreground">{item.why}</p>
      {item.problem ? <p className="pl-4 text-meta text-foreground">{t("chat.goal.problem")}</p> : null}
      {item.waitsFor.length > 0 && item.state === "waiting" ? <p className="break-words pl-4 text-meta text-muted-foreground">{t("chat.goal.waitsFor", { names: item.waitsFor.join(", ") })}</p> : null}
      {item.chatId ? (
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 pl-4 text-meta">
          <button type="button" className="min-w-0 max-w-full truncate text-left text-muted-foreground hover:text-foreground" onClick={() => openChatOf(item.chatId!)} data-testid="goal-item-chat">
            {t("chat.goal.doing", { name: item.chatName || t("chat.preview.results.chatFallback") })}
          </button>
          {item.cardId ? (
            <button type="button" className="text-primary hover:underline" onClick={() => {
                appStore.set(focusedResultCardAtom, item.cardId)
                appStore.set(dockDispatchAtom, { type: "open", tab: "results" })
              }}
              data-testid="goal-item-result">
              {t("chat.goal.result")}
            </button>
          ) : null}
        </div>
      ) : null}
    </li>
  )
}

function Questionnaire({ board, projectId, onSaved }: { board: GoalBoardView; projectId: string; onSaved: () => void }) {
  const t = useT()
  const answer = trpc.goalBoard.answer.useMutation()
  const [values, setValues] = useState<Record<string, string>>({})
  const open = board.questions.filter((q) => !q.answer)
  if (open.length === 0) return null
  const filled = open.some((q) => (values[q.id] ?? "").trim() !== "")
  return (
    <form
      className="flex min-w-0 flex-col gap-2 rounded-md border border-primary/40 bg-background p-3"
      data-testid="goal-questions"
      onSubmit={(event) => {
        event.preventDefault()
        if (!filled) return
        void answer
          .mutateAsync({ projectId, answers: values })
          .then(() => {
            setValues({})
            onSaved()
            toast.success(t("chat.goal.questionsSaved"))
          })
          .catch((error) => toast.error(error instanceof Error ? error.message : String(error)))
      }}
    >
      <p className="text-body font-medium text-foreground">{t("chat.goal.questionsTitle")}</p>
      {open.map((question) => (
        <label key={question.id} className="flex min-w-0 flex-col gap-0.5">
          <span className="break-words text-meta text-foreground">{question.label}</span>
          {question.hint ? <span className="break-words text-meta text-muted-foreground">{question.hint}</span> : null}
          <input
            value={values[question.id] ?? ""}
            onChange={(event) => setValues((prev) => ({ ...prev, [question.id]: event.target.value }))}
            className="h-7 min-w-0 rounded-md border border-input bg-background px-2 text-body outline-none focus:border-primary"
            data-testid="goal-question-input"
          />
        </label>
      ))}
      <div>
        <Button type="submit" size="sm" className="h-7 px-3 text-meta" disabled={!filled || answer.isPending} data-testid="goal-answer">
          {t("chat.goal.answer")}
        </Button>
      </div>
    </form>
  )
}

/**
 * «Цель»: the owner states a goal in one field; the main chat's agent inspects the site and puts concrete things to do
 * on this board, asks the missing facts in one questionnaire, and «Запустить всё» starts the items as project tasks.
 * The status line on top counts what is done and what waits for the owner.
 */
/**
 * The inspection starts the main chat's agent on a new engine session: an agent keeps the tool list its session was
 * opened with, so a session older than the board would not have `goal_board`.
 */
function freshSession(subChatId: string): void {
  forceFreshAcpEngineSession(subChatId)
  forceFreshCodexSession(subChatId)
}

export const GoalTab = memo(function GoalTab({ chatId }: { chatId: string }) {
  const t = useT()
  const utils = trpc.useUtils()
  const project = trpc.preview.project.useQuery({ chatId }, { retry: false, staleTime: Number.POSITIVE_INFINITY })
  const projectId = project.data?.projectId ?? null
  const query = trpc.goalBoard.get.useQuery({ projectId: projectId ?? "" }, { enabled: projectId !== null, retry: false, refetchInterval: 3_000 })
  const board = query.data
  const start = trpc.goalBoard.start.useMutation()
  const recheck = trpc.goalBoard.recheck.useMutation()
  const launch = trpc.goalBoard.launch.useMutation()
  const [draft, setDraft] = useState("")
  const [editing, setEditing] = useState(false)
  const refresh = () => void utils.goalBoard.get.invalidate()
  useEffect(() => {
    if (board && board.goal && draft === "") setDraft(board.goal)
  }, [board, draft])

  if (!projectId || !board) {
    return <div className="flex h-full items-center justify-center bg-tl-background">{query.isLoading || project.isLoading ? <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /> : null}</div>
  }

  const showForm = board.phase === "none" || editing
  const send = async (kind: "start" | "recheck") => {
    try {
      if (kind === "start") {
        const goal = draft.trim()
        if (!goal) return
        const result = await start.mutateAsync({ projectId, goal })
        setEditing(false)
        freshSession(result.subChatId)
        await sendMessageToChat(result.chatId, t("chat.goal.inspectPrompt", { goal }))
      } else {
        const result = await recheck.mutateAsync({ projectId })
        freshSession(result.subChatId)
        await sendMessageToChat(result.chatId, t("chat.goal.recheckPrompt", { goal: result.goal }))
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    } finally {
      refresh()
    }
  }
  const runAll = async () => {
    try {
      const result = await launch.mutateAsync({ projectId })
      if (!result.ok) toast.error(t("chat.goal.launchFailed"))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    } finally {
      refresh()
      void utils.results.list.invalidate()
    }
  }
  const everythingDone = board.total > 0 && board.done === board.total

  return (
    <div className="flex h-full min-h-0 flex-col overflow-y-auto bg-tl-background p-3" data-testid="goal-tab">
      <div className="flex min-w-0 flex-col gap-3">
        {board.total > 0 ? <GoalStatusLine board={board} /> : null}

        {showForm ? (
          <div className="flex min-w-0 flex-col gap-2">
            <textarea
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              rows={3}
              placeholder={t("chat.goal.placeholder")}
              className="min-w-0 resize-none rounded-md border border-input bg-background px-2 py-1.5 text-body outline-none focus:border-primary"
              data-testid="goal-input"
            />
            <div className="flex items-center gap-2">
              <Button size="sm" className="h-7 px-3 text-meta" disabled={draft.trim() === "" || start.isPending} onClick={() => void send("start")} data-testid="goal-start">
                {t("chat.goal.start")}
              </Button>
              {editing ? (
                <Button variant="ghost" size="sm" className="h-7 px-2 text-meta" onClick={() => setEditing(false)}>
                  {t("chat.goal.cancel")}
                </Button>
              ) : null}
            </div>
            {board.phase === "none" ? <p className="text-meta text-muted-foreground">{t("chat.goal.intro")}</p> : null}
          </div>
        ) : (
          <div className="flex min-w-0 items-start gap-2">
            <p className="min-w-0 flex-1 break-words text-meta text-muted-foreground" data-testid="goal-text">
              {board.goal}
            </p>
            <Button variant="ghost" size="sm" className="h-6 flex-shrink-0 px-2 text-meta" onClick={() => setEditing(true)} data-testid="goal-edit">
              {t("chat.goal.edit")}
            </Button>
          </div>
        )}

        {board.phase === "inspecting" ? (
          <div className="flex min-w-0 items-center gap-2 rounded-md border border-hairline px-3 py-2 text-meta text-muted-foreground" data-testid="goal-inspecting">
            <Loader2 className="h-3.5 w-3.5 flex-shrink-0 animate-spin" />
            <span className="min-w-0 flex-1">{t("chat.goal.inspecting")}</span>
            {board.chatId ? (
              <button type="button" className="flex-shrink-0 text-primary hover:underline" onClick={() => openChatOf(board.chatId!)}>
                {t("chat.goal.openChat")}
              </button>
            ) : null}
          </div>
        ) : null}

        <Questionnaire board={board} projectId={projectId} onSaved={refresh} />

        {board.items.length > 0 ? (
          <ul className="flex min-w-0 flex-col gap-2">
            {board.items.map((item) => (
              <ItemRow key={item.id} item={item} />
            ))}
          </ul>
        ) : null}

        {board.startable > 0 ? (
          <div className="flex min-w-0 flex-col gap-1">
            <div>
              <Button size="sm" className="h-7 px-3 text-meta" disabled={launch.isPending} onClick={() => void runAll()} data-testid="goal-launch">
                {launch.isPending ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : null}
                {t("chat.goal.launch")}
              </Button>
            </div>
            {!board.answered ? <p className="text-meta text-muted-foreground">{t("chat.goal.launchUnanswered")}</p> : null}
          </div>
        ) : null}

        {board.phase === "clear" ? (
          <p className="rounded-md border border-hairline px-3 py-2 text-body text-foreground" data-testid="goal-clear">
            {t("chat.goal.clear")}
          </p>
        ) : null}

        {(everythingDone || (board.phase === "ready" && board.total === 0 && board.goal !== "")) && board.phase !== "clear" && board.phase !== "inspecting" && board.startable === 0 ? (
          <div>
            <Button variant="outline" size="sm" className="h-7 px-3 text-meta" disabled={recheck.isPending} onClick={() => void send("recheck")} data-testid="goal-recheck">
              {t("chat.goal.recheck")}
            </Button>
          </div>
        ) : null}
      </div>
    </div>
  )
})
