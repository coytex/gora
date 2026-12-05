/**
 * Which providers Gora can run on right now and how to read each one's
 * limits. Read-only towards every credential: tokens are used as they are
 * (an expired Kimi CLI token is not refreshed here; the next Kimi run does).
 *
 *  - Claude subscription: `GET api.anthropic.com/api/oauth/usage` with the
 *    stored OAuth token (what Claude Code's `/usage` reads). A long-lived
 *    `setup-token` may lack the profile scope; then the runs' rate-limit
 *    events are the only source.
 *  - Codex (ChatGPT login): `codex app-server` → `account/rateLimits/read`.
 *  - Kimi Code login: `GET {base}/usages`; Moonshot API key: balance.
 *  - OpenRouter keys: `GET /api/v1/key` (+ `/credits`).
 *  - Local OpenAI-compatible endpoints: no limits.
 */
import { existsSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { isOpenRouterBaseUrl } from "../../../shared/openrouter"
import {
  parseClaudeOAuthUsage,
  parseCodexRateLimits,
  parseKimiUsage,
  parseMoonshotBalance,
  parseOpenRouterKey,
} from "../../../shared/usage-limits-parse"
import { getRuntime } from "../../runtime"
import { getActiveClaudeAccount, listClaudeAccounts } from "../claude/accounts"
import { getStoredClaudeOAuthToken } from "../claude/credentials"
import { resolveBundledCodexCliPath } from "../codex-cli"
import { kimiHome } from "../provider-connect/kimi"
import { getProviderCredentialService } from "../provider-credentials"
import { isCodexSignedOutError, readCodexRateLimits } from "./codex-app-server"
import type { LimitsDescriptor, LimitsUpdate } from "./service"

const MINUTE = 60_000
type Fetch = typeof fetch

export class HttpStatusError extends Error {
  /** The provider's `Retry-After`, when it sent one (ms). */
  constructor(readonly status: number, message: string, readonly retryAfterMs: number | null = null) {
    super(message)
    this.name = "HttpStatusError"
  }
}

/** `Retry-After`: seconds, or an HTTP date. */
export function parseRetryAfter(value: string | null | undefined, now: number = Date.now()): number | null {
  const text = value?.trim()
  if (!text) return null
  if (/^\d+(\.\d+)?$/.test(text)) return Math.round(Number(text) * 1000)
  const at = Date.parse(text)
  return Number.isFinite(at) && at > now ? at - now : null
}

async function getJson(fetchImpl: Fetch, url: string, headers: Record<string, string>, timeoutMs = 8000): Promise<unknown> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetchImpl(url, { headers: { Accept: "application/json", ...headers }, signal: controller.signal })
    if (!response.ok) throw new HttpStatusError(response.status, `HTTP ${response.status} from ${new URL(url).host}`, parseRetryAfter(response.headers?.get("retry-after")))
    return await response.json()
  } finally {
    clearTimeout(timer)
  }
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** Hosts that are this machine, its LAN or a container next to it. */
export function isLocalBaseUrl(baseUrl: string): boolean {
  let host: string
  try {
    host = new URL(baseUrl).hostname.toLowerCase().replace(/^\[|\]$/g, "")
  } catch {
    return false
  }
  if (host === "localhost" || host === "::1" || host === "host.docker.internal" || !host.includes(".")) return true
  if (/\.(localhost|local|internal|lan|home\.arpa)$/.test(host)) return true
  const v4 = host.match(/^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/)
  if (!v4) return false
  const a = Number(v4[1])
  const b = Number(v4[2])
  return a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 100 && b >= 64 && b <= 127)
}

// ── Pollers ───────────────────────────────────────────────────────────────

export function pollClaudeOAuthUsage(token: string, fetchImpl: Fetch = fetch): () => Promise<LimitsUpdate> {
  return async () => {
    try {
      const payload = await getJson(fetchImpl, "https://api.anthropic.com/api/oauth/usage", {
        Authorization: `Bearer ${token}`,
        "anthropic-beta": "oauth-2025-04-20",
        "Content-Type": "application/json",
      })
      const windows = parseClaudeOAuthUsage(payload)
      return windows.length ? { source: "poll", windows, replaceWindows: true } : { source: "poll", note: null }
    } catch (error) {
      // 401/403: the token cannot read usage (setup-token scope). Run events still work.
      if (error instanceof HttpStatusError && (error.status === 401 || error.status === 403)) return { source: "poll", note: "percent-unavailable", error: `oauth usage: ${error.message}` }
      throw error
    }
  }
}

