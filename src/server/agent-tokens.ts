/**
 * Agent tokens of the headless server: scoped, revocable bearer credentials
 * for automation (the `gora` CLI, `packages/gora-cli`).
 *
 * A device token (`./auth.ts`) grants the whole published surface and belongs
 * to one bootstrapped desktop; agents must never borrow it. An agent token is
 * issued by a device (`runtime.agentTokens.create`) or on the server host
 * (`gora-server agent-token create`), names its scopes
 * (`src/shared/agent-scopes.ts`) and is checked on every call by
 * `requireIdentity`. Like device tokens, only `sha256(token)` is stored and
 * the token is returned exactly once.
 *
 * Tokens carry the `gat_` prefix so the transport can route them to this
 * registry without trying the device table first, and so a leaked token is
 * recognisable in a secret scan.
 */
import type Database from "better-sqlite3"
import { randomBytes } from "node:crypto"
import { createId } from "../main/lib/db/utils"
import { DEFAULT_AGENT_SCOPES, isAgentScope, type AgentScope } from "../shared/agent-scopes"
import { digestsEqual, hashToken, LAST_SEEN_WRITE_INTERVAL_MS } from "./auth"

export const AGENT_TOKEN_PREFIX = "gat_"
const AGENT_TOKEN_BYTES = 32

export interface AgentTokenRecord {
  id: string
  name: string
  scopes: AgentScope[]
  /** Device that issued it, or "server-cli" when minted on the server host. */
  createdBy: string
  createdAt: number
  expiresAt: number | null
  lastSeenAt: number | null
  revokedAt: number | null
  /** Project the token was issued inside (null = none). A private project's token stays in that project. */
  projectId: string | null
}

interface AgentTokenRow {
  id: string
  name: string
  scopes: string
  project_id?: string | null
  token_hash: string
  created_by: string
  created_at: number
  expires_at: number | null
  last_seen_at: number | null
  revoked_at: number | null
}

// The `api_agent_tokens` table is created by migration 0054 (server-local rows: never synced, never read by the desktop).

export function isAgentToken(token: string): boolean {
  return token.startsWith(AGENT_TOKEN_PREFIX)
}

export function generateAgentToken(): string {
  return AGENT_TOKEN_PREFIX + randomBytes(AGENT_TOKEN_BYTES).toString("base64url")
}

function parseScopes(raw: string): AgentScope[] {
  try {
    const value = JSON.parse(raw)
    return Array.isArray(value) ? value.filter((scope): scope is AgentScope => typeof scope === "string" && isAgentScope(scope)) : []
  } catch {
    return []
  }
}

function toRecord(row: AgentTokenRow): AgentTokenRecord {
  return {
    id: row.id,
    name: row.name,
    scopes: parseScopes(row.scopes),
    createdBy: row.created_by,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    lastSeenAt: row.last_seen_at,
    revokedAt: row.revoked_at,
    projectId: row.project_id ?? null,
  }
}

/** Validate requested scopes; throws on an unknown one so typos never widen or silently narrow. */
export function normalizeScopes(scopes: readonly string[] | undefined): AgentScope[] {
  if (!scopes || scopes.length === 0) return [...DEFAULT_AGENT_SCOPES]
  const unknown = scopes.filter((scope) => !isAgentScope(scope))
  if (unknown.length > 0) throw new Error(`Unknown agent scope(s): ${unknown.join(", ")}`)
  return [...new Set(scopes as AgentScope[])].sort()
}

export interface AgentTokenRegistryOptions {
  sqlite: Database.Database
  now?: () => number
}

export class AgentTokenRegistry {
  private readonly sqlite: Database.Database
  private readonly now: () => number
  private readonly revokedListeners = new Set<(tokenId: string) => void>()
  private readonly lastSeenWrites = new Map<string, number>()

  constructor(options: AgentTokenRegistryOptions) {
    this.sqlite = options.sqlite
    this.now = options.now ?? Date.now
  }

