/**
 * Whether a registry agent can run now: its executable is on this machine
 * and it is signed in (or needs no sign-in). The one reading the provider
 * availability, the subagent catalog and the run gate share.
 */
import type { AcpAgentSpec, AcpAuthState } from "../../../shared/acp-agent-spec"
import { isDemoMode } from "../demo"
import { authStateOf } from "./auth"
import { specInstalled } from "./service"

export type SpecAvailabilityReason = "runtime-missing" | "not-configured"

export interface SpecAvailability {
  installed: boolean
  auth: AcpAuthState
  available: boolean
  /** True when the agent can be used but its sign-in was not verified (no login file to show, no check run yet). */
  unverified: boolean
  reason: SpecAvailabilityReason | null
  /** Plain text for the catalog (English; the Settings card has its own wording). */
  detail: string | null
}

/**
 * `openRouter`: Gora holds an OpenRouter key, which carries OpenCode and Qwen Code without any login of their own.
 * An agent whose login cannot be seen from files (Antigravity) stays usable until a check says it is signed out.
 */
export function specAvailability(spec: AcpAgentSpec, options: { openRouter?: boolean } = {}): SpecAvailability {
  if (isDemoMode()) return { installed: true, auth: "signed-in", available: true, unverified: false, reason: null, detail: null }
  const installed = specInstalled(spec)
  const auth = authStateOf(spec, options)
  if (!installed) {
    return { installed, auth, available: false, unverified: false, reason: "runtime-missing", detail: `${spec.label} is not installed. Install it in Settings → ACP agents.` }
  }
  if (auth === "signed-out" && !spec.authOptional) {
    return { installed, auth, available: false, unverified: false, reason: "not-configured", detail: `${spec.label} is not signed in. Sign in or add its key in Settings → ACP agents.` }
  }
  return { installed, auth, available: true, unverified: auth === "unknown" && !spec.authOptional, reason: null, detail: auth === "unknown" && !spec.authOptional ? `${spec.label} sign-in was not verified yet.` : null }
}

/** Throws a readable error when a registry agent cannot run. */
export async function assertSpecAgentAvailable(spec: AcpAgentSpec): Promise<void> {
  const status = specAvailability(spec)
  if (!status.available) throw new Error(status.detail ?? `${spec.label} is not available.`)
}