export function pollOpenRouter(apiKey: string, fetchImpl: Fetch = fetch): () => Promise<LimitsUpdate> {
  return async () => {
    const headers = { Authorization: `Bearer ${apiKey}` }
    const key = await getJson(fetchImpl, "https://openrouter.ai/api/v1/key", headers)
    const credits = await getJson(fetchImpl, "https://openrouter.ai/api/v1/credits", headers).catch(() => undefined)
    return { source: "poll", credits: parseOpenRouterKey(key, credits) }
  }
}

export function pollMoonshotBalance(apiKey: string, baseUrl: string, fetchImpl: Fetch = fetch): () => Promise<LimitsUpdate> {
  return async () => {
    const root = baseUrl.replace(/\/+$/, "")
    const payload = await getJson(fetchImpl, `${root}/users/me/balance`, { Authorization: `Bearer ${apiKey}` })
    return { source: "poll", credits: parseMoonshotBalance(payload, root) }
  }
}

/** The Kimi Code CLI's own login (`~/.kimi-code/credentials/kimi-code.json`) and base URL. */
export function readKimiCliLogin(home: string, now: number): { accessToken: string | null; expired: boolean; baseUrl: string } | null {
  const file = join(home, "credentials", "kimi-code.json")
  if (!existsSync(file)) return null
  let baseUrl = process.env.KIMI_CODE_BASE_URL?.trim() || "https://api.kimi.com/coding/v1"
  try {
    const config = readFileSync(join(home, "config.toml"), "utf8")
    const section = config.split(/^\[/m).find((part) => part.startsWith('providers."managed:kimi-code"]'))
    const configured = section?.match(/^base_url\s*=\s*"([^"]+)"/m)?.[1]
    if (configured) baseUrl = configured
  } catch { /* defaults */ }
  try {
    const credential = JSON.parse(readFileSync(file, "utf8")) as { access_token?: unknown; expires_at?: unknown }
    const token = typeof credential.access_token === "string" && credential.access_token ? credential.access_token : null
    const expiresAt = typeof credential.expires_at === "number" ? (credential.expires_at < 1e11 ? credential.expires_at * 1000 : credential.expires_at) : null
    return { accessToken: token, expired: !token || (expiresAt != null && expiresAt <= now + 30_000), baseUrl }
  } catch {
    return { accessToken: null, expired: true, baseUrl }
  }
}

export function pollKimiCli(home: string, fetchImpl: Fetch = fetch, now: () => number = Date.now): () => Promise<LimitsUpdate> {
  return async () => {
    const login = readKimiCliLogin(home, now())
    // The CLI refreshes its 15-minute token during runs; Gora never does.
    if (!login?.accessToken || login.expired) return { source: "poll", note: "token-expired" }
    try {
      const payload = await getJson(fetchImpl, `${login.baseUrl.replace(/\/+$/, "")}/usages`, { Authorization: `Bearer ${login.accessToken}` })
      const { windows, credits } = parseKimiUsage(payload)
      return { source: "poll", windows, replaceWindows: true, credits }
    } catch (error) {
      if (error instanceof HttpStatusError && error.status === 401) return { source: "poll", note: "token-expired" }
      throw error
    }
  }
}

export function codexHomeDir(): string {
  return process.env.CODEX_HOME?.trim() || join(homedir(), ".codex")
}

export function pollCodexAppServer(): () => Promise<LimitsUpdate> {
  return async () => {
    try {
      const reading = await readCodexRateLimits({
        command: resolveBundledCodexCliPath(),
        env: { ...process.env, RUST_LOG: "off" },
        clientVersion: getRuntime().host.version,
      })
      const parsed = parseCodexRateLimits(reading.rateLimits)
      return {
        source: "poll",
        windows: parsed.windows,
        replaceWindows: true,
        credits: parsed.credits,
        plan: parsed.plan ?? reading.account?.planType ?? null,
        account: reading.account?.email ?? null,
        ...(parsed.reached ? {} : { blockedUntil: null }),
      }
    } catch (error) {
      if (isCodexSignedOutError(error)) return { source: "poll", note: "unsupported", error: errorText(error) }
      throw error
    }
  }
}

// ── What is configured ────────────────────────────────────────────────────

export interface DescribeDeps {
  fetchImpl?: Fetch
  now?: () => number
  /** Runs per provider in the last week (cursor/opencode/qwen get a card only when used). */
  recentProviders?: () => Set<string>
}

