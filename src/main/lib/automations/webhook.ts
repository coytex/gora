/**
 * `POST /hooks/automations/<token>`: the incoming webhook of an automation.
 * The only credential is the token in the path: the owner generates it for
 * one automation, sees it once, can replace or revoke it; the server keeps its
 * SHA-256 only. The body (at most 16 KB) is handed to the agent as data, in a
 * fenced block it cannot break out of (./fence.ts).
 *
 * Limits. No budget is shared between callers, so nobody can lock the others
 * out: requests with a wrong token count against the address they come from
 * (past the budget that address gets 429, a valid token from it still works),
 * and each automation has its own budget of accepted requests. Starts are
 * spaced out per automation by the runner on top of that.
 */
import type { IncomingMessage, ServerResponse } from "node:http"
import { AUTOMATION_HOOK_PREFIX } from "../../../shared/automations/types"
import type { Automation } from "../db/schema"
import { fence } from "./fence"
import type { FireResult } from "./runner"

const MAX_BODY = 16 * 1024
const SHOWN_BODY = 4 * 1024
const WINDOW_MS = 60_000
/** Wrong-token requests one address may make a minute. */
const MISSES_PER_ADDRESS = 20
/** Requests one automation's address takes a minute. */
const HITS_PER_AUTOMATION = 30
/** The counters are dropped when this many keys pile up inside one window (a flood of addresses). */
const MAX_KEYS = 10_000

export interface WebhookDeps {
  find: (token: string) => Automation | null
  fire: (automationId: string, context: string | null) => Promise<FireResult>
  now?: () => number
}

function send(res: ServerResponse, status: number, body: Record<string, unknown>): void {
  const payload = JSON.stringify(body)
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Content-Length": String(Buffer.byteLength(payload)), "Cache-Control": "no-store" })
  res.end(payload)
}

function readBody(req: IncomingMessage): Promise<string | null> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = []
    let size = 0
    let over = false
    req.on("data", (chunk: Buffer) => {
      size += chunk.length
      if (size > MAX_BODY) { over = true; return }
      chunks.push(chunk)
    })
    req.on("end", () => resolve(over ? null : Buffer.concat(chunks).toString("utf8")))
    req.on("error", () => resolve(null))
  })
}

/** What the agent is told about the request: the body as fenced data, cut to a readable size. */
export function webhookContext(body: string, nonce?: string): string | null {
  const text = body.trim()
  if (!text) return null
  const shown = text.length > SHOWN_BODY ? `${text.slice(0, SHOWN_BODY)}\n… (cut)` : text
  // i18n-ignore: context for the model, not interface text
  return fence("untrusted-webhook-payload", "An incoming webhook started this run; its body follows.", shown, nonce)
}

/** A fixed window of counters per key. */
function createBudget(limit: number, now: () => number) {
  let windowStart = 0
  const counts = new Map<string, number>()
  const roll = () => {
    const at = now()
    if (at - windowStart > WINDOW_MS || counts.size > MAX_KEYS) { windowStart = at; counts.clear() }
  }
  return {
    /** Count one; false when the key is past its limit. */
    take(key: string): boolean {
      roll()
      const next = (counts.get(key) ?? 0) + 1
      counts.set(key, next)
      return next <= limit
    },
    spent(key: string): boolean {
      roll()
      return (counts.get(key) ?? 0) >= limit
    },
  }
}

/** The caller's address: the socket's, or the first forwarded hop when a proxy on this host passes it on. */
function remoteOf(req: IncomingMessage): string {
  const socket = req.socket?.remoteAddress ?? "unknown"
  const forwarded = req.headers?.["x-forwarded-for"]
  const first = (Array.isArray(forwarded) ? forwarded[0] : forwarded)?.split(",")[0]?.trim()
  return first ? `${socket}>${first.slice(0, 64)}` : socket
}

export function createAutomationWebhookHandler(deps: WebhookDeps) {
  const now = deps.now ?? Date.now
  const misses = createBudget(MISSES_PER_ADDRESS, now)
  const hits = createBudget(HITS_PER_AUTOMATION, now)
  return async function handle(req: IncomingMessage, res: ServerResponse, pathname: string): Promise<void> {
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST")
      return send(res, 405, { error: "method_not_allowed" })
    }
    const token = pathname.slice(AUTOMATION_HOOK_PREFIX.length + 1)
    const automation = token && !token.includes("/") ? deps.find(token) : null
    if (!automation || automation.triggerKind !== "webhook") {
      // A wrong, replaced or revoked token: nothing says which. Guessing is slowed for that address alone.
      return misses.take(remoteOf(req)) ? send(res, 404, { error: "not_found" }) : send(res, 429, { error: "too_many_requests" })
    }
    if (!hits.take(automation.id)) return send(res, 429, { error: "too_many_requests" })
    const body = await readBody(req)
    if (body === null) return send(res, 413, { error: "payload_too_large" })
    const result = await deps.fire(automation.id, webhookContext(body))
    if (result === "started") return send(res, 202, { ok: true })
    if (result === "paused") return send(res, 409, { error: "paused" })
    if (result === "busy") return send(res, 429, { error: "busy" })
    return send(res, 500, { error: "not_started" })
  }
}