  /** Issue a token; the plaintext is returned exactly once. */
  create(input: {
    name: string
    scopes?: readonly string[]
    createdBy: string
    /** Lifetime in ms; null/undefined = no expiry. */
    ttlMs?: number | null
    /** The project this token is issued inside (confines a private project's agent). */
    projectId?: string | null
  }): { token: string; record: AgentTokenRecord } {
    const name = input.name.trim()
    if (name.length === 0 || name.length > 120) throw new Error("Agent token name must be 1-120 characters")
    const scopes = normalizeScopes(input.scopes)
    const token = generateAgentToken()
    const now = this.now()
    const row: AgentTokenRow = {
      id: createId(),
      name,
      scopes: JSON.stringify(scopes),
      project_id: input.projectId ?? null,
      token_hash: hashToken(token),
      created_by: input.createdBy,
      created_at: now,
      expires_at: input.ttlMs ? now + input.ttlMs : null,
      last_seen_at: null,
      revoked_at: null,
    }
    this.sqlite
      .prepare(
        "INSERT INTO api_agent_tokens (id, name, scopes, project_id, token_hash, created_by, created_at, expires_at, last_seen_at, revoked_at) " +
          "VALUES (@id, @name, @scopes, @project_id, @token_hash, @created_by, @created_at, @expires_at, @last_seen_at, @revoked_at)",
      )
      .run(row)
    return { token, record: toRecord(row) }
  }

  /** Resolve a presented token to its live record (not revoked, not expired), else null. */
  authenticate(token: string): AgentTokenRecord | null {
    if (typeof token !== "string" || !isAgentToken(token) || token.length > 512) return null
    const presented = hashToken(token)
    const rows = this.sqlite.prepare("SELECT * FROM api_agent_tokens ORDER BY created_at").all() as AgentTokenRow[]
    let match: AgentTokenRow | null = null
    for (const row of rows) {
      if (digestsEqual(row.token_hash, presented) && match === null) match = row
    }
    if (!match || match.revoked_at !== null) return null
    if (match.expires_at !== null && match.expires_at <= this.now()) return null
    this.touch(match.id)
    return toRecord(match)
  }

  private touch(tokenId: string): void {
    const now = this.now()
    const last = this.lastSeenWrites.get(tokenId)
    if (last !== undefined && now - last < LAST_SEEN_WRITE_INTERVAL_MS) return
    this.lastSeenWrites.set(tokenId, now)
    this.sqlite.prepare("UPDATE api_agent_tokens SET last_seen_at = ? WHERE id = ?").run(now, tokenId)
  }

  get(tokenId: string): AgentTokenRecord | null {
    const row = this.sqlite.prepare("SELECT * FROM api_agent_tokens WHERE id = ?").get(tokenId) as
      | AgentTokenRow
      | undefined
    return row ? toRecord(row) : null
  }

  list(): AgentTokenRecord[] {
    return (this.sqlite.prepare("SELECT * FROM api_agent_tokens ORDER BY created_at").all() as AgentTokenRow[]).map(
      toRecord,
    )
  }

  /** Find live tokens by id or name (CLI convenience); revoked ones are skipped. */
  findActive(idOrName: string): AgentTokenRecord[] {
    return this.list().filter((record) => record.revokedAt === null && (record.id === idOrName || record.name === idOrName))
  }

  /** False when unknown or already revoked. Live WS connections are closed by the transport. */
  revoke(tokenId: string): boolean {
    const result = this.sqlite
      .prepare("UPDATE api_agent_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL")
      .run(this.now(), tokenId)
    if (result.changes === 0) return false
    this.lastSeenWrites.delete(tokenId)
    for (const listener of [...this.revokedListeners]) {
      try {
        listener(tokenId)
      } catch (error) {
        console.error("[server] Agent token revocation listener failed:", error)
      }
    }
    return true
  }

  onRevoked(listener: (tokenId: string) => void): () => void {
    this.revokedListeners.add(listener)
    return () => {
      this.revokedListeners.delete(listener)
    }
  }
}
