/**
 * Scanner gaps, receiving side (the vendor's server): rate limits and the merge of what installs report.
 * The HTTP route is `src/server/scanner-gaps-http.ts`; it is off unless `GORA_ACCEPT_SCANNER_GAPS=1`.
 */
import { basename } from "node:path"
import type { KvSqlite } from "../db/kv"
import { upstreamExamplePayloadSchema, upstreamPayloadSchema, type UpstreamExamplePayload, type UpstreamPayload } from "../../../shared/structure-gaps"
import { applyRemoteExample, applyRemotePatterns } from "./scanner-gaps"

export const ACCEPT_ENV = "GORA_ACCEPT_SCANNER_GAPS"
export const acceptsScannerGaps = (env: NodeJS.ProcessEnv = process.env): boolean => env[ACCEPT_ENV] === "1"

/** Fixed-window counter in memory, per key. */
export class RateLimiter {
  private readonly hits = new Map<string, { start: number; n: number }>()
  constructor(private readonly limit: number, private readonly windowMs: number, private readonly maxKeys = 10_000) {}
  /** True when the call is within the limit (and counts). */
  take(key: string, now: number = Date.now()): boolean {
    const h = this.hits.get(key)
    if (!h || now - h.start >= this.windowMs) {
      if (this.hits.size >= this.maxKeys) this.prune(now)
      this.hits.set(key, { start: now, n: 1 })
      return true
    }
    if (h.n >= this.limit) return false
    h.n += 1
    return true
  }
  /** Seconds until the key's window ends. */
  retryAfter(key: string, now: number = Date.now()): number {
    const h = this.hits.get(key)
    return h ? Math.max(1, Math.ceil((h.start + this.windowMs - now) / 1000)) : 1
  }
  private prune(now: number): void {
    for (const [k, h] of this.hits) if (now - h.start >= this.windowMs) this.hits.delete(k)
    if (this.hits.size >= this.maxKeys) this.hits.clear()
  }
}

export type ReceiveResult = { ok: true; accepted: number } | { ok: false; status: 400 | 429; error: string; retryAfter?: number }

export interface Receiver {
  patterns(raw: unknown, ip: string): ReceiveResult
  example(raw: unknown, ip: string): ReceiveResult
}

/** Per install and per IP, patterns and examples counted apart. */
export function createReceiver(deps: { sqlite?: KvSqlite; now?: () => number; perInstall?: number; perIp?: number; windowMs?: number } = {}): Receiver {
  const windowMs = deps.windowMs ?? 3600_000
  const installs = new Limiters(deps.perInstall ?? 12, windowMs)
  const ips = new Limiters(deps.perIp ?? 60, windowMs)
  const now = () => (deps.now ?? Date.now)()

  function limited(kind: "p" | "e", installId: string, ip: string): ReceiveResult | null {
    const t = now()
    const ipKey = `${kind}:${ip}`
    const idKey = `${kind}:${installId}`
    // the cheaper check first, so a flood from one address does not eat an install's budget
    if (!ips.of(kind).take(ipKey, t)) return { ok: false, status: 429, error: "rate_limited", retryAfter: ips.of(kind).retryAfter(ipKey, t) }
    if (!installs.of(kind).take(idKey, t)) return { ok: false, status: 429, error: "rate_limited", retryAfter: installs.of(kind).retryAfter(idKey, t) }
    return null
  }

  return {
    patterns(raw, ip) {
      const parsed = upstreamPatternPayload(raw)
      if (!parsed) return { ok: false, status: 400, error: "invalid_payload" }
      const blocked = limited("p", parsed.installId, ip)
      if (blocked) return blocked
      return { ok: true, accepted: applyRemotePatterns(parsed.installId, parsed.patterns, deps.sqlite, now()) }
    },
    example(raw, ip) {
      const parsed = upstreamExamplePayload(raw)
      if (!parsed) return { ok: false, status: 400, error: "invalid_payload" }
      const blocked = limited("e", parsed.installId, ip)
      if (blocked) return blocked
      applyRemoteExample(parsed.installId, { id: parsed.id, kind: parsed.kind, language: parsed.language, stacks: parsed.stacks, signature: parsed.signature, count: 0, projects: 0, file: basename(parsed.example.file), snippet: parsed.example.snippet }, deps.sqlite, now())
      return { ok: true, accepted: 1 }
    },
  }
}

class Limiters {
  private readonly p: RateLimiter
  private readonly e: RateLimiter
  constructor(limit: number, windowMs: number) {
    this.p = new RateLimiter(limit, windowMs)
    this.e = new RateLimiter(limit * 4, windowMs)
  }
  of(kind: "p" | "e"): RateLimiter { return kind === "p" ? this.p : this.e }
}

function upstreamPatternPayload(raw: unknown): UpstreamPayload | null {
  const r = upstreamPayloadSchema.safeParse(raw)
  return r.success ? r.data : null
}
function upstreamExamplePayload(raw: unknown): UpstreamExamplePayload | null {
  const r = upstreamExamplePayloadSchema.safeParse(raw)
  return r.success ? r.data : null
}
