import { refreshClaudeModelCatalog } from "../agents/lib/claude-model-catalog-cache"
import { useCallback, useEffect, useRef, useState } from "react"
import { trpc } from "../../lib/trpc"

export type LoginSessionState = "running" | "success" | "error" | "cancelled"

export interface LoginSessionView {
  id: string
  kind: string
  providerKey: string
  title: string
  command: string
  state: LoginSessionState
  output: string
  urls: string[]
  deviceCode: string | null
  error: string | null
  exitCode: number | null
  startedAt: number
  finishedAt: number | null
}

/**
 * Tracks one in-app sign-in/install session (a CLI running in a hidden
 * terminal in the main process). Polls while it runs and refreshes provider
 * status once it finishes.
 */
export function useLoginSession(options: { onSuccess?: () => void } = {}) {
  const [sessionId, setSessionId] = useState<string | null>(null)
  const [startError, setStartError] = useState<string | null>(null)
  const [starting, setStarting] = useState(false)
  const utils = trpc.useUtils()
  const handledRef = useRef<string | null>(null)
  const onSuccessRef = useRef(options.onSuccess)
  onSuccessRef.current = options.onSuccess

  const sessionQuery = trpc.providerConnect.getSession.useQuery(
    { id: sessionId ?? "" },
    {
      enabled: Boolean(sessionId),
      refetchInterval: (query) =>
        (query.state.data as LoginSessionView | null | undefined)?.state === "running" ? 700 : false,
      retry: false,
    },
  )
  const session = (sessionId ? sessionQuery.data ?? null : null) as LoginSessionView | null

  const sendInputMutation = trpc.providerConnect.sendInput.useMutation()
  const cancelMutation = trpc.providerConnect.cancelSession.useMutation()
  const openUrlMutation = trpc.providerConnect.openUrl.useMutation()

  useEffect(() => {
    if (!session || session.state === "running" || handledRef.current === session.id) return
    handledRef.current = session.id
    void Promise.allSettled([
      utils.providerConnect.overview.invalidate(),
      utils.providers.status.invalidate(),
      refreshClaudeModelCatalog(utils.claude.models),
      utils.providerConnect.listClaudeAccounts.invalidate(),
      utils.providerConnect.activeClaudeAccount.invalidate(),
      utils.providerConnect.codexIntegration.invalidate(),
      utils.acpAgents.list.invalidate(),
    ])
    if (session.state === "success") onSuccessRef.current?.()
  }, [session, utils])

  const start = useCallback(async (run: () => Promise<LoginSessionView>) => {
    setStartError(null)
    setStarting(true)
    try {
      const view = await run()
      handledRef.current = null
      setSessionId(view.id)
      utils.providerConnect.getSession.setData({ id: view.id }, view)
      return view
    } catch (error) {
      setStartError(error instanceof Error ? error.message : String(error))
      return null
    } finally {
      setStarting(false)
    }
  }, [utils])

  const sendInput = useCallback(
    async (text: string, submit = true) => {
      if (!sessionId) return false
      const result = await sendInputMutation.mutateAsync({ id: sessionId, text, submit })
      void sessionQuery.refetch()
      return result.sent
    },
    [sendInputMutation, sessionId, sessionQuery],
  )

  const cancel = useCallback(async () => {
    if (!sessionId) return
    await cancelMutation.mutateAsync({ id: sessionId })
    void sessionQuery.refetch()
  }, [cancelMutation, sessionId, sessionQuery])

  const openUrl = useCallback(
    async (index = 0) => {
      if (!sessionId) return
      await openUrlMutation.mutateAsync({ id: sessionId, index })
    },
    [openUrlMutation, sessionId],
  )

  const reset = useCallback(() => {
    setSessionId(null)
    setStartError(null)
  }, [])

  return {
    session,
    starting,
    startError,
    running: session?.state === "running",
    start,
    sendInput,
    cancel,
    openUrl,
    reset,
  }
}

export type LoginSessionController = ReturnType<typeof useLoginSession>
