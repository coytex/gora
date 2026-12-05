import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { isLocalBaseUrl, pollClaudeOAuthUsage, pollKimiCli, pollOpenRouter, readKimiCliLogin } from "../sources"

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

type Call = { url: string; headers: Record<string, string> }
function fakeFetch(routes: Record<string, { status?: number; body: unknown }>, calls: Call[] = []): typeof fetch {
  return (async (input: string | URL, init?: RequestInit) => {
    const url = String(input)
    calls.push({ url, headers: (init?.headers ?? {}) as Record<string, string> })
    const route = routes[url]
    if (!route) return new Response("not found", { status: 404 })
    return new Response(JSON.stringify(route.body), { status: route.status ?? 200, headers: { "Content-Type": "application/json" } })
  }) as typeof fetch
}

function kimiHome(credential: Record<string, unknown>, config = ""): string {
  const home = mkdtempSync(join(tmpdir(), "gora-kimi-"))
  dirs.push(home)
  mkdirSync(join(home, "credentials"))
  writeFileSync(join(home, "credentials", "kimi-code.json"), JSON.stringify(credential))
  if (config) writeFileSync(join(home, "config.toml"), config)
  return home
}

describe("limit sources", () => {
  it("knows local endpoints", () => {
    expect(["http://localhost:4000/v1", "http://127.0.0.1:11434", "http://litellm:4000/v1", "http://192.168.1.5:8080", "http://llm.internal/v1", "http://host.docker.internal:1234"].map(isLocalBaseUrl)).toEqual([true, true, true, true, true, true])
    expect(["https://openrouter.ai/api/v1", "https://api.moonshot.ai/v1", "not a url"].map(isLocalBaseUrl)).toEqual([false, false, false])
  })

  it("reads Claude /api/oauth/usage and tolerates a token without the profile scope", async () => {
    const calls: Call[] = []
    const ok = pollClaudeOAuthUsage("tok", fakeFetch({ "https://api.anthropic.com/api/oauth/usage": { body: { five_hour: { utilization: 12, resets_at: "2026-11-09T12:00:00Z" } } } }, calls))
    expect(await ok()).toMatchObject({ source: "poll", replaceWindows: true, windows: [{ id: "five_hour", usedPercent: 12 }] })
    expect(calls[0]!.headers).toMatchObject({ Authorization: "Bearer tok", "anthropic-beta": "oauth-2025-04-20" })
    const denied = pollClaudeOAuthUsage("tok", fakeFetch({ "https://api.anthropic.com/api/oauth/usage": { status: 403, body: { error: "scope" } } }))
    expect(await denied()).toMatchObject({ source: "poll", note: "percent-unavailable", error: expect.stringContaining("403") })
    const down = pollClaudeOAuthUsage("tok", fakeFetch({ "https://api.anthropic.com/api/oauth/usage": { status: 500, body: {} } }))
    await expect(down()).rejects.toThrow(/HTTP 500/)
  })

  it("reads an OpenRouter key and the account balance", async () => {
    const poll = pollOpenRouter("sk-or", fakeFetch({
      "https://openrouter.ai/api/v1/key": { body: { data: { limit: null, usage: 2 } } },
      "https://openrouter.ai/api/v1/credits": { body: { data: { total_credits: 10, total_usage: 2 } } },
    }))
    expect(await poll()).toEqual({ source: "poll", credits: { unit: "usd", limit: 10, used: 2, remaining: 8 } })
  })

  it("uses the Kimi CLI's own token only while it is fresh, from its configured base URL", async () => {
    const now = Date.UTC(2026, 10, 9, 9, 0)
    const config = '[providers."managed:kimi-code"]\ntype = "kimi"\nbase_url = "https://api.kimi.example/coding/v1"\n'
    const fresh = kimiHome({ access_token: "a", refresh_token: "r", expires_at: now / 1000 + 600 }, config)
    expect(readKimiCliLogin(fresh, now)).toEqual({ accessToken: "a", expired: false, baseUrl: "https://api.kimi.example/coding/v1" })
    const calls: Call[] = []
    const poll = pollKimiCli(fresh, fakeFetch({ "https://api.kimi.example/coding/v1/usages": { body: { usages: { limit_5h: { used_ratio: 0.4, reset_time: "2026-11-09T12:00:00Z" } } } } }, calls), () => now)
    expect(await poll()).toMatchObject({ windows: [{ id: "limit_5h", usedPercent: 40 }] })
    expect(calls[0]!.headers.Authorization).toBe("Bearer a")

    const stale = kimiHome({ access_token: "a", refresh_token: "r", expires_at: now / 1000 - 60 })
    const noCall: Call[] = []
    expect(await pollKimiCli(stale, fakeFetch({}, noCall), () => now)()).toEqual({ source: "poll", note: "token-expired" })
    expect(noCall).toEqual([])
  })
})

describe("Claude usage poll errors", () => {

  it("asks Claude's usage endpoint with the stored token and surfaces a 429 with its Retry-After", async () => {
    const limited = (async () => new Response("{}", { status: 429, headers: { "retry-after": "2900" } })) as unknown as typeof fetch
    await expect(pollClaudeOAuthUsage("tok", limited)()).rejects.toMatchObject({ status: 429, retryAfterMs: 2_900_000 })
  })
})
