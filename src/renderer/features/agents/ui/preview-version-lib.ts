/**
 * «Версия из этого чата»: the words and small decisions of the preview's version strip, kept out of the
 * components so they can be tested. No sentences here: keys and numbers; the packs (chat.preview.version.*) word them.
 */

import type { ApplyErrorView } from "../../../../shared/preview-results"

export type VersionState = "main" | "version" | "unchanged" | "accepted" | "rejected"

export interface VersionStatusLike {
  state: VersionState
  hasCopy: boolean
  added: number
  removed: number
  behind: number
  mainBranch: string | null
  fingerprint: string
  working: boolean
  /** The project adds finished work to the main site by itself. */
  autoApply?: boolean
  /** Adding this chat's work did not work (an overlap, unsaved edits in the main folder, ...). */
  applyError?: ApplyErrorView | null
}

export interface VersionLabel {
  key: string
  params?: Record<string, string | number>
  /** The label also says the version is behind the main site. */
  behind: boolean
}

/** «Версия из этого чата · +279 −31» / «Основной сайт» / … */
export function versionLabel(status: Pick<VersionStatusLike, "state" | "added" | "removed" | "behind">): VersionLabel {
  const counts = { added: status.added, removed: status.removed }
  switch (status.state) {
    case "main":
      return { key: "chat.preview.version.main", behind: false }
    case "accepted":
      return { key: "chat.preview.version.accepted", behind: false }
    case "unchanged":
      return { key: "chat.preview.version.unchanged", behind: status.behind > 0 }
    case "rejected":
      return { key: "chat.preview.version.rejected", params: counts, behind: false }
    default:
      return { key: "chat.preview.version.own", params: counts, behind: status.behind > 0 }
  }
}

/**
 * The decision row over the preview is there only when there is something to decide or to warn about: a version with
 * changes (or one that was rejected or accepted), a version behind the main site, a conflict, or an agent still working
 * in this chat's copy. Not for the main site, and not for a version without changes that is not behind.
 */
export function decisionRowVisible(status: Pick<VersionStatusLike, "state" | "behind" | "hasCopy"> & { autoApply?: boolean; applyError?: ApplyErrorView | null }, extra: { working: boolean; conflict: boolean }): boolean {
  if (extra.conflict) return true
  if (extra.working && status.hasCopy) return true
  // A project that adds work by itself has nothing to decide: the row is only there to warn
  if (status.autoApply) return !!status.applyError
  if (status.state === "main") return false
  return !(status.state === "unchanged" && versionLabel({ ...status, added: 0, removed: 0 }).behind === false)
}

/** «Принять» and «Отклонить» are offered for a version with changes that has not been rejected. */
export function canAccept(status: Pick<VersionStatusLike, "state" | "autoApply">): boolean {
  return status.state === "version" && !status.autoApply
}

/**
 * The runner's address for the page the preview was on: same path on the new port, so following the chat's own copy
 * does not throw the owner back to the front page. Only a page of a local dev server carries its path over.
 */
export function sameSitePath(runnerUrl: string, previousUrl: string): string {
  try {
    const previous = new URL(previousUrl)
    const next = new URL(runnerUrl)
    if (/^(localhost|127\.0\.0\.1|\[::1\])$/.test(previous.hostname)) {
      next.pathname = previous.pathname
      next.search = previous.search
    }
    return next.toString()
  } catch {
    return runnerUrl
  }
}

/** The port of an address, or null. */
export function portOfUrl(url: string): number | null {
  try {
    const port = Number(new URL(url).port)
    return Number.isInteger(port) && port > 0 ? port : null
  } catch {
    return null
  }
}

/**
 * Should the preview reload by itself now? When the files of the chat's copy changed (the fingerprint moved) or the
 * agent just finished a run. The first status after opening only sets the baseline.
 */
export function shouldAutoReload(previous: { fingerprint: string; working: boolean } | null, next: { fingerprint: string; working: boolean }): "none" | "changed" | "run-ended" {
  if (!previous) return "none"
  if (previous.working && !next.working) return "run-ended"
  return previous.fingerprint !== next.fingerprint ? "changed" : "none"
}
