"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { toast } from "sonner"
import { useLocale } from "../../lib/i18n"
import { trpc, trpcClient } from "../../lib/trpc"
import type { PreviewRunnerStatus } from "../../../shared/preview-runner"
import { runnerRefetchInterval, type PollBackoff } from "./poll-interval"

export interface PreviewRunnerHandle {
  /** null until the first answer, and when the server has no runner for this caller (a role without the projects area). */
  status: PreviewRunnerStatus | null
  pending: boolean
  start: () => void
  stop: () => void
  restart: () => void
  askAi: () => void
  /** The running preview's log lines (fetched while the log is open). */
  logLines: string[]
  logOpen: boolean
  toggleLog: () => void
}

/**
 * The chat's preview runner: status polling (fast while starting) and the button actions. A chat with its own copy of
 * the project runs that copy's dev server; `main` asks for the project's main site instead (the preview's «сравнить»).
 */
export function usePreviewRunner(chatId: string, enabled = true, main = false): PreviewRunnerHandle {
  const utils = trpc.useUtils()
  const locale = useLocale()
  const [logOpen, setLogOpen] = useState(false)
  const backoff = useRef<PollBackoff>({ seen: 0, count: 0 })
  // One id per open pane: the server tells who looks at a preview, and this pane's release is its own
  const [viewerId] = useState(() => `v-${Math.random().toString(36).slice(2, 12)}`)
  const scope = main ? { main: true as const } : {}
  const statusQuery = trpc.preview.runnerStatus.useQuery(
    { chatId, viewing: true, viewerId, ...scope },
    {
      enabled,
      retry: false,
      // Quiet polls (the same idle or running state again) back off; a busy start polls fast.
      refetchInterval: (query) => runnerRefetchInterval(backoff.current, query.state),
    },
  )
  // The pane goes away, hides or turns to another chat: let go of the preview, so it idles out instead of waiting on a ghost
  useEffect(() => {
    if (!enabled) return
    return () => {
      void trpcClient.preview.runnerRelease.mutate({ chatId, viewerId, ...(main ? { main: true as const } : {}) }).catch(() => undefined)
    }
  }, [enabled, chatId, main, viewerId])
  const status = statusQuery.data ?? null
  const logQuery = trpc.preview.runnerLogs.useQuery(
    { chatId, lines: 200, ...scope },
    { enabled: enabled && logOpen && !!status, retry: false, refetchInterval: logOpen ? 1_500 : false },
  )

  const accept = useCallback(
    (next: PreviewRunnerStatus) => {
      utils.preview.runnerStatus.setData({ chatId, viewing: true, viewerId, ...scope }, next)
    },
    [utils, chatId, main, viewerId],
  )
  const onError = (error: { message: string }) => toast.error(error.message)
  const startMutation = trpc.preview.runnerStart.useMutation({ onSuccess: accept, onError })
  const stopMutation = trpc.preview.runnerStop.useMutation({ onSuccess: accept, onError })
  const restartMutation = trpc.preview.runnerRestart.useMutation({ onSuccess: accept, onError })
  const askMutation = trpc.preview.runnerAskAi.useMutation({ onSuccess: accept, onError })

  return {
    status,
    pending: startMutation.isPending || stopMutation.isPending || restartMutation.isPending || askMutation.isPending,
    // The panel says, before the first press, that a start runs the project's own code: pressing it is the confirmation.
    start: () => startMutation.mutate({ chatId, trust: true, locale, ...scope }),
    stop: () => stopMutation.mutate({ chatId, ...scope }),
    restart: () => restartMutation.mutate({ chatId, locale, ...scope }),
    askAi: () => askMutation.mutate({ chatId, locale, ...scope }),
    logLines: logQuery.data?.lines ?? status?.logTail ?? [],
    logOpen,
    toggleLog: () => setLogOpen((open) => !open),
  }
}
