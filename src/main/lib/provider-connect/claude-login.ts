import type { StartLoginSessionOptions } from "./login-sessions"
import { lastMeaningfulLine } from "./login-sessions"
import { extractClaudeOAuthToken } from "./terminal-text"

/**
 * `claude setup-token` as a login session. The CLI prints the authorization
 * URL (the device opens it — on the Mac through `providerConnect.openUrl`),
 * waits for the pasted code, then prints a long-lived `sk-ant-oat01-…` token.
 * `store` persists that token in the credential store of the process that
 * runs the session (the server, in server mode); the session view never shows
 * it (LoginSessionManager redacts the output).
 */
export interface ClaudeSetupTokenDeps {
  command: string
  env: Record<string, string>
  cwd: string
  store: (token: string) => Promise<void> | void
  onSuccess?: () => Promise<void> | void
  timeoutMs?: number
}

/** The environment for `setup-token`: a token or key present would short-circuit the sign-in. */
export function claudeSetupTokenEnv(env: Record<string, string>): Record<string, string> {
  const clean = { ...env }
  delete clean.CLAUDE_CODE_OAUTH_TOKEN
  delete clean.ANTHROPIC_API_KEY
  delete clean.ANTHROPIC_AUTH_TOKEN
  return clean
}

export function claudeSetupTokenSessionOptions(deps: ClaudeSetupTokenDeps): StartLoginSessionOptions {
  return {
    kind: "claude-login",
    providerKey: "claude-code",
    title: "Sign in with Claude",
    command: deps.command,
    args: ["setup-token"],
    env: claudeSetupTokenEnv(deps.env),
    cwd: deps.cwd,
    timeoutMs: deps.timeoutMs ?? 15 * 60_000,
    detect: ({ text }) => extractClaudeOAuthToken(text),
    detectError: ({ text }) => {
      const match = text.match(/OAuth error:\s*([^\n]*)/)
      return match
        ? `Claude did not accept that code (${match[1]!.trim() || "unknown error"}). Start again and paste the newest code.`
        : null
    },
    onComplete: (token) => deps.store(token),
    onExit: async (exitCode, { text }) => {
      // setup-token never exits 0 without printing the token we detect.
      const token = extractClaudeOAuthToken(text)
      if (token) {
        await deps.store(token)
        return null
      }
      return lastMeaningfulLine(text) ?? `Claude sign-in ended (code ${exitCode}).`
    },
    onSuccess: deps.onSuccess,
  }
}
