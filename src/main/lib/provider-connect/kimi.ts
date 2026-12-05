import { existsSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { delimiter, join } from "node:path"
import { findCommandPath } from "./command-path"
import type { StoredKimiApiCredential } from "../provider-credentials"

/**
 * Kimi Code CLI (`kimi`) keeps OAuth credentials in
 * `$KIMI_CODE_HOME/credentials/*.json` (default `~/.kimi-code`). The legacy
 * Python kimi-cli used `~/.kimi`; both count as signed in.
 */

export interface KimiCliState {
  installed: boolean
  binaryPath: string | null
  loggedIn: boolean
  /** Where `kimi login` stores its credentials. */
  home: string
  legacy: boolean
}

export function kimiHome(env: NodeJS.ProcessEnv = process.env): string {
  return env.KIMI_CODE_HOME?.trim() || join(homedir(), ".kimi-code")
}

function hasCredentialFiles(dir: string): boolean {
  try {
    if (!existsSync(dir) || !statSync(dir).isDirectory()) return false
    return readdirSync(dir).some((name) => {
      if (!name.endsWith(".json")) return false
      try {
        const credential = JSON.parse(readFileSync(join(dir, name), "utf8"))
        const token = (value: unknown) => typeof value === "string" && value.trim().length > 0
        // Empty credential placeholders survive logout/failed login. Refresh tokens
        // permit renewed access, so an expired access token alone is insufficient.
        if (token(credential.refresh_token)) return true
        if (!token(credential.access_token)) return false
        const expiry = credential.expires_at
        if (typeof expiry !== "number" || !Number.isFinite(expiry)) return true
        const expiryMs = expiry > 100000000000 ? expiry : expiry * 1000
        return expiryMs > Date.now()
      } catch { return false }
    })
  } catch {
    return false
  }
}

/** Official installer uses home/bin, which desktop GUI PATH may omit. */
export function resolveKimiBinaryPath(env: NodeJS.ProcessEnv = process.env): string | null {
  return findCommandPath("kimi", [env.PATH ?? process.env.PATH ?? "", join(kimiHome(env), "bin")].join(delimiter))
}

export function detectKimiCliState(env: NodeJS.ProcessEnv = process.env): KimiCliState {
  const binaryPath = resolveKimiBinaryPath(env)
  const home = kimiHome(env)
  const legacyHome = join(homedir(), ".kimi")
  const modern = hasCredentialFiles(join(home, "credentials"))
  const legacy =
    !modern &&
    (existsSync(join(legacyHome, "credentials")) ||
      existsSync(join(legacyHome, "config.toml")) ||
      existsSync(join(legacyHome, "config.json")))
  return {
    installed: Boolean(binaryPath),
    binaryPath,
    loggedIn: modern || legacy,
    home,
    legacy,
  }
}

/**
 * Signs Kimi out on this computer by removing the OAuth credential files that
 * `kimi login` wrote. Config, sessions and MCP settings are left untouched.
 */
export function signOutKimiCli(env: NodeJS.ProcessEnv = process.env): { removed: number } {
  const dir = join(kimiHome(env), "credentials")
  let removed = 0
  try {
    for (const name of readdirSync(dir)) {
      if (!name.endsWith(".json")) continue
      rmSync(join(dir, name), { force: true })
      removed++
    }
  } catch {
    // Nothing to remove.
  }
  return { removed }
}

/**
 * Env for `kimi acp` when the user entered a Moonshot API key in Gora. The
 * `KIMI_MODEL_*` family overrides the configured model for that process only,
 * so the user's own Kimi config is never rewritten.
 */
export function kimiApiKeyEnv(credential: StoredKimiApiCredential | undefined): Record<string, string> {
  if (!credential?.apiKey) return {}
  return {
    KIMI_MODEL_PROVIDER_TYPE: "kimi",
    KIMI_MODEL_NAME: credential.model,
    KIMI_MODEL_API_KEY: credential.apiKey,
    KIMI_MODEL_BASE_URL: credential.baseUrl,
  }
}
