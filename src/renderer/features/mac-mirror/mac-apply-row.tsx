"use client"

import { toast } from "sonner"
import type { MacApplyView } from "../../../shared/mac-mirror"
import { Button } from "../../components/ui/button"
import { useConfirm } from "../../components/ui/confirm-dialog"
import { Loader2 } from "../../icons/gora"
import { useT } from "../../lib/i18n"
import { trpc } from "../../lib/trpc"
import { cn } from "../../lib/utils"
import { applyHeadline, conflictLine, refusedKey, waitingAction } from "./mac-mirror-lib"
import { useMirrorProject } from "./use-mirror-projects"

const OPEN_STATES = new Set(["applying", "waiting", "conflict"])

/** «На Mac»: where the finished work of a chat stands on its way back to the Mac (nothing for a chat of another project). */
export function MacApplyRow({ chatId, projectId, className }: { chatId: string; projectId: string; className?: string }) {
  const mirror = useMirrorProject(projectId)
  const query = trpc.macMirror.applyForChat.useQuery(
    { chatId },
    { enabled: !!mirror, retry: false, refetchInterval: (q) => (q.state.data && OPEN_STATES.has(q.state.data.state) ? 4_000 : false) },
  )
  if (!mirror || !query.data) return null
  return <MacApplyPanel view={query.data} className={className} />
}

export function MacApplyPanel({ view, className }: { view: MacApplyView; className?: string }) {
  const t = useT()
  const utils = trpc.useUtils()
  const confirm = useConfirm()
  const resolve = trpc.macMirror.resolve.useMutation()
  const undo = trpc.macMirror.undo.useMutation()
  const retry = trpc.macMirror.retry.useMutation()
  const access = trpc.macMirror.requestAccess.useMutation()
  const busy = resolve.isPending || undo.isPending || retry.isPending || access.isPending
  const head = applyHeadline(view)
  const refresh = () => {
    void utils.macMirror.applyForChat.invalidate()
    void utils.macMirror.applies.invalidate()
    void utils.macMirror.projects.invalidate()
  }
  const run = async (work: () => Promise<unknown>) => {
    try {
      await work()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    } finally {
      refresh()
    }
  }
  const onUndo = async () => {
    const ok = await confirm({ title: t("chat.macMirror.apply.undoTitle"), description: t("chat.macMirror.apply.undoBody"), confirmText: t("chat.macMirror.apply.undo"), destructive: false })
    if (!ok) return
    await run(async () => {
      const result = await undo.mutateAsync({ projectId: view.projectId, sessionId: view.id })
      if (result.reason === "mac-outdated") toast.error(t("chat.macMirror.apply.macOutdated"))
      else if (result.waiting) toast.error(t("chat.macMirror.apply.undoWaiting"))
      else if (result.refused.length > 0) toast.message(t("chat.macMirror.apply.undoPartial", { count: result.refused.length }))
      else if (result.ok) toast.success(t("chat.macMirror.apply.undoneToast", { count: result.restored }))
      else toast.error(t("chat.macMirror.apply.undoFailed"))
    })
  }
  const action = view.state === "waiting" ? waitingAction(view.waitReason) : view.state === "failed" && view.message === "incomplete" ? "retry" : null
  return (
    <div className={cn("flex min-w-0 flex-col gap-1 text-meta", className)} data-testid="mac-apply-row" data-state={view.state}>
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        {view.state === "applying" ? <Loader2 className="h-3 w-3 animate-spin text-muted-foreground" /> : null}
        <span className={cn("min-w-0", head.tone === "alert" ? "text-foreground" : head.tone === "normal" ? "text-foreground" : "text-muted-foreground")} data-testid="mac-apply-headline">
          {t(head.key, head.params)}
        </span>
        {action === "grant" ? (
          <Button variant="outline" size="sm" className="h-6 px-2 text-meta" disabled={busy} data-testid="mac-apply-grant" onClick={() => void run(async () => { await access.mutateAsync({ projectId: view.projectId }); toast.message(t("chat.macMirror.apply.accessAsked")) })}>
            {t("chat.macMirror.apply.grant")}
          </Button>
        ) : null}
        {action === "retry" ? (
          <Button variant="ghost" size="sm" className="h-6 px-2 text-meta" disabled={busy} data-testid="mac-apply-retry" onClick={() => void run(() => retry.mutateAsync({ projectId: view.projectId }))}>
            {t("chat.macMirror.apply.retry")}
          </Button>
        ) : null}
        {view.undoable ? (
          <Button variant="ghost" size="sm" className="h-6 px-2 text-meta text-muted-foreground" disabled={busy} data-testid="mac-apply-undo" onClick={() => void onUndo()}>
            {t("chat.macMirror.apply.undo")}
          </Button>
        ) : null}
      </div>
      {view.conflicts.map((conflict) => {
        const line = conflictLine(conflict)
        return (
          <div key={conflict.path} className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1" data-testid="mac-apply-conflict">
            <span className="min-w-0 flex-1 basis-40 truncate text-foreground" title={conflict.path}>{t(line.key, line.params)}</span>
            <Button variant="outline" size="sm" className="h-6 px-2 text-meta" disabled={busy} data-testid="mac-apply-keep" onClick={() => void run(() => resolve.mutateAsync({ projectId: view.projectId, sessionId: view.id, path: conflict.path, choice: "keep-mac" }))}>
              {t("chat.macMirror.apply.keepMac")}
            </Button>
            <Button variant="outline" size="sm" className="h-6 px-2 text-meta" disabled={busy} data-testid="mac-apply-use-agent" onClick={() => void run(() => resolve.mutateAsync({ projectId: view.projectId, sessionId: view.id, path: conflict.path, choice: "use-agent" }))}>
              {t("chat.macMirror.apply.useAgent")}
            </Button>
          </div>
        )
      })}
      {view.refused.length > 0 ? (
        <span className="truncate text-muted-foreground" title={view.refused.map((r) => `${r.path} (${t(refusedKey(r.reason))})`).join("\n")} data-testid="mac-apply-refused">
          {t("chat.macMirror.apply.refused", { count: view.refused.length })}
        </span>
      ) : null}
      {view.modeLost.length > 0 ? (
        <span className="truncate text-muted-foreground" title={view.modeLost.join("\n")} data-testid="mac-apply-modelost">
          {t("chat.macMirror.apply.modeLost", { count: view.modeLost.length })}
        </span>
      ) : null}
    </div>
  )
}
