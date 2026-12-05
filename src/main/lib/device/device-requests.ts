/**
 * Request/response bridge between the hub agent's `device_action` tool and
 * the phone that sent the turn. The tool call waits here until the phone
 * reports (`deviceActions.report`) or the action's timeout passes.
 *
 * Matching: by (runId, toolCallId) when the engine gave the tool its call id;
 * otherwise the oldest waiting request of the same run and action (the phone
 * executes calls in stream order). A report that arrives before the tool
 * starts waiting is buffered briefly; one that arrives after the timeout is
 * recorded as late (the agent already moved on).
 *
 * Binding (fix wave 2026-12-02): the run registry tells the broker which run issued which call
 * (`noteIssued`, from the stamped `tool-input-available` chunk), and `report` refuses a result for
 * a call another run issued (`wrongRun`). A report is idempotent per (runId, toolCallId): a repeat
 * (the phone's outbox retrying after a lost answer) is acknowledged as `duplicate` and neither wakes
 * a waiter again nor sits in the early buffer where it could answer a later call.
 */
export interface DeviceReport {
  runId: string
  toolCallId: string
  action?: string | null
  ok: boolean
  detail?: string | null
  /** Structured result (contacts, alarms, status…); never persisted. */
  result?: unknown
  at: number
}

export type DeviceOutcome = { kind: "report"; report: DeviceReport } | { kind: "timeout"; waitedMs: number } | { kind: "aborted" }

interface Waiter {
  runId: string
  toolCallId: string | null
  action: string
  settle: (outcome: DeviceOutcome) => void
}

const EARLY_REPORT_TTL_MS = 2 * 60_000
const LATE_KEY_TTL_MS = 10 * 60_000
/** How long the broker remembers who issued a call and what a report did (a phone's outbox may retry for hours). */
const ISSUED_TTL_MS = 6 * 60 * 60_000
const MAX_REMEMBERED = 5_000

export interface ReportDelivery {
  matched: boolean
  late: boolean
  /** The same (runId, toolCallId) was already reported: nothing was delivered again. */
  duplicate?: true
  /** The call was issued by another run: nothing was delivered. */
  wrongRun?: true
}

