/**
 * The error of a stale write in Spaces / diary (an `expectedRevision`, `expectedTitle` or `expectedMarkdown` that no
 * longer matches the stored row): a tRPC CONFLICT, so a client reads `error.data.code === "CONFLICT"` (and
 * `data.cause === "REVISION_CONFLICT"`) instead of parsing text. The message is Russian for the owner and still
 * contains the old token `REVISION_CONFLICT` (with the old detail), which older clients, the desktop's
 * `/REVISION_CONFLICT/` checks and the AI document tools match on.
 */
import { trpcErrorWithData } from "../trpc/error-data"
import { tm } from "../i18n"

export const REVISION_CONFLICT = "REVISION_CONFLICT"

const SUBJECT = {
  entry: "srvMisc.mobileContract.revisionEntry",
  folder: "srvMisc.mobileContract.revisionFolder",
  title: "srvMisc.mobileContract.revisionTitle",
  content: "srvMisc.mobileContract.revisionContent",
} as const

export function revisionConflict(subject: keyof typeof SUBJECT = "entry"): ReturnType<typeof trpcErrorWithData> {
  const legacy = subject === "title" ? `${REVISION_CONFLICT}: title changed on another client` : subject === "content" ? `${REVISION_CONFLICT}: content changed on another client` : REVISION_CONFLICT
  return trpcErrorWithData("CONFLICT", `${tm(SUBJECT[subject])} (${legacy})`, { cause: REVISION_CONFLICT, ...(subject === "title" || subject === "content" ? { reason: subject } : {}) })
}

/** Rewriting links would overwrite an unsaved draft of a page. */
export function dirtyDraftConflict(): ReturnType<typeof trpcErrorWithData> {
  return trpcErrorWithData("CONFLICT", `${tm("srvMisc.mobileContract.dirtyDraft")} (DIRTY_DRAFT_CONFLICT)`, { cause: "DIRTY_DRAFT_CONFLICT" })
}
