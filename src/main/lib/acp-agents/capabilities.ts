/**
 * Capability negotiation: what an ACP agent said about itself in `initialize`
 * (and in its first `session/new`) is kept per agent in the profile's kv
 * (`acp_caps:<engine>`), and the adapter reads it to decide what to send:
 * a session is resumed only when the agent can load one, an image goes only
 * to an agent that takes images, an MCP server on a transport the agent does
 * not speak stays out of the session.
 *
 * The record is taken where the library already talks to the agent: the
 * provider's connection is wrapped once (`observeAcpInitialize`), so no extra
 * process is started for it.
 */
import { createHash } from "node:crypto"
import { parseAcpCaps, withSessionCaps, type AcpCaps } from "../../../shared/acp-agent-spec"
import { kv } from "../db/kv"

const KEY = (engine: string) => `acp_caps:${engine}`

/** A record older than this is refreshed by the next connection (a binary update changes it sooner, through the fingerprint). */
export const CAPS_MAX_AGE_MS = 14 * 24 * 60 * 60_000

export function readAcpCaps(engine: string): AcpCaps | null {
  try {
    const stored = kv.getJson<AcpCaps>(KEY(engine))
    return stored && typeof stored === "object" && typeof stored.loadSession === "boolean" ? stored : null
  } catch {
    return null
  }
}

export function writeAcpCaps(engine: string, caps: AcpCaps): void {
  try {
    kv.setJson(KEY(engine), caps)
  } catch {
    // The profile may be closed (tests, shutdown): the record is a cache.
  }
}

/** A short identity of what a record was taken from: the binary, its version and the non-secret launch shape. */
export function capsFingerprint(parts: Array<string | undefined | null>): string {
  return createHash("sha256").update(parts.map((p) => p ?? "").join("\u0000")).digest("hex").slice(0, 16)
}

/**
 * Records an `initialize` answer. The authentication outcome of an earlier
 * record is kept when the fingerprint is the same (a connection that never
 * reached `session/new` does not erase what a probe learned).
 */
export function recordInitialize(engine: string, init: unknown, fingerprint: string, now: number = Date.now()): AcpCaps {
  const next = parseAcpCaps(init, { fingerprint, now })
  const previous = readAcpCaps(engine)
  if (previous && previous.fingerprint === fingerprint) {
    next.authenticated = previous.authenticated
    if (!next.modes.length) next.modes = previous.modes
    if (!next.configOptions.length) next.configOptions = previous.configOptions
    // `initialize` lists models for some agents only; what a session said stays until the next one says otherwise.
    if (!next.models.length) next.models = previous.models
    next.defaultModelId ??= previous.defaultModelId
    next.reasoning ??= previous.reasoning
    next.modeVia ??= previous.modeVia
    next.modeOptionId ??= previous.modeOptionId
  }
  writeAcpCaps(engine, next)
  return next
}

/** Records what `session/new` said (its modes, config options, and that the agent let us in). */
export function recordSession(engine: string, session: unknown, now: number = Date.now()): AcpCaps | null {
  const caps = readAcpCaps(engine)
  if (!caps) return null
  const next = { ...withSessionCaps(caps, session), authenticated: true, checkedAt: now }
  writeAcpCaps(engine, next)
  return next
}

export function recordAuthRequired(engine: string, now: number = Date.now()): void {
  const caps = readAcpCaps(engine)
  if (caps) writeAcpCaps(engine, { ...caps, authenticated: false, checkedAt: now })
}

// ── Reading the record ─────────────────────────────────────────────────────

/**
 * Whether a session id of an earlier run may be sent to the agent. An agent
 * that is known not to load sessions gets a fresh one; an unknown agent is
 * asked (the existing «session not found → start fresh» retry covers it).
 */
export function canLoadSession(caps: AcpCaps | null): boolean {
  return caps ? caps.loadSession : true
}

/** An image goes to an agent that takes images; with no record yet it is sent (the common case). */
export function canTakeImages(caps: AcpCaps | null): boolean {
  return caps ? caps.image : true
}

/**
 * The MCP servers of a session an agent can reach: stdio always (the ACP
 * baseline), `http` / `sse` only when advertised. A server without a `type`
 * (the built-ins) is stdio.
 */
export function filterMcpServers<T extends Record<string, unknown>>(servers: T[], caps: AcpCaps | null): T[] {
  if (!caps) return servers
  return servers.filter((server) => {
    const type = typeof server.type === "string" ? server.type : "stdio"
    if (type === "http") return caps.mcpHttp
    if (type === "sse") return caps.mcpSse
    return true
  })
}

// ── The connection hook ─────────────────────────────────────────────────────

type Hookable = { connection?: unknown } & Record<string, unknown>
const hooked = new WeakSet<object>()

export interface ConnectionObserver {
  /** The agent's answer to `initialize`. */
  onInitialize?: (init: unknown) => void
  /** The agent's answer to `session/new` (modes, config options, models). */
  onSession?: (session: unknown) => void
  /** `session/new` was refused because the agent wants a sign-in first. */
  onAuthRequired?: () => void
}

const AUTH_REQUIRED_CODE = -32000
const AUTH_REQUIRED_TEXT = /auth(?:entication)?\s+required|not\s+(?:authenticated|logged\s+in)/i

/**
 * Watches what the agent answers in `initialize` and `session/new`. The library keeps neither answer and has no hook
 * for them, so the one place that knows how to reach them is here: the library model's `connection` field is watched,
 * and `initialize` / `newSession` on the connection that is assigned are wrapped. `model` is the provider's language
 * model (library private state; contract-tested in adapter/agent-client tests).
 */
export function observeAcpConnection(model: object | null | undefined, observer: ConnectionObserver): void {
  if (!model || hooked.has(model)) return
  hooked.add(model)
  const target = model as Hookable
  const safely = (run: (() => void) | undefined) => {
    try { run?.() } catch { /* Recording must never fail a connection. */ }
  }
  const wrap = (connection: unknown) => {
    const conn = connection as { initialize?: (...args: unknown[]) => Promise<unknown>; newSession?: (...args: unknown[]) => Promise<unknown> } | null
    if (!conn) return
    if (typeof conn.initialize === "function") {
      const original = conn.initialize.bind(conn)
      conn.initialize = async (...args: unknown[]) => {
        const result = await original(...args)
        safely(() => observer.onInitialize?.(result))
        return result
      }
    }
    if (typeof conn.newSession === "function") {
      const original = conn.newSession.bind(conn)
      conn.newSession = async (...args: unknown[]) => {
        try {
          const result = await original(...args)
          safely(() => observer.onSession?.(result))
          return result
        } catch (error) {
          const e = error as { code?: unknown; message?: unknown } | null
          if (e && (e.code === AUTH_REQUIRED_CODE || (typeof e.message === "string" && AUTH_REQUIRED_TEXT.test(e.message)))) safely(observer.onAuthRequired)
          throw error
        }
      }
    }
  }
  let current = target.connection
  if (current) wrap(current)
  try {
    Object.defineProperty(model, "connection", {
      configurable: true,
      enumerable: true,
      get: () => current,
      set: (value) => {
        current = value
        wrap(value)
      },
    })
  } catch {
    // A frozen model: no record, the agent is used as before.
  }
}
