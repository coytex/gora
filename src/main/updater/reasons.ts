/**
 * Why the detached install helper did not install (or swapped back), as written to `helper-rollback-reason`.
 * The next start decides from the text whether the BUILD is bad (never offered again) or the attempt just failed.
 */

/** The app was still running when the helper's wait ran out (the quit was cancelled, hung or refused). Says nothing about the build. */
export const REASON_DID_NOT_QUIT = "app-did-not-quit"
/** The helper looked at the new bundle and refused it (signature, identifier, Team ID or designated requirement). */
export const REASON_REFUSED = "refused:"
/** A step failed that may well work next time (a move or copy next to the installed app). */
export const REASON_TRANSIENT = "transient:"

/**
 * True when the reason proves the new build is bad: its self-test failed, it was refused after inspection, or it
 * failed its health check after the swap. A missing reason, "did not quit" and "transient" never block a build.
 */
export function reasonBlocksBuild(reason: string | null): boolean {
  if (!reason) return false
  if (reason === REASON_DID_NOT_QUIT || reason.startsWith(REASON_TRANSIENT)) return false
  return true
}
