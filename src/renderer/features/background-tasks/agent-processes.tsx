"use client"

import { toast } from "sonner"
import { CircleStop } from "../../icons/gora"
import { IconAction } from "../../components/ui/icon-action"
import { trpc } from "../../lib/trpc"
import { useT } from "../../lib/i18n"
import { useChatViewVisible } from "../agents/context/chat-view-visibility"

function ageLabel(startedAt: number, now: number, t: ReturnType<typeof useT>): string {
  const minutes = Math.max(0, Math.round((now - startedAt) / 60_000))
  if (minutes < 60) return t("shell.background.processes.minutes", { count: minutes })
  return t("shell.background.processes.hours", { count: Math.round(minutes / 60) })
}

/** Folder shown short: the last two segments. */
const shortPath = (path: string | null): string => (path ? path.split("/").filter(Boolean).slice(-2).join("/") : "")

/**
 * «Запущенные процессы»: what agents of this chat's project left running (dev servers, watchers, test runs), with
 * port, folder, owner chat, age, threads and a stop button. Hidden while there is nothing. The janitor stops them by
 * itself (Settings → Агенты); this is the manual way and the visibility.
 */
export function AgentProcessesSection({ chatId }: { chatId: string }) {
  const t = useT()
  const visible = useChatViewVisible()
  const utils = trpc.useUtils()
  const query = trpc.agentProcesses.list.useQuery({ chatId }, { enabled: visible, refetchInterval: 10_000, staleTime: 5_000, retry: false })
  const stop = trpc.agentProcesses.stop.useMutation({
    onSuccess: (result) => {
      if (!result.ok) toast.info(t("shell.background.processes.gone"))
      void utils.agentProcesses.list.invalidate()
    },
    onError: () => toast.error(t("shell.background.processes.stopFailed")),
  })
  const rows = (query.data?.processes ?? []).filter((row) => row.kind !== "service" || row.ports.length > 0)
  const previews = query.data?.previews ?? []
  const stopPreview = trpc.agentProcesses.stopPreview.useMutation({
    onSuccess: () => void utils.agentProcesses.list.invalidate(),
    onError: () => toast.error(t("shell.background.processes.stopFailed")),
  })
  if (rows.length === 0 && previews.length === 0) return null
  const now = query.data?.at ?? Date.now()
  return (
    <section className="mt-3 px-2" data-testid="agent-processes">
      <h3 className="mb-1 text-meta font-medium text-muted-foreground">{t("shell.background.processes.title", { count: rows.length + previews.length })}</h3>
      <ul className="flex flex-col gap-1">
        {previews.map((preview) => (
          <li key={preview.key} className="flex items-center gap-2 rounded-md px-2 py-1 hover:bg-muted/50" data-preview-key={preview.key}>
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm">{t("shell.background.processes.preview")} · {preview.name}</div>
              <div className="truncate text-meta text-muted-foreground">
                {[
                  preview.port ? t("shell.background.processes.port", { port: String(preview.port) }) : null,
                  preview.chatId === chatId ? t("shell.background.processes.thisChat") : preview.chatId ? t("shell.background.processes.otherChat") : t("shell.background.processes.noChat"),
                  preview.startedAt ? ageLabel(preview.startedAt, now, t) : null,
                  preview.viewerActive ? t("shell.background.processes.inUse") : t("shell.background.processes.idleFor", { count: Math.round(preview.idleMs / 60_000) }),
                ].filter(Boolean).join(" · ")}
              </div>
            </div>
            <IconAction label={t("shell.background.processes.stop")} size="sm" danger disabled={stopPreview.isPending} onClick={() => stopPreview.mutate({ key: preview.key })}>
              <CircleStop />
            </IconAction>
          </li>
        ))}
        {rows.map((row) => {
          const stoppable = row.kind !== "service" && !row.managed
          return (
            <li key={row.pgid} className="flex items-center gap-2 rounded-md px-2 py-1 hover:bg-muted/50" data-pgid={row.pgid}>
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm" title={row.command}>{row.command}</div>
                <div className="truncate text-meta text-muted-foreground">
                  {[
                    row.ports.length ? t("shell.background.processes.port", { port: row.ports.join(", ") }) : null,
                    shortPath(row.cwd),
                    row.chatId === chatId ? t("shell.background.processes.thisChat") : row.chatId ? t("shell.background.processes.otherChat") : t("shell.background.processes.noChat"),
                    ageLabel(row.startedAt, now, t),
                    t("shell.background.processes.threads", { count: row.threads }),
                    row.managed ? t("shell.background.processes.managed") : null,
                  ].filter(Boolean).join(" · ")}
                </div>
              </div>
              {stoppable && (
                <IconAction label={t("shell.background.processes.stop")} size="sm" danger disabled={stop.isPending} onClick={() => stop.mutate({ pgid: row.pgid })}>
                  <CircleStop />
                </IconAction>
              )}
            </li>
          )
        })}
      </ul>
    </section>
  )
}