export function createDeviceRequestBroker(options: { now?: () => number } = {}) {
  const now = options.now ?? Date.now
  const waiters: Waiter[] = []
  const early: DeviceReport[] = []
  const timedOut = new Map<string, number>() // `${runId}\0${toolCallId|action}` → when
  const key = (runId: string, id: string) => `${runId}\0${id}`
  /** toolCallId → the LAST run that issued it (stamped chunk or wait; short engine ids are reused across runs). */
  const issued = new Map<string, { runId: string; at: number }>()
  /** `${runId}\0${toolCallId}` → what the first report did. */
  const reported = new Map<string, { at: number; matched: boolean; late: boolean }>()

  const remember = <V extends { at: number }>(map: Map<string, V>, k: string, value: V) => {
    map.delete(k)
    map.set(k, value)
    while (map.size > MAX_REMEMBERED) map.delete(map.keys().next().value as string)
  }

  const prune = () => {
    const t = now()
    for (let i = early.length - 1; i >= 0; i--) if (t - early[i]!.at > EARLY_REPORT_TTL_MS) early.splice(i, 1)
    for (const [k, at] of timedOut) if (t - at > LATE_KEY_TTL_MS) timedOut.delete(k)
    for (const [k, v] of issued) { if (t - v.at > ISSUED_TTL_MS) issued.delete(k); else break }
    for (const [k, v] of reported) { if (t - v.at > ISSUED_TTL_MS) reported.delete(k); else break }
  }

  const matches = (w: { runId: string; toolCallId: string | null; action: string }, r: DeviceReport) =>
    w.runId === r.runId && (w.toolCallId && r.toolCallId ? w.toolCallId === r.toolCallId : !r.action || r.action === w.action)

  return {
    /** The run registry saw `runId` issue this tool call . */
    noteIssued(runId: string, toolCallId: string): void {
      if (!runId || !toolCallId) return
      prune()
      // The last run that issued a call id wins: engines with short ids (`call_0`) reuse them across runs.
      remember(issued, toolCallId, { runId, at: now() })
    },

    /** The run that issued a call, when this process saw it. */
    issuedRun: (toolCallId: string): string | null => issued.get(toolCallId)?.runId ?? null,

    /** Wait for the phone's answer to one tool call. */
    wait(input: { runId: string; toolCallId?: string | null; action: string; timeoutMs: number; signal?: AbortSignal }): Promise<DeviceOutcome> {
      prune()
      if (input.toolCallId) {
        remember(issued, input.toolCallId, { runId: input.runId, at: now() })
        // A report for this call from another run can never answer it: drop it from the buffer.
        for (let i = early.length - 1; i >= 0; i--) if (early[i]!.toolCallId === input.toolCallId && early[i]!.runId !== input.runId) early.splice(i, 1)
      }
      const waiter = { runId: input.runId, toolCallId: input.toolCallId ?? null, action: input.action }
      const buffered = early.findIndex((r) => matches(waiter, r))
      if (buffered >= 0) return Promise.resolve({ kind: "report", report: early.splice(buffered, 1)[0]! })
      return new Promise<DeviceOutcome>((resolve) => {
        const started = now()
        let done = false
        const finish = (outcome: DeviceOutcome) => {
          if (done) return
          done = true
          clearTimeout(timer)
          input.signal?.removeEventListener("abort", onAbort)
          const index = waiters.indexOf(entry)
          if (index >= 0) waiters.splice(index, 1)
          if (outcome.kind !== "report") timedOut.set(key(input.runId, input.toolCallId ?? input.action), now())
          resolve(outcome)
        }
        const entry: Waiter = { ...waiter, settle: finish }
        const onAbort = () => finish({ kind: "aborted" })
        const timer = setTimeout(() => finish({ kind: "timeout", waitedMs: now() - started }), Math.max(0, input.timeoutMs))
        timer.unref?.()
        if (input.signal?.aborted) { finish({ kind: "aborted" }); return }
        input.signal?.addEventListener("abort", onAbort, { once: true })
        waiters.push(entry)
      })
    },

    /** The phone's report. `late` = the tool already gave up waiting for it. */
    report(input: Omit<DeviceReport, "at">): ReportDelivery {
      prune()
      const owner = issued.get(input.toolCallId)?.runId
      if (owner && owner !== input.runId) return { matched: false, late: false, wrongRun: true }
      const done = reported.get(key(input.runId, input.toolCallId))
      if (done) return { matched: done.matched, late: done.late, duplicate: true }
      const report: DeviceReport = { ...input, at: now() }
      const exact = waiters.find((w) => w.toolCallId && w.runId === report.runId && w.toolCallId === report.toolCallId)
      // Fallback only for waiters that do not know their own call id (oldest first).
      const waiter = exact ?? waiters.find((w) => !w.toolCallId && w.runId === report.runId && (!report.action || report.action === w.action))
      if (waiter) {
        waiter.settle({ kind: "report", report })
        remember(reported, key(report.runId, report.toolCallId), { at: now(), matched: true, late: false })
        return { matched: true, late: false }
      }
      const late = timedOut.has(key(report.runId, report.toolCallId)) || (report.action ? timedOut.has(key(report.runId, report.action)) : false)
      if (!late) early.push(report)
      remember(reported, key(report.runId, report.toolCallId), { at: now(), matched: false, late })
      return { matched: false, late }
    },

    pending: () => waiters.length,
  }
}

export type DeviceRequestBroker = ReturnType<typeof createDeviceRequestBroker>
let shared: DeviceRequestBroker | null = null
export const getDeviceRequestBroker = () => (shared ??= createDeviceRequestBroker())
