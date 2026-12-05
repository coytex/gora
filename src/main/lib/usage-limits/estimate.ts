/**
 * Gora's own estimate of what each provider consumed: the usage metadata its
 * runs recorded (`message-metadata` run events: totalTokens / input+output,
 * Claude's totalCostUsd), summed over the last 5 hours, today and 7 days.
 * A fallback for providers that report no limits, never a quota by itself.
 */
import type { LimitEstimate } from "../../../shared/usage-limits"

interface SqliteLike {
  prepare(sql: string): { all(...params: unknown[]): unknown[] }
}

const HOUR = 3_600_000

function startOfLocalDay(now: number): number {
  const date = new Date(now)
  date.setHours(0, 0, 0, 0)
  return date.getTime()
}

function tokensOf(payload: string): { tokens: number; cost: number | null } | null {
  try {
    const meta = (JSON.parse(payload) as { messageMetadata?: Record<string, unknown> }).messageMetadata
    if (!meta) return null
    const n = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0)
    const tokens = n(meta.totalTokens) || n(meta.inputTokens) + n(meta.outputTokens)
    if (!tokens) return null
    const cost = typeof meta.totalCostUsd === "number" && Number.isFinite(meta.totalCostUsd) ? meta.totalCostUsd : null
    return { tokens, cost }
  } catch {
    return null
  }
}

/** Per chat provider id (`runs.provider`). */
export function estimateUsageByProvider(sqlite: SqliteLike, now: number): Map<string, LimitEstimate> {
  const weekAgo = now - 7 * 24 * HOUR
  const fiveHoursAgo = now - 5 * HOUR
  const dayStart = startOfLocalDay(now)
  const out = new Map<string, LimitEstimate>()
  const entry = (provider: string) => {
    let value = out.get(provider)
    if (!value) {
      value = { tokens5h: 0, tokensDay: 0, tokensWeek: 0, costUsdWeek: null, runsWeek: 0 }
      out.set(provider, value)
    }
    return value
  }
  const runs = sqlite.prepare("SELECT provider, COUNT(*) AS n FROM runs WHERE created_at >= ? GROUP BY provider").all(weekAgo) as Array<{ provider: string; n: number }>
  for (const row of runs) entry(row.provider).runsWeek = row.n
  // The last usage-bearing metadata event of each run is its total.
  const rows = sqlite.prepare(
    `SELECT r.id AS id, r.provider AS provider, r.created_at AS createdAt, e.payload AS payload
       FROM runs r JOIN run_events e ON e.run_id = r.id
      WHERE r.created_at >= ? AND e.type = 'message-metadata' AND e.payload LIKE '%Tokens%'
      ORDER BY r.id, e.seq`,
  ).all(weekAgo) as Array<{ id: string; provider: string; createdAt: number; payload: string }>
  const perRun = new Map<string, { provider: string; createdAt: number; tokens: number; cost: number | null }>()
  for (const row of rows) {
    const usage = tokensOf(row.payload)
    if (usage) perRun.set(row.id, { provider: row.provider, createdAt: row.createdAt, ...usage })
  }
  for (const run of perRun.values()) {
    const value = entry(run.provider)
    value.tokensWeek += run.tokens
    if (run.createdAt >= dayStart) value.tokensDay += run.tokens
    if (run.createdAt >= fiveHoursAgo) value.tokens5h += run.tokens
    if (run.cost != null) value.costUsdWeek = (value.costUsdWeek ?? 0) + run.cost
  }
  return out
}
