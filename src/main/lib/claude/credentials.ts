/**
 * The Claude Code OAuth credential Gora stores: the active account of the
 * account store (lib/claude/accounts.ts). Tokens never leave the main process;
 * the consumers are `createClaudeLaunch` (lib/claude/launch.ts) for chats and
 * subagents, and `getClaudeOAuthToken` for the hub LLM and private execution.
 */
import { getRuntime } from "../../runtime"
import { getExistingClaudeToken } from "../claude-token"
import { getActiveClaudeAccountRow } from "./accounts"

function decryptToken(encrypted: string): string {
  const { secrets } = getRuntime()
  if (!secrets.isAvailable()) {
    return Buffer.from(encrypted, "base64").toString("utf8")
  }
  return secrets.decryptString(Buffer.from(encrypted, "base64"))
}

function activeAccountToken(): string | null {
  try {
    return getActiveClaudeAccountRow()?.oauthToken ?? null
  } catch {
    // No database yet (tests, early startup): no stored credential.
    return null
  }
}

/**
 * Report only credentials explicitly imported into Gora Settings. A token
 * merely discoverable in another CLI store is not a configured Gora provider.
 */
export function hasStoredClaudeCredential(): boolean {
  return Boolean(activeAccountToken())
}

/** The decrypted stored OAuth token of the active account; null when none is connected. */
export function getStoredClaudeOAuthToken(): string | null {
  const encrypted = activeAccountToken()
  if (!encrypted) return null
  try {
    return decryptToken(encrypted)
  } catch {
    return null
  }
}

/**
 * The same stored credential interactive Claude chats use, else the Claude
 * Code CLI's own store (`allowCliFallback`, default on). Used by the hub LLM
 * (life/hub-llm.ts) and private execution (server/private-execution-runtime.ts).
 */
export function getClaudeOAuthToken(options: { allowCliFallback?: boolean } = {}): string | null {
  return getStoredClaudeOAuthToken() ?? (options.allowCliFallback === false ? null : getExistingClaudeToken())
}
