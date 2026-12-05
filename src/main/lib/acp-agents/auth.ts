/**
 * Sign-in state and stored environment values of the spec agents. The values
 * an agent reads from its environment (an API key, an endpoint) are encrypted
 * with the runtime's secret store and kept in the profile's kv, like the
 * environment of a custom ACP agent; only which keys are set is ever shown.
 */
import { existsSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import type { AcpAgentSpec, AcpAuthState } from "../../../shared/acp-agent-spec"
import { getRuntime } from "../../runtime"
import { kv } from "../db/kv"
import { readAcpCaps } from "./capabilities"

const ENV_KEY = (specId: string) => `acp_env:${specId}`

export function readStoredEnv(specId: string): Record<string, string> {
  try {
    const raw = kv.get(ENV_KEY(specId))
    if (!raw) return {}
    const parsed = JSON.parse(getRuntime().secrets.decryptString(Buffer.from(raw, "base64")))
    if (!parsed || typeof parsed !== "object") return {}
    const out: Record<string, string> = {}
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) if (typeof value === "string" && value) out[key] = value
    return out
  } catch {
    return {}
  }
}

/** The env keys a spec accepts (anything else is refused, so a stored value can never name an arbitrary variable). */
export function specEnvKeys(spec: AcpAgentSpec): string[] {
  return spec.auth.flatMap((option) => option.env?.map((field) => field.key) ?? [])
}

/**
 * Stores values for the spec's env fields. An empty string clears that key;
 * a key that is not omitted keeps its stored value.
 */
export function writeStoredEnv(spec: AcpAgentSpec, values: Record<string, string>): void {
  const allowed = new Set(specEnvKeys(spec))
  const merged = { ...readStoredEnv(spec.id) }
  for (const [key, value] of Object.entries(values)) {
    if (!allowed.has(key)) throw new Error(`${key} is not a setting of ${spec.label}.`)
    if (value.trim()) merged[key] = value.trim()
    else delete merged[key]
  }
  if (Object.keys(merged).length === 0) {
    kv.set(ENV_KEY(spec.id), null)
    return
  }
  const { secrets } = getRuntime()
  if (!secrets.isProtected()) throw new Error("Secure storage is unavailable, so the key cannot be saved.")
  kv.set(ENV_KEY(spec.id), secrets.encryptString(JSON.stringify(merged)).toString("base64"))
}

/** Which of the spec's env keys have a stored value (never the values). */
export function storedEnvKeys(spec: AcpAgentSpec): Set<string> {
  return new Set(Object.keys(readStoredEnv(spec.id)))
}

export interface AuthProbeInputs {
  home?: string
  env?: Record<string, string | undefined>
  exists?: (path: string) => boolean
  stored?: Record<string, string>
  /** `session/new` outcome of the last check (capability record). */
  authenticated?: boolean | null
  /** The OpenRouter route is configured (Gora holds the key). */
  openRouter?: boolean
}

/**
 * Whether the agent can be used: a login file exists, a stored or inherited
 * environment key is there, or OpenRouter carries it. The last probe's answer
 * settles what the files cannot show (an agent whose login files are unknown).
 */
export function detectAuthState(spec: AcpAgentSpec, inputs: AuthProbeInputs = {}): AcpAuthState {
  const home = inputs.home ?? homedir()
  const exists = inputs.exists ?? existsSync
  const stored = inputs.stored ?? readStoredEnv(spec.id)
  const env = inputs.env ?? process.env
  for (const option of spec.auth) {
    if (option.kind === "openrouter" && inputs.openRouter) return "signed-in"
    if (option.kind === "login" && option.files?.some((file) => exists(join(home, file)))) return "signed-in"
    if (option.kind === "env" && option.env?.some((field) => !field.optional && stored[field.key])) return "signed-in"
  }
  if (spec.envSignedIn?.some((key) => stored[key] || env[key])) return "signed-in"
  if (inputs.authenticated === true) return "signed-in"
  if (inputs.authenticated === false) return "signed-out"
  return "unknown"
}

/** Auth state of a spec using the cached capability record and the real filesystem. */
export function authStateOf(spec: AcpAgentSpec, options: { openRouter?: boolean } = {}): AcpAuthState {
  return detectAuthState(spec, { authenticated: readAcpCaps(spec.providerId)?.authenticated ?? null, openRouter: options.openRouter })
}

/** True when a thrown message is the agent asking for sign-in (spec pattern, else the generic one). */
export function isSpecAuthError(spec: AcpAgentSpec | null, message: string): boolean {
  const generic = /auth(?:entication)?\s+required|not\s+(?:authenticated|logged\s+in)|unauthori[sz]ed|please\s+log\s*in/i
  if (generic.test(message)) return true
  if (!spec?.authErrorPattern) return false
  try {
    return new RegExp(spec.authErrorPattern, "i").test(message)
  } catch {
    return false
  }
}
