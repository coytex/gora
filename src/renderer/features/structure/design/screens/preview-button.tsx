"use client"

import { useSetAtom } from "jotai"
import { toast } from "sonner"
import { Eye, Loader2, Play } from "../../../../icons/gora"
import { useLocale, useT } from "../../../../lib/i18n"
import { trpc } from "../../../../lib/trpc"
import { PREVIEW_RUNNER_BUSY_PHASES, type PreviewRunnerStatus } from "../../../../../shared/preview-runner"
import { localPreviewUrlAtomFamily } from "../../../agents/atoms"
import { useDock } from "../../../dock/use-dock"
import { routeHasParams, screenPreviewUrl } from "./preview-open"

type Situation = "ready" | "starting" | "failed" | "nothing" | "stopped"

export function situationOf(status: PreviewRunnerStatus | null | undefined): Situation {
  if (!status) return "stopped"
  if (status.phase === "running" && status.url) return "ready"
  if (PREVIEW_RUNNER_BUSY_PHASES.includes(status.phase)) return "starting"
  if (status.phase === "failed") return "failed"
  if (status.phase === "nothing") return "nothing"
  return "stopped"
}

/**
 * «Показать в превью»: opens the screen's route in the chat's Preview tab. It uses the dock's own mechanism (the per-chat address
 * the Preview tab starts from, then the tab is opened). With no running preview it does not fail: it says what the preview
 * is doing and offers «Запустить превью» (the runner's own start, the same button the Preview tab has), and the button
 * to show the screen appears as soon as the preview runs.
 */
export function PreviewButton({ chatId, route }: { chatId: string | null; route: string }) {
  const t = useT()
  const locale = useLocale()
  const setUrl = useSetAtom(localPreviewUrlAtomFamily(chatId ?? ""))
  const { openPanel } = useDock({ chatId })
  const utils = trpc.useUtils()
  // a plain look at the runner: it does not mark the preview as watched, so it never keeps it alive
  const status = trpc.preview.runnerStatus.useQuery({ chatId: chatId ?? "" }, {
    enabled: chatId !== null, retry: false,
    refetchInterval: (query) => (query.state.data && PREVIEW_RUNNER_BUSY_PHASES.includes(query.state.data.phase) ? 2_000 : 15_000),
  })
  const start = trpc.preview.runnerStart.useMutation({
    onSuccess: (next) => { utils.preview.runnerStatus.setData({ chatId: chatId ?? "" }, next as PreviewRunnerStatus) },
    onError: (error) => toast.error(error.message),
  })
  if (chatId === null) {
    return <p className="text-meta text-muted-foreground" data-testid="screen-preview-nochat">{t("structure.designScreens.preview.noChat")}</p>
  }
  const situation = start.isPending ? "starting" : situationOf(status.data)
  const url = screenPreviewUrl(status.data?.url, route)
  const show = () => {
    if (!url) return
    setUrl(url)
    openPanel("preview")
  }
  const launch = () => start.mutate({ chatId, trust: true, locale })
  const button = "flex h-7 flex-shrink-0 items-center gap-1.5 rounded-md bg-foreground/[0.08] px-2.5 text-meta text-foreground hover:bg-foreground/[0.12] disabled:pointer-events-none disabled:opacity-50"
  return (
    <div className="flex min-w-0 flex-col gap-1" data-testid="screen-preview" data-situation={situation}>
      {situation === "ready" && url ? (
        <button type="button" onClick={show} className={button} title={url} data-testid="screen-preview-show">
          <Eye className="h-3.5 w-3.5" />
          {t("structure.designScreens.preview.show")}
        </button>
      ) : situation === "starting" ? (
        <p className="flex items-center gap-1.5 text-meta text-muted-foreground" data-testid="screen-preview-starting"><Loader2 className="h-3.5 w-3.5 animate-spin" />{t("structure.designScreens.preview.starting")}</p>
      ) : (
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <p className="min-w-0 flex-1 basis-40 text-meta text-muted-foreground" data-testid="screen-preview-state">{t(`structure.designScreens.preview.${situation}`)}</p>
          {situation !== "nothing" ? (
            <button type="button" onClick={launch} disabled={start.isPending} className={button} data-testid="screen-preview-start">
              <Play className="h-3.5 w-3.5" />
              {t(situation === "failed" ? "structure.designScreens.preview.retry" : "structure.designScreens.preview.start")}
            </button>
          ) : null}
        </div>
      )}
      {situation === "ready" && routeHasParams(route) ? <p className="text-[10.5px] text-muted-foreground" data-testid="screen-preview-params">{t("structure.designScreens.preview.params")}</p> : null}
    </div>
  )
}
