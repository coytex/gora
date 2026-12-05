/**
 * Honest status of a durable run that did not end normally (server-runtime
 * S13; spec "Server restarts after an uncertain tool outcome"). The viewer
 * sets one when a run's snapshot or terminal replay says `interrupted` /
 * `uncertain`; the chat shows it inline until the next turn starts or the
 * user dismisses it. Keyed by sub-chat id; one notice per sub-chat.
 */
import { atom } from "jotai"

/** `failed`: the provider refused the request (out of credit, bad key, rate limit…); `reason` is its raw message. */
export type RunNoticeStatus = "interrupted" | "uncertain" | "failed"

export interface RunNotice {
  runId: string
  status: RunNoticeStatus
  /** `runs.uncertainty` for an uncertain run, otherwise `runs.error_text`; null when the runtime gave none. */
  reason: string | null
  at: number
}

export const runNoticesAtom = atom<Map<string, RunNotice>>(new Map())
