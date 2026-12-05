/**
 * What the app shows before a project is selected (App.tsx). The Home project is the owner's: a member role
 * (`projects`, `viewer`, a custom one) cannot see it, so waiting for it would hang the screen for ever. Such a device
 * lands on a project it can see, or on a plain "nothing shared with you" state. Kept pure so every branch is a unit test.
 */
export type HomeRole = "loading" | "owner" | "member"

/** `access.me` answered: the owner, a member role, or (a local profile, no server to ask) the owner's own device. */
export function homeRoleOf(me: { data?: unknown; isError: boolean }): HomeRole {
  if (me.data && typeof me.data === "object") return (me.data as { isOwner?: unknown }).isOwner === true ? "owner" : "member"
  return me.isError ? "owner" : "loading"
}

export type HomeGate =
  /** A selected project the device can see: draw the app. */
  | "app"
  /** Still asking (role, project list) or the Home project is on its way: show the spinner. */
  | "wait"
  /** A member device with no selected project, but projects it can see: select the first one. */
  | "pick-visible"
  /** A member device with nothing shared: explain, offer a reload. */
  | "limited"
  /** The Home project was created but this device cannot see it. */
  | "home-hidden"
  /** Waited too long: error with Retry. */
  | "timeout"
  /** `ensureHome` failed: error with its message and Retry. */
  | "error"

export interface HomeGateInput {
  role: HomeRole
  hasValidProject: boolean
  /** Projects this device can see (the list without the internal Home project). */
  visibleCount: number
  projectsLoading: boolean
  ensure: "idle" | "pending" | "success" | "error"
  timedOut: boolean
}

export function decideHomeGate(input: HomeGateInput): HomeGate {
  if (input.hasValidProject) return "app"
  if (input.role === "member") {
    if (input.visibleCount > 0) return "pick-visible"
    if (input.projectsLoading) return input.timedOut ? "timeout" : "wait"
    return "limited"
  }
  if (input.ensure === "error") return "error"
  if (input.role === "owner" && input.ensure === "success" && !input.projectsLoading) return "home-hidden"
  return input.timedOut ? "timeout" : "wait"
}

/** How long the spinner may run before it turns into an error with Retry. */
export const HOME_WAIT_TIMEOUT_MS = 25_000
