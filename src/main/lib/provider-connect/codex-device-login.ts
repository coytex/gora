import type { StartLoginSessionOptions } from "./login-sessions"
import { lastMeaningfulLine } from "./login-sessions"

/**
 * `codex login --device-auth` (codex-cli ≥ 0.160) as a login session. Unlike
 * `codex login`, which redirects the browser to a loopback port of the machine
 * running the CLI, device auth works when that machine is a headless server:
 * the CLI prints
 *
 *   Follow these steps to sign in with ChatGPT using device code authorization:
 *   1. Open this link in your browser and sign in to your account
 *      https://auth.openai.com/codex/device
 *   2. Enter this one-time code
 *      ABCD-EFGHI
 *   Successfully logged in
 *
 * LoginSessionManager extracts the URL and the code for the renderer; the
 * device opens the URL (split `providerConnect.openUrl`); completion is the
 * CLI's success line or exit code 0, confirmed with `codex login status`
 * (`checkLoggedIn`) so a silent failure never reads as connected.
 */
export interface CodexDeviceLoginDeps {
  command: string
  env: Record<string, string>
  cwd: string
  /** `codex login status` reports a ChatGPT login (cache dropped first). */
  checkLoggedIn: () => Promise<boolean>
  onSuccess?: () => Promise<void> | void
  timeoutMs?: number
}

export const CODEX_DEVICE_LOGIN_ARGS = ["login", "--device-auth"] as const

const SUCCESS_RE = /successfully logged in/i

/** The CLI reported the login succeeded (it exits right after). */
export function detectCodexDeviceLoginSuccess(text: string): boolean {
  return SUCCESS_RE.test(text)
}

/** A readable reason for a failed device-auth attempt, when the output has one. */
export function codexDeviceLoginError(text: string, exitCode: number | null): string {
  if (/device auth timed out/i.test(text)) return "The one-time code expired before it was entered. Start again."
  if (/device code login is not enabled/i.test(text)) {
    return "Device-code sign-in is not enabled for this Codex server. Use an API key instead."
  }
  if (/unexpected argument|unrecognized|unknown (option|argument)/i.test(text) && /device-auth/.test(text)) {
    return "This Codex CLI has no `codex login --device-auth`; update codex-cli to 0.160 or newer."
  }
  const line = lastMeaningfulLine(text.replace(/^\s*\d\.\s.*$/gm, ""))
  return line ?? `Codex sign-in ended (code ${exitCode ?? "unknown"}).`
}

const NOT_CONFIRMED = "Codex reported success, but `codex login status` shows no ChatGPT login. Try again."

export function codexDeviceLoginSessionOptions(deps: CodexDeviceLoginDeps): StartLoginSessionOptions {
  const confirm = async (): Promise<void> => {
    if (!(await deps.checkLoggedIn())) throw new Error(NOT_CONFIRMED)
  }
  return {
    kind: "codex-device-login",
    providerKey: "codex",
    title: "Sign in with ChatGPT",
    command: deps.command,
    args: [...CODEX_DEVICE_LOGIN_ARGS],
    env: deps.env,
    cwd: deps.cwd,
    timeoutMs: deps.timeoutMs ?? 16 * 60_000,
    detect: ({ text }) => (detectCodexDeviceLoginSuccess(text) ? "logged-in" : null),
    onComplete: confirm,
    onExit: async (exitCode, { text }) => {
      if (exitCode === 0 || detectCodexDeviceLoginSuccess(text)) {
        return (await deps.checkLoggedIn()) ? null : NOT_CONFIRMED
      }
      return codexDeviceLoginError(text, exitCode)
    },
    onSuccess: deps.onSuccess,
  }
}
