import { PREVIEW_RUNNER_BUSY_PHASES, type PreviewRunnerStatus } from "../../../shared/preview-runner"

/**
 * How soon to poll the status again. A failed poll (a phone on a bad network, a server blip) must not end the polling for good:
 * the panel would show a start that has long finished. Only a forbidden answer (the role has no projects area) stops it.
 */
export function runnerPollInterval(
  state: { status: string; error?: unknown; data?: PreviewRunnerStatus },
  /** Polls in a row that found the same non-busy state: each one doubles the wait, up to RUNNER_POLL_MAX_MS. */
  quietPolls = 0,
): number | false {
  const slower = (ms: number) => Math.min(ms * 2 ** Math.min(quietPolls, 10), RUNNER_POLL_MAX_MS)
  if (state.status === "error") {
    const code = (state.error as { data?: { code?: string } } | null | undefined)?.data?.code
    return code === "FORBIDDEN" ? false : slower(10_000)
  }
  const phase = state.data?.phase
  return phase && PREVIEW_RUNNER_BUSY_PHASES.includes(phase) ? 1_000 : phase === "running" ? slower(15_000) : slower(8_000)
}

export const RUNNER_POLL_MAX_MS = 60_000

/** Backoff for the project's ports while the chosen one is not listening (the dev server may still start): 3 s, 6 s, 12 s … 30 s. */
export function portsPollInterval(notListeningPolls: number): number {
  return Math.min(3_000 * 2 ** Math.min(notListeningPolls, 10), 30_000)
}

/** Backoff state of one poll: how many finished polls in a row found nothing new. */
export interface PollBackoff {
  /** Finished polls (data + error updates) seen so far: the counter moves only when this changes. */
  seen: number
  count: number
  phase?: string
}

/**
 * refetchInterval callbacks run on every observer setOptions (every React render), not only after a poll,
 * so the counter must not move per call: it moves once per finished poll, keyed on the query's update counts.
 */
function advanceBackoff(backoff: PollBackoff, state: { dataUpdateCount: number; errorUpdateCount: number }, quiet: () => boolean): void {
  const finished = state.dataUpdateCount + state.errorUpdateCount
  if (finished === backoff.seen) return
  backoff.seen = finished
  backoff.count = quiet() ? backoff.count + 1 : 0
}

/** refetchInterval of preview.runnerStatus: idempotent per poll, safe to call on every render. */
export function runnerRefetchInterval(
  backoff: PollBackoff,
  state: { status: string; error?: unknown; data?: PreviewRunnerStatus; dataUpdateCount: number; errorUpdateCount: number },
): number | false {
  const phase = state.data?.phase
  advanceBackoff(backoff, state, () => {
    const quiet = state.status === "error" || (!!phase && phase === backoff.phase)
    backoff.phase = phase
    return quiet
  })
  return runnerPollInterval(state, backoff.count)
}

/** refetchInterval of preview.ports: 3 s … 30 s while the chosen port is not up, 10 s once it is. Idempotent per poll. */
export function portsRefetchInterval(
  backoff: PollBackoff,
  state: { dataUpdateCount: number; errorUpdateCount: number },
  notUp: boolean,
): number {
  advanceBackoff(backoff, state, () => notUp)
  if (!notUp) {
    backoff.count = 0
    return 10_000
  }
  return portsPollInterval(backoff.count)
}
