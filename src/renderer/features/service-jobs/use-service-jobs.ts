import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import type { BackgroundRun } from "../../../main/lib/subagents/background-runs"
import { serviceJobStatusOfRun, type StartServiceJobInput, type StartServiceJobResult } from "../../../shared/service-jobs"
import { trpc } from "../../lib/trpc"
import { useDock } from "../dock/use-dock"

/** How often the job list is read while one of them runs; it stops when none does. */
const POLL_MS = 3_000

export type ServiceJobRequest = Pick<StartServiceJobInput, "kind" | "title" | "prompt">

export interface ServiceJobsApi {
  /** Hands the prompt to a background helper of the chat. A refusal comes back as `{ ok: false }` and is also kept in `problem`; it never turns into a message in the chat. */
  start(request: ServiceJobRequest): Promise<StartServiceJobResult>
  /** The job that runs now for the kind (an exact kind, or a test over it); null when none. */
  running(match: string | ((kind: string) => boolean)): BackgroundRun | null
  /** One line about the latest job of a kind that failed while this view was open, or why a start was refused; null when all is well. */
  problem(match: string | ((kind: string) => boolean)): string | null
  /** Shows the helper in «Фоновые задачи». */
  open(runId: string): void
}

const matcher = (match: string | ((kind: string) => boolean)) => (typeof match === "string" ? (kind: string) => kind === match : match)
const isLive = (run: BackgroundRun) => serviceJobStatusOfRun(run.status) === "running"

/**
 * The client seam of service jobs: machine-written work (a prompt Gora wrote, not the owner) goes to a background
 * helper of the chat instead of the chat's input. The chat is given, or found from the project. One hook per surface; a feature passes `onFinished` to refresh what
 * the job changed. Job state is read from the helper runs of the chat (`subagents.backgroundRuns`), the same rows
 * «Фоновые задачи» shows, so a job started elsewhere (another window, the agent) shows here too.
 */
export function useServiceJobs(target: { chatId?: string | null; projectId?: string | null }, options: { onFinished?: (run: BackgroundRun) => void } = {}): ServiceJobsApi {
  const startMutation = trpc.serviceJobs.start.useMutation()
  // A surface that knows the project, not the chat, reads the project's main chat once (jobs of a project belong to it).
  const mainChat = trpc.serviceJobs.chatOf.useQuery({ projectId: target.projectId ?? "" }, { enabled: !target.chatId && !!target.projectId, staleTime: Number.POSITIVE_INFINITY, retry: false })
  const chatId = target.chatId ?? mainChat.data?.chatId ?? null
  const { openPanel } = useDock()
  const [mountedAt] = useState(() => Date.now())
  const [refusal, setRefusal] = useState<{ kind: string; message: string } | null>(null)
  const runsQuery = trpc.subagents.backgroundRuns.useQuery(
    { chatIds: chatId ? [chatId] : [], limit: 40 },
    {
      enabled: !!chatId,
      staleTime: 1_000,
      refetchInterval: (query) => ((query.state.data as BackgroundRun[] | undefined)?.some((run) => run.serviceJobKind && isLive(run)) ? POLL_MS : false),
      refetchOnWindowFocus: true,
    },
  )
  const jobs = useMemo(() => (runsQuery.data ?? []).filter((run): run is BackgroundRun & { serviceJobKind: string } => !!run.serviceJobKind), [runsQuery.data])

  // A job that was running and is not any more: the feature reads what it changed
  const wasRunning = useRef<Set<string>>(new Set())
  const onFinished = useRef(options.onFinished)
  onFinished.current = options.onFinished
  useEffect(() => {
    const now = new Set(jobs.filter(isLive).map((run) => run.runId))
    for (const runId of wasRunning.current) {
      if (!now.has(runId)) {
        const run = jobs.find((job) => job.runId === runId)
        if (run) onFinished.current?.(run)
      }
    }
    wasRunning.current = now
  }, [jobs])

  const running = useCallback((match: string | ((kind: string) => boolean)) => {
    const test = matcher(match)
    return jobs.find((run) => test(run.serviceJobKind) && isLive(run)) ?? null
  }, [jobs])

  const problem = useCallback((match: string | ((kind: string) => boolean)) => {
    const test = matcher(match)
    if (refusal && test(refusal.kind)) return refusal.message
    const latest = jobs.find((run) => test(run.serviceJobKind))
    if (!latest || serviceJobStatusOfRun(latest.status) !== "failed" || (latest.finishedAt ?? 0) < mountedAt) return null
    return (latest.statusReason ?? "").split("\n")[0]!.trim() || null
  }, [jobs, refusal, mountedAt])

  const start = useCallback(async (request: ServiceJobRequest): Promise<StartServiceJobResult> => {
    if (!chatId && !target.projectId) return { ok: false, reason: "chat-not-found", message: "" }
    setRefusal(null)
    const result = await startMutation.mutateAsync({ ...(chatId ? { chatId } : { projectId: target.projectId! }), ...request })
    if (!result.ok) setRefusal({ kind: request.kind, message: result.message })
    else void runsQuery.refetch()
    return result
  }, [chatId, target.projectId, startMutation, runsQuery])

  const open = useCallback((runId: string) => { openPanel("tasks", { reveal: { kind: "task", taskId: `run:${runId}` } }) }, [openPanel])

  return { start, running, problem, open }
}
