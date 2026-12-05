"use client"

import { useEffect, useRef, useState } from "react"
import type { ResultJob } from "../../../shared/preview-results"
import type { Locale } from "../../../shared/i18n"
import { useLocale } from "../../lib/i18n"
import { useRuntimeTarget } from "../../lib/runtime-target"
import { trpc, trpcClient } from "../../lib/trpc"
import { proxiedPreviewUrl, serverPreviewPort } from "../agents/ui/server-preview-urls"
import { CAPTURE_GAP_MS, classifyCaptureError, fallbackCaptureOn } from "./capture-schedule"

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
const START_WAIT_MS = 150_000
const MAX_ATTEMPTS = 2

/** The address of a project preview's dev server (the chat's copy, or the main site), starting it when the project is trusted. */
export async function devServerUrl(chatId: string, main: boolean, locale: Locale, waitMs = START_WAIT_MS): Promise<string | null> {
  const scope = main ? { main: true as const } : {}
  const deadline = Date.now() + waitMs
  // A viewer of its own for the time the pictures are taken, let go at the end: the site then idles out (and may be
  // evicted by the project's cap) instead of counting as «someone is looking» for minutes
  const viewerId = `cap-${Math.random().toString(36).slice(2, 10)}`
  let started = false
  try {
    while (Date.now() < deadline) {
      const status = await trpcClient.preview.runnerStatus.query({ chatId, viewing: true, viewerId, ...scope })
      if (status.phase === "running" && status.url) return status.url
      if (status.phase === "failed" || status.phase === "nothing") return null
      if ((status.phase === "idle" || status.phase === "stopped") && !started) {
        // A project that was never allowed to run its own code is not started behind the owner's back
        if (!status.trusted) return null
        started = true
        await trpcClient.preview.runnerStart.mutate({ chatId, trust: true, locale, ...scope })
      }
      await sleep(1_500)
    }
    return null
  } catch {
    // The project's previews are all in use (the cap): the pictures wait for the next try
    return null
  } finally {
    void trpcClient.preview.runnerRelease.mutate({ chatId, viewerId, ...scope }).catch(() => undefined)
  }
}

type JobResult = { kind: "ok" } | { kind: "failed" } | { kind: "cancelled" } | { kind: "wait"; waitMs: number }

/** Take the four pictures of one job and send them to the server. */
async function captureJob(job: ResultJob, serverMode: boolean, locale: Locale): Promise<JobResult> {
  // Ask the main process first: a site is not started on the server for a job that may not run now
  const gate = await trpcClient.previewHost.captureGate.query().catch(() => null)
  if (!gate) return { kind: "failed" }
  if (!gate.ok) return { kind: "wait", waitMs: gate.waitMs }
  const after = await devServerUrl(job.chatId, false, locale)
  const before = after ? await devServerUrl(job.chatId, true, locale) : null
  if (!after || !before) return { kind: "failed" }
  const leaseId = `shots-${Math.random().toString(36).slice(2)}`
  const ports: number[] = []
  const reach = async (logical: string): Promise<string> => {
    const front = new URL(logical)
    front.pathname = "/"
    front.search = ""
    if (!serverMode) return front.toString()
    const port = serverPreviewPort(front.toString())
    if (port === null) throw new Error("not a preview port")
    const lease = await trpcClient.runtimeTarget.previewOpen.mutate({ port, leaseId })
    ports.push(port)
    return proxiedPreviewUrl(front.toString(), lease.url)
  }
  try {
    const urls = { before: await reach(before), after: await reach(after) }
    const shots = await trpcClient.previewHost.snap.mutate(urls)
    const saved = await trpcClient.results.save.mutate({
      chatId: job.chatId,
      fingerprint: job.fingerprint,
      mainHead: job.mainHead,
      cardId: job.cardId,
      failed: false,
      shots: shots.shots as Record<string, string>,
      regions: shots.regions as never,
    })
    return saved.ok || saved.reason === "stale" ? { kind: "ok" } : { kind: "failed" }
  } catch (error) {
    return classifyCaptureError(error)
  } finally {
    for (const port of ports) void trpcClient.runtimeTarget.previewRelease.mutate({ port, leaseId }).catch(() => undefined)
  }
}

