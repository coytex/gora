/**
 * The lease on this Mac's local proxy for a server port (src/main/server-connection/preview-proxy.ts), for the
 * preview while it shows a dev server that runs on the server. Addresses: ./server-preview-urls.ts.
 */
import { useEffect, useRef, useState } from "react"
import { trpcClient } from "../../../lib/trpc"
import { rememberServerPreviewOrigin } from "./server-preview-urls"

export { proxiedPreviewUrl, serverPreviewPort, toLogicalPreviewUrl } from "./server-preview-urls"

const RENEW_MS = 45_000

export type ServerProxyState =
  | { status: "idle" }
  | { status: "opening"; port: number }
  | { status: "ready"; port: number; url: string }
  | { status: "error"; port: number; message: string }

/**
 * Hold a lease on this Mac's proxy for `port` while the preview shows it:
 * open on mount (and when the port changes), renew every 45 s, release on
 * unmount. `retry` reopens after an error.
 */
export function useServerPreviewProxy(port: number | null): { state: ServerProxyState; retry: () => void } {
  const [state, setState] = useState<ServerProxyState>({ status: "idle" })
  const [attempt, setAttempt] = useState(0)
  const leaseRef = useRef<string>("")
  if (!leaseRef.current) leaseRef.current = `pv-${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`

  useEffect(() => {
    if (port === null) {
      setState({ status: "idle" })
      return
    }
    let cancelled = false
    const leaseId = leaseRef.current
    const open = async (first: boolean) => {
      if (first) setState({ status: "opening", port })
      try {
        const result = await trpcClient.runtimeTarget.previewOpen.mutate({ port, leaseId })
        if (cancelled) return
        rememberServerPreviewOrigin(result.url, port)
        setState((previous) => (previous.status === "ready" && previous.url === result.url ? previous : { status: "ready", port, url: result.url }))
      } catch (error) {
        if (cancelled || !first) return
        setState({ status: "error", port, message: error instanceof Error ? error.message : String(error) })
      }
    }
    void open(true)
    const timer = setInterval(() => void open(false), RENEW_MS)
    return () => {
      cancelled = true
      clearInterval(timer)
      void trpcClient.runtimeTarget.previewRelease.mutate({ port, leaseId }).catch(() => {})
    }
  }, [port, attempt])

  return { state, retry: () => setAttempt((value) => value + 1) }
}
