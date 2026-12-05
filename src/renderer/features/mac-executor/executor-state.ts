import { useEffect, useState } from "react"
import type { ExecutorLocalState, ExecutorStandingView, MacExecutorBridge } from "../../../shared/executor-protocol/local-api"
import { translate, useT } from "../../lib/i18n"

declare global { interface Window { macExecutor?: MacExecutorBridge } }

/**
 * The Mac executor's state in the renderer, and the few words every surface says about it. Kept apart from the
 * settings pages and dialogs so the status bar can show it without loading them.
 */
const EMPTY: ExecutorLocalState = { enabled: false, connection: "stopped", grants: [], requests: [], handoffs: [] }
export function useExecutor() {
  const t = useT()
  const [state, setState] = useState<ExecutorLocalState>(EMPTY), [error, setError] = useState<string>()
  const api = window.macExecutor
  useEffect(() => { if (!api) return; let live = true; void api.getState().then(s => { if (live) setState(s) }).catch(() => setError(t("macDock.macExecutor.unavailable"))); const unsubscribe = api.onState(setState); return () => { live = false; unsubscribe() } }, [api, t])
  return { state, api, error, setError }
}
export function formatLeft(ms: number): string {
  const minutes = Math.max(1, Math.ceil(ms / 60000))
  if (minutes < 60) return translate("macDock.macExecutor.minutes", { minutes })
  const hours = Math.floor(minutes / 60), rest = minutes % 60
  return rest && hours < 10 ? translate("macDock.macExecutor.hoursMinutes", { hours, minutes: rest }) : translate("macDock.macExecutor.hours", { hours })
}
export function standingUntil(standing: ExecutorStandingView): string {
  if (standing.duration === "forever") return translate("macDock.macExecutor.forever")
  return standing.deadlineAt === null ? translate("macDock.macExecutor.untilOff") : translate("macDock.macExecutor.remaining", { left: formatLeft(standing.deadlineAt - Date.now()) })
}
/** Stop everything at once: local revoke first (IPC), then leave standing mode. */
export async function stopAllAccess(api: MacExecutorBridge, standing: boolean): Promise<void> {
  await api.stop()
  if (standing) { const { trpcClient } = await import("../../lib/trpc"); await trpcClient.macExecutorLocal.setStanding.mutate(null) }
}