export async function describeConfiguredProviders(deps: DescribeDeps = {}): Promise<LimitsDescriptor[]> {
  const fetchImpl = deps.fetchImpl ?? fetch
  const secrets = await getProviderCredentialService().getSecrets()
  const out: LimitsDescriptor[] = []

  // Claude subscription accounts. A custom endpoint takes over Claude chats.
  const custom = secrets.customModel ?? null
  const active = getActiveClaudeAccount()
  for (const account of listClaudeAccounts()) {
    const isActive = account.id === active?.id
    const token = isActive && !custom ? getStoredClaudeOAuthToken() : null
    out.push({
      key: `claude:${account.id}`,
      family: "claude",
      label: "Claude",
      account: account.displayName && account.displayName !== "Anthropic Account" ? account.displayName : account.email,
      providerIds: isActive && !custom ? ["claude-code"] : [],
      ...(token ? { poll: pollClaudeOAuthUsage(token, fetchImpl), pollEveryMs: 5 * MINUTE } : {}),
    })
  }
  if (custom?.token && custom.baseUrl) {
    const openRouter = isOpenRouterBaseUrl(custom.baseUrl)
    const local = !openRouter && isLocalBaseUrl(custom.baseUrl)
    out.push({
      key: "custom-model",
      family: openRouter ? "openrouter" : local ? "local" : "openai-compatible",
      label: openRouter ? "OpenRouter" : safeHost(custom.baseUrl),
      account: custom.model ?? null,
      providerIds: ["claude-code"],
      note: local ? "local" : openRouter ? null : "unsupported",
      ...(openRouter ? { poll: pollOpenRouter(custom.token, fetchImpl), pollEveryMs: 10 * MINUTE } : {}),
    })
  }

  // Codex: the ChatGPT login of the bundled CLI, or an API key (no limits API).
  const codexLogin = existsSync(join(codexHomeDir(), "auth.json"))
  if (secrets.codexApiKey || codexLogin) {
    out.push({
      key: "codex",
      family: "codex",
      label: "Codex",
      account: null,
      providerIds: ["codex"],
      ...(secrets.codexApiKey ? { note: "unsupported" as const } : { poll: pollCodexAppServer(), pollEveryMs: 10 * MINUTE }),
    })
  }

  // Kimi: a Moonshot API key in Gora wins over the CLI login.
  const kimiKey = secrets.kimi?.apiKey ? secrets.kimi : null
  const kimiLogin = kimiKey ? null : readKimiCliLogin(kimiHome(), (deps.now ?? Date.now)())
  if (kimiKey || kimiLogin) {
    out.push({
      key: "kimi",
      family: kimiKey ? "moonshot" : "kimi",
      label: "Kimi",
      account: null,
      providerIds: ["kimi"],
      ...(kimiKey
        ? { poll: pollMoonshotBalance(kimiKey.apiKey, kimiKey.baseUrl, fetchImpl), pollEveryMs: 15 * MINUTE }
        : { poll: pollKimiCli(kimiHome(), fetchImpl, deps.now), pollEveryMs: 5 * MINUTE }),
    })
  }

  // OpenAI-compatible endpoints from Settings → Providers.
  for (const provider of secrets.openaiCompatible ?? []) {
    if (!provider.enabled) continue
    const openRouter = isOpenRouterBaseUrl(provider.baseUrl)
    const local = !openRouter && isLocalBaseUrl(provider.baseUrl)
    out.push({
      key: provider.id,
      family: openRouter ? "openrouter" : local ? "local" : "openai-compatible",
      label: provider.name,
      account: null,
      providerIds: [provider.id],
      note: local ? "local" : openRouter && provider.apiKey ? null : "unsupported",
      ...(openRouter && provider.apiKey ? { poll: pollOpenRouter(provider.apiKey, fetchImpl), pollEveryMs: 10 * MINUTE } : {}),
    })
  }

  // Agents with no limits API: a card (estimate only) once they were used.
  const recent = deps.recentProviders?.() ?? new Set<string>()
  for (const [id, label] of [["cursor", "Cursor"], ["opencode", "OpenCode"], ["qwen", "Qwen Code"]] as const) {
    if (id === "cursor" ? secrets.cursorApiKey || recent.has(id) : recent.has(id)) {
      out.push({ key: id, family: id, label, account: null, providerIds: [id], note: "unsupported" })
    }
  }
  return out
}

function safeHost(baseUrl: string): string {
  try {
    return new URL(baseUrl).host
  } catch {
    return baseUrl
  }
}
