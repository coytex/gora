import { translate } from "../../../lib/i18n"
import { useCallback, useEffect, useRef, useState } from "react"
import { toast } from "sonner"
import { normalizeCodexApiKey } from "../../../lib/atoms"
import { trpc, trpcClient } from "../../../lib/trpc"
import type { LoginSessionView } from "../../providers/use-login-session"

export type CodexAuthMethod = "chatgpt" | "api_key"

export type CodexLoginFlowState =
  | "idle"
  | "running"
  | "success"
  | "error"
  | "cancelled"

function isTerminalState(state: CodexLoginFlowState): boolean {
  return state === "success" || state === "error" || state === "cancelled"
}

function toErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) {
    return error.message
  }

  if (typeof error === "string" && error.trim().length > 0) {
    return error
  }

  return fallback
}

/**
 * Codex sign-in for the login modal: the one Codex login flow,
 * `codex login --device-auth` run in a hidden terminal by the main process
 * (`providerConnect.startCodexDeviceLogin`), or an app-managed API key. The
 * session is polled through `providerConnect.getSession`; the device shows
 * the one-time code and opens the sign-in page (`providerConnect.openUrl`).
 */
export function useCodexLoginFlow() {
  const [sessionId, setSessionId] = useState<string | null>(null)
  const [state, setState] = useState<CodexLoginFlowState>("idle")
  const [startError, setStartError] = useState<string | null>(null)
  const [method, setMethod] = useState<CodexAuthMethod>("chatgpt")
  const [apiKeyInput, setApiKeyInput] = useState<string>("")

  const startRequestIdRef = useRef(0)
  const activeStartRequestRef = useRef<number | null>(null)
  const cancelledStartRequestsRef = useRef(new Set<number>())
  const handledSessionRef = useRef<string | null>(null)
  const lastErrorToastRef = useRef<string | null>(null)

  const startDeviceLogin = trpc.providerConnect.startCodexDeviceLogin.useMutation()
  const cancelSession = trpc.providerConnect.cancelSession.useMutation()
  const openUrlMutation = trpc.providerConnect.openUrl.useMutation()
  const saveCodexApiKeyMutation = trpc.providers.setCodexApiKey.useMutation()
  const trpcUtils = trpc.useUtils()

  const sessionQuery = trpc.providerConnect.getSession.useQuery(
    { id: sessionId ?? "" },
    {
      enabled: Boolean(sessionId) && !isTerminalState(state),
      refetchInterval: (query) =>
        (query.state.data as LoginSessionView | null | undefined)?.state === "running" ? 700 : false,
      retry: false,
    },
  )
  const session = (sessionId ? (sessionQuery.data as LoginSessionView | null | undefined) ?? null : null)

  const notifyError = useCallback((message: string) => {
    if (lastErrorToastRef.current === message) {
      return
    }

    lastErrorToastRef.current = message
    toast.error(message)
  }, [])

  const invalidateStatus = useCallback(
    () =>
      Promise.allSettled([
        trpcUtils.providerConnect.codexIntegration.invalidate(),
        trpcUtils.providerConnect.overview.invalidate(),
        trpcUtils.providers.status.invalidate(),
      ]),
    [trpcUtils],
  )

  const saveApiKey = useCallback(async () => {
    const normalized = normalizeCodexApiKey(apiKeyInput)
    if (!normalized) {
      const message = translate("chat.codexLoginFlow.badKey")
      setState("error")
      setStartError(message)
      notifyError(message)
      return false
    }

    await saveCodexApiKeyMutation.mutateAsync({ apiKey: normalized })
    setApiKeyInput("")
    setSessionId(null)
    setStartError(null)
    setState("success")
    await invalidateStatus()
    toast.success(translate("chat.codexLoginFlow.keySaved"), { duration: 10000 })
    return true
  }, [apiKeyInput, invalidateStatus, notifyError, saveCodexApiKeyMutation])

  const start = useCallback(async () => {
    if (method === "api_key") {
      await saveApiKey()
      return
    }

    const requestId = startRequestIdRef.current + 1
    startRequestIdRef.current = requestId
    activeStartRequestRef.current = requestId
    cancelledStartRequestsRef.current.delete(requestId)

    const wasCancelled = () =>
      cancelledStartRequestsRef.current.has(requestId)

    setStartError(null)
    setSessionId(null)
    handledSessionRef.current = null
    lastErrorToastRef.current = null

    // Skip launching the sign-in when already connected.
    try {
      const integration = await trpcClient.providerConnect.codexIntegration.query()
      if (integration.state === "connected_chatgpt") {
        if (wasCancelled()) {
          return
        }

        await invalidateStatus()
        setState("success")
        return
      }
    } catch {
      // Start mutation will surface the actionable error.
    }

    if (wasCancelled()) {
      return
    }

    setState("running")

    try {
      const view = await startDeviceLogin.mutateAsync()

      if (wasCancelled()) {
        await cancelSession.mutateAsync({ id: view.id }).catch(() => {
          // No-op
        })
        return
      }

      trpcUtils.providerConnect.getSession.setData({ id: view.id }, view)
      setSessionId(view.id)
      toast.info(translate("chat.codexLoginFlow.enterCode"))
    } catch (startError) {
      if (wasCancelled()) {
        return
      }

      const message = toErrorMessage(
        startError,
        translate("chat.codexLoginFlow.startFailed"),
      )
      setState("error")
      setStartError(message)
      notifyError(message)
    } finally {
      if (activeStartRequestRef.current === requestId) {
        activeStartRequestRef.current = null
      }
      cancelledStartRequestsRef.current.delete(requestId)
    }
  }, [cancelSession, invalidateStatus, method, notifyError, saveApiKey, startDeviceLogin, trpcUtils])

  const cancel = useCallback(async () => {
    if (state === "success") {
      return
    }

    const activeRequestId = activeStartRequestRef.current
    if (activeRequestId !== null) {
      cancelledStartRequestsRef.current.add(activeRequestId)
    }

    if (!sessionId) {
      setState("cancelled")
      return
    }

    try {
      await cancelSession.mutateAsync({ id: sessionId })
    } catch {
      // No-op: we still mark this local flow as cancelled.
    }

    setState("cancelled")
  }, [cancelSession, sessionId, state])

  const reset = useCallback(() => {
    const activeRequestId = activeStartRequestRef.current
    if (activeRequestId !== null) {
      cancelledStartRequestsRef.current.add(activeRequestId)
      activeStartRequestRef.current = null
    }

    setSessionId(null)
    setState("idle")
    setStartError(null)
    handledSessionRef.current = null
    lastErrorToastRef.current = null
  }, [])

  const openUrl = useCallback(async () => {
    if (!sessionId || !session?.urls[0]) {
      setStartError(translate("chat.codexLoginFlow.linkUnavailable"))
      return false
    }

    try {
      await openUrlMutation.mutateAsync({ id: sessionId, index: 0 })
      return true
    } catch (openError) {
      setStartError(toErrorMessage(openError, translate("chat.codexLoginFlow.openLinkFailed")))
      return false
    }
  }, [openUrlMutation, session, sessionId])

  useEffect(() => {
    if (!session || session.state === "running" || handledSessionRef.current === session.id) return
    handledSessionRef.current = session.id
    if (session.state === "success") {
      void invalidateStatus()
      setState("success")
      toast.success(translate("chat.codexLoginFlow.connected"), { duration: 10000 })
      return
    }
    setState(session.state)
    if (session.state === "error") {
      notifyError(session.error || translate("chat.codexLoginFlow.signInFailed"))
    }
  }, [invalidateStatus, notifyError, session])

  useEffect(() => {
    return () => {
      if (!sessionId || isTerminalState(state)) return
      void trpcClient.providerConnect.cancelSession.mutate({ id: sessionId }).catch(() => {
        // No-op
      })
    }
  }, [sessionId, state])

  const setMethodAndResetError = useCallback((nextMethod: CodexAuthMethod) => {
    setMethod(nextMethod)
    setStartError(null)
    if (state !== "running") {
      setState("idle")
    }
  }, [state])

  return {
    sessionId,
    state,
    method,
    apiKeyInput,
    url: session?.urls[0] ?? null,
    deviceCode: session?.deviceCode ?? null,
    output: session?.output ?? "",
    error: startError ?? session?.error ?? null,
    isRunning: state === "running",
    isOpeningUrl: openUrlMutation.isPending,
    start,
    saveApiKey,
    cancel,
    reset,
    openUrl,
    setMethod: setMethodAndResetError,
    setApiKeyInput,
  }
}