const RESULT_POLL_MS = 20_000
const RESULT_POLL_HIDDEN_MS = 60_000

/** The window is hidden or not the one in use. */
function isBackground(): boolean {
  if (typeof document === "undefined") return false
  return document.hidden || !document.hasFocus()
}

/**
 * The desktop's fallback for the pictures of «Результаты». The server takes them itself with its own Chromium; this
 * runs only when the server says it cannot (`results.captureMode`) and the owner has not switched the pictures off.
 * Then, one job at a time, at least CAPTURE_GAP_MS apart and only while the owner is away (the main process decides:
 * `previewHost.captureGate`, and stops a running capture on input or quit), it starts the two sites, has the hidden
 * page photograph both at desktop and phone width and sends the pictures to the server.
 */
export function ResultCapture() {
  const locale = useLocale()
  const serverMode = useRuntimeTarget().target?.kind === "server"
  const desktop = typeof window !== "undefined" && !!window.desktopApi
  const mode = trpc.results.captureMode.useQuery(undefined, { enabled: desktop, retry: false, staleTime: 30_000, refetchInterval: 60_000, refetchIntervalInBackground: true })
  const active = fallbackCaptureOn(mode.data, desktop)
  const pending = trpc.results.pending.useQuery(undefined, {
    enabled: active,
    retry: false,
    // The server's answer is cached and the work is one picture job at a time: a slow poll is enough, slower still when nobody looks
    refetchInterval: (query) => (query.state.status === "error" || isBackground() ? RESULT_POLL_HIDDEN_MS : RESULT_POLL_MS),
    refetchIntervalInBackground: true,
  })
  const utils = trpc.useUtils()
  const busy = useRef(false)
  const notBefore = useRef(0)
  const attempts = useRef(new Map<string, number>())
  const done = useRef(new Map<string, number>())
  const jobs = active ? pending.data : undefined
  // A finished job (or a wait that is over) lets the next effect run even when the server's answer is the same list again
  const [tick, setTick] = useState(0)

  useEffect(() => {
    if (!jobs || jobs.length === 0 || busy.current) return
    const wait = notBefore.current - Date.now()
    if (wait > 0) {
      const timer = setTimeout(() => setTick((n) => n + 1), wait)
      return () => clearTimeout(timer)
    }
    const keyOf = (item: ResultJob) => `${item.chatId}:${item.fingerprint}:${item.mainHead}`
    // What was just saved may still be in the list for a moment: the server's next answer drops it
    const job = jobs.find((item) => Date.now() - (done.current.get(keyOf(item)) ?? 0) > 30_000)
    if (!job) return
    const key = keyOf(job)
    busy.current = true
    void (async () => {
      try {
        const result = await captureJob(job, serverMode, locale === "en" ? "en" : "ru")
        if (result.kind === "wait") {
          // The owner is active or the gap is not over: nothing was tried, nothing is counted
          notBefore.current = Date.now() + result.waitMs
        } else if (result.kind === "cancelled") {
          // Stopped on purpose (input, quit): not a failure, and a long pause
          notBefore.current = Date.now() + CAPTURE_GAP_MS
        } else if (result.kind === "ok") {
          done.current.set(key, Date.now())
          notBefore.current = Date.now() + CAPTURE_GAP_MS
        } else {
          notBefore.current = Date.now() + CAPTURE_GAP_MS
          const count = (attempts.current.get(key) ?? 0) + 1
          attempts.current.set(key, count)
          // Twice is enough: the card then says the pictures could not be taken, instead of trying for ever
          if (count >= MAX_ATTEMPTS) {
            await trpcClient.results.save.mutate({ chatId: job.chatId, fingerprint: job.fingerprint, mainHead: job.mainHead, cardId: job.cardId, failed: true, shots: {}, regions: {} }).catch(() => undefined)
            done.current.set(key, Date.now())
          }
        }
      } finally {
        busy.current = false
        setTick((n) => n + 1)
        void utils.results.pending.invalidate()
        void utils.results.list.invalidate()
        void utils.results.forChat.invalidate()
      }
    })()
  }, [jobs, tick, serverMode, locale, utils])

  return null
}
