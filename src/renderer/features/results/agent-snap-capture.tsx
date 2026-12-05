"use client"

import { useEffect, useRef } from "react"
import type { Locale } from "../../../shared/i18n"
import { useLocale } from "../../lib/i18n"
import { useRuntimeTarget } from "../../lib/runtime-target"
import { trpc, trpcClient } from "../../lib/trpc"
import { proxiedPreviewUrl, serverPreviewPort } from "../agents/ui/server-preview-urls"
import { devServerUrl } from "./result-capture"

interface SnapRequest {
  id: string
  chatId: string
  path: string
  url: string | null
  width: number
}

/** The address the hidden page loads for a logical `http://localhost:<port>/path` (leased through the server on a server target). */
async function reach(logical: string, serverMode: boolean, leaseId: string, ports: number[]): Promise<string> {
  if (!serverMode) return logical
  const port = serverPreviewPort(logical)
  if (port === null) throw new Error("not a preview port")
  const lease = await trpcClient.runtimeTarget.previewOpen.mutate({ port, leaseId })
  ports.push(port)
  return proxiedPreviewUrl(logical, lease.url)
}

async function answer(request: SnapRequest, serverMode: boolean, locale: Locale): Promise<void> {
  const leaseId = `agent-shot-${Math.random().toString(36).slice(2)}`
  const ports: number[] = []
  try {
    let logical = request.url
    if (!logical) {
      // The agent waits about 25 s: a site that is still starting answers "starting" and keeps starting for the next call
      const base = await devServerUrl(request.chatId, false, locale, 18_000)
      if (!base) {
        await trpcClient.agentSnap.fulfil.mutate({ id: request.id, ok: false, code: "starting" })
        return
      }
      const front = new URL(base)
      logical = new URL(request.path, front.origin).toString()
    }
    const shot = await trpcClient.previewHost.snapOne.mutate({ url: await reach(logical, serverMode, leaseId, ports), width: request.width })
    await trpcClient.agentSnap.fulfil.mutate({ id: request.id, ok: true, png: shot.png, title: shot.title, url: logical })
  } catch (error) {
    await trpcClient.agentSnap.fulfil.mutate({ id: request.id, ok: false, code: "failed", message: error instanceof Error ? error.message.slice(0, 200) : undefined }).catch(() => undefined)
  } finally {
    for (const port of ports) void trpcClient.runtimeTarget.previewRelease.mutate({ port, leaseId }).catch(() => undefined)
  }
}

export const AGENT_SNAP_POLL_MS = 3_000
export const AGENT_SNAP_POLL_BACKGROUND_MS = 8_000
export const AGENT_SNAP_POLL_ERROR_MS = 30_000

/** Foreground 3 s; hidden or unfocused window 8 s (a request still lands inside the agent's wait); a failing server 30 s. */
export function agentSnapPollMs(failing: boolean, doc: Pick<Document, "hidden" | "hasFocus"> | undefined = typeof document === "undefined" ? undefined : document): number {
  if (failing) return AGENT_SNAP_POLL_ERROR_MS
  if (doc && (doc.hidden || !doc.hasFocus())) return AGENT_SNAP_POLL_BACKGROUND_MS
  return AGENT_SNAP_POLL_MS
}

/**
 * Answers the agent's own `screenshot` and `preview_open` tools: while this window is open it asks the server every
 * few seconds what an agent wants to see, photographs the chat's own version in the hidden page «Результаты» uses and
 * sends the picture back. A window that is not open is the answer «нет окна» the tools give by themselves.
 */
export function AgentSnapCapture() {
  const locale = useLocale()
  const serverMode = useRuntimeTarget().target?.kind === "server"
  const desktop = typeof window !== "undefined" && !!window.desktopApi
  const seen = useRef(new Set<string>())
  // A server with its own working Chromium answers the agent's screenshots itself: the window is the fallback only
  const mode = trpc.results.captureMode.useQuery(undefined, { enabled: desktop, retry: false, staleTime: 30_000, refetchInterval: 60_000, refetchIntervalInBackground: true })
  const pending = trpc.agentSnap.pending.useQuery(undefined, {
    enabled: desktop && (mode.data ? !mode.data.server : false),
    retry: false,
    refetchInterval: (query) => agentSnapPollMs(query.state.status === "error"),
    // Kept on in the background: the agent's screenshot tool must be answered while the owner is in another app
    // (the tool waits ~25 s, which the slow background rate below still meets)
    refetchIntervalInBackground: true,
    refetchOnWindowFocus: true,
    staleTime: 0,
    gcTime: 0,
  })
  const requests = pending.data
  useEffect(() => {
    for (const request of requests ?? []) {
      if (seen.current.has(request.id)) continue
      seen.current.add(request.id)
      void answer(request as SnapRequest, serverMode, locale === "en" ? "en" : "ru")
    }
  }, [requests, serverMode, locale])
  return null
}
