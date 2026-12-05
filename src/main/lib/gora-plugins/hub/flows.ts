/**
 * Sign-in flows in progress. A flow is created when the owner presses «Войти»; its `state` (at least 128 random bits) is the
 * only thing that authorizes the callback, is used once, expires after ten minutes and is bound to the plugin, the server, the
 * PKCE verifier and the redirect address it started with. A flow lives in memory: a restart in the middle of a sign-in simply
 * asks the owner to press the button again.
 */
import { randomBytes } from "node:crypto"

export const FLOW_TTL_MS = 10 * 60_000

export interface Flow {
  id: string
  state: string
  pluginId: string
  server: string
  redirectUri: string
  verifier: string | null
  authUrl: string | null
  createdAt: number
  status: "pending" | "done" | "failed" | "expired"
  error: string | null
  used: boolean
}

export interface FlowStore {
  create(input: { pluginId: string; server: string; redirectUri: string }): Flow
  /** The pending flow of this state, which can be taken once: `take` marks it used. Null for an unknown, used or expired state. */
  take(state: string): Flow | null
  get(id: string): Flow | null
  finish(flow: Flow, outcome: { ok: true } | { ok: false; error: string }): void
}

export function createFlowStore(now: () => number = Date.now): FlowStore {
  const flows = new Map<string, Flow>()
  const sweep = () => {
    for (const [id, flow] of flows) {
      if (now() - flow.createdAt > FLOW_TTL_MS) { if (flow.status === "pending") { flow.status = "expired" }; if (now() - flow.createdAt > FLOW_TTL_MS * 3) flows.delete(id) }
    }
  }
  return {
    create: ({ pluginId, server, redirectUri }) => {
      sweep()
      // At most a few flows per server: a new press replaces the old ones.
      for (const [id, flow] of flows) if (flow.pluginId === pluginId && flow.server === server) flows.delete(id)
      const flow: Flow = { id: randomBytes(12).toString("hex"), state: randomBytes(24).toString("base64url"), pluginId, server, redirectUri, verifier: null, authUrl: null, createdAt: now(), status: "pending", error: null, used: false }
      flows.set(flow.id, flow)
      return flow
    },
    take: (state) => {
      sweep()
      for (const flow of flows.values()) {
        if (flow.state !== state) continue
        if (flow.used || flow.status !== "pending" || now() - flow.createdAt > FLOW_TTL_MS) return null
        flow.used = true
        return flow
      }
      return null
    },
    get: (id) => { sweep(); return flows.get(id) ?? null },
    finish: (flow, outcome) => { flow.status = outcome.ok ? "done" : "failed"; flow.error = outcome.ok ? null : outcome.error.slice(0, 300); flow.verifier = null },
  }
}
