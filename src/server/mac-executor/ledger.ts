import type { KeyObject } from "node:crypto"
import { appendFileSync, chmodSync, mkdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"
import {
  MAX_CLOCK_SKEW_MS, accessRequestSchema, canonicalHash, canonicalJson, grantSchema, grantEndReasonSchema, grantIdSchema,
  type AccessRequest, type FileRoot, type Grant, type GrantEndReason, verifyRecord,
} from "../../shared/executor-protocol"

export type ExecutorLedgerState = "active" | "suspended" | "ended"
export interface LedgerGrant {
  readonly grant: Readonly<Grant>
  readonly state: ExecutorLedgerState
  readonly remainingMs: number
  readonly endReason?: GrantEndReason
}
interface StoredGrant { grant: Grant; state: ExecutorLedgerState; endReason?: GrantEndReason }
type LedgerEvent =
  | { kind: "request"; request: AccessRequest }
  | { kind: "grant"; grant: Grant }
  | { kind: "state"; grantId: string; state: ExecutorLedgerState; endReason?: GrantEndReason }

const ledgerEventSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("request"), request: accessRequestSchema }).strict(),
  z.object({ kind: z.literal("grant"), grant: grantSchema }).strict(),
  z.object({ kind: z.literal("state"), grantId: grantIdSchema,
    state: z.enum(["active", "suspended", "ended"]), endReason: grantEndReasonSchema.optional(),
  }).strict(),
]).superRefine((event, context) => {
  if (event.kind === "state" && (event.state === "ended") !== (event.endReason !== undefined)) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Only ended state requires an end reason" })
  }
})

function freezeTree<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freezeTree(child)
    Object.freeze(value)
  }
  return value
}
function pathContains(parent: string, child: string): boolean {
  const prefix = parent.replace(/\/+$/, "")
  return prefix === "" || child === prefix || child.startsWith(`${prefix}/`)
}
function rootsNarrow(roots: readonly FileRoot[] | undefined, parent: readonly FileRoot[] | undefined): boolean {
  return roots === undefined || roots.every(root => parent?.some(allowed =>
    pathContains(allowed.path, root.path) && (allowed.mode === "rw" || root.mode === "ro"),
  ))
}

/** A receipt/history ledger. Only the Mac's signed approval can add a grant.
 * Reloaded grants are history ending in RESTART; disk can never reopen access.
 */
export class ExecutorLedger {
  readonly #options: { dataDir: string; serverId: string; profileId: string; now?: () => number }
  readonly #path: string
  readonly #requests = new Map<string, AccessRequest>()
  readonly #grants = new Map<string, StoredGrant>()

  constructor(options: { dataDir: string; serverId: string; profileId: string; now?: () => number }) {
    this.#options = { ...options }
    const directory = join(options.dataDir, "mac-executor")
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    this.#path = join(directory, "ledger.jsonl")
    this.#load()
  }

  recordRequest(input: unknown): AccessRequest {
    const request = accessRequestSchema.parse(input)
    if (request.serverId !== this.#options.serverId || request.profileId !== this.#options.profileId) throw new Error("WRONG_SERVER")
    const existing = this.#requests.get(request.requestId)
    if (existing) {
      if (canonicalJson(existing) !== canonicalJson(request)) throw new Error("REPLAY_REJECTED")
      return existing
    }
    this.#append({ kind: "request", request })
    this.#requests.set(request.requestId, freezeTree(request))
    return request
  }

  getRequest(requestId: string): Readonly<AccessRequest> | undefined { return this.#requests.get(requestId) }

  receiveGrant(input: unknown, macPublicKey: KeyObject | string): Grant {
    const parsed = grantSchema.safeParse(input)
    if (!parsed.success) throw new Error("NO_GRANT")
    const grant = parsed.data
    const request = this.#requests.get(grant.requestId)
    const now = this.#now()
    if (
      !request || this.#grants.has(grant.grantId) ||
      !verifyRecord(input, macPublicKey, grant.deviceId) ||
      grant.requestHash !== canonicalHash(request) ||
      request.expiresAt < now || grant.deadlineAt <= now || grant.issuedAt > now + MAX_CLOCK_SKEW_MS ||
      ["serverId", "profileId", "deviceId", "ownerId", "taskId", "runId", "chatId"].some(
        key => grant[key as keyof Grant] !== request[key as keyof AccessRequest],
      ) ||
      canonicalJson(grant.lineageRoot) !== canonicalJson(request.lineageRoot) ||
      !grant.scopes.every(scope => request.scopes.includes(scope)) ||
      !rootsNarrow(grant.fileRoots, request.fileRoots) ||
      (grant.uiTargets !== undefined && !grant.uiTargets.every(target => request.uiTargets?.some(allowed => target.bundleId === allowed.bundleId))) ||
      (grant.install !== undefined && (request.install === undefined || canonicalJson(grant.install) !== canonicalJson(request.install)))
    ) throw new Error("NO_GRANT")
    this.#append({ kind: "grant", grant })
    this.#grants.set(grant.grantId, { grant: freezeTree(grant), state: "active" })
    return grant
  }

  getGrant(grantId: string): LedgerGrant | undefined {
    const entry = this.#grants.get(grantId)
    if (!entry) return undefined
    if (entry.state !== "ended" && this.#now() >= entry.grant.deadlineAt) this.markEnded(grantId, "EXPIRED")
    return Object.freeze({ grant: entry.grant, state: entry.state,
      remainingMs: entry.state === "ended" ? 0 : Math.max(0, entry.grant.deadlineAt - this.#now()),
      ...(entry.endReason ? { endReason: entry.endReason } : {}),
    })
  }

  setGrantState(grantId: string, state: ExecutorLedgerState, endReason?: GrantEndReason): LedgerGrant | undefined {
    const current = this.getGrant(grantId)
    const entry = this.#grants.get(grantId)
    if (!entry || !current) return undefined
    if (current.state === "ended") {
      if (state !== "ended") throw new Error(current.endReason === "EXPIRED" ? "GRANT_EXPIRED" : "NO_GRANT")
      return current
    }
    const reason = state === "ended" ? endReason ?? "DISCONNECTED" : undefined
    if (entry.state !== state || entry.endReason !== reason) {
      this.#append({ kind: "state", grantId, state, ...(reason ? { endReason: reason } : {}) })
      entry.state = state
      entry.endReason = reason
    }
    return this.getGrant(grantId)
  }

  markEnded(grantId: string, reason: GrantEndReason): LedgerGrant | undefined {
    // Avoid getGrant recursion while observing an expired grant.
    const entry = this.#grants.get(grantId)
    if (!entry) return undefined
    if (entry.state !== "ended") {
      this.#append({ kind: "state", grantId, state: "ended", endReason: reason })
      entry.state = "ended"; entry.endReason = reason
    }
    return this.getGrant(grantId)
  }

  suspendDevice(deviceId: string): void {
    for (const [id, entry] of this.#grants) {
      if (entry.grant.deviceId === deviceId && entry.state !== "ended") this.setGrantState(id, "suspended")
    }
  }

  listGrants(): readonly LedgerGrant[] {
    return Object.freeze([...this.#grants.keys()].map(id => this.getGrant(id)!))
  }

  #now(): number {
    const now = (this.#options.now ?? Date.now)()
    if (!Number.isSafeInteger(now) || now < 0) throw new Error("CLOCK_INCONSISTENT")
    return now
  }

  #append(event: LedgerEvent): void {
    appendFileSync(this.#path, `${canonicalJson(event)}\n`, { mode: 0o600, flag: "a" })
    chmodSync(this.#path, 0o600)
  }

  #load(): void {
    let source: string
    try { source = readFileSync(this.#path, "utf8") } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return
      throw error
    }
    // Incomplete/corrupt history fails closed rather than silently losing a receipt.
    for (const line of source.split("\n").filter(Boolean)) {
      const event = ledgerEventSchema.parse(JSON.parse(line))
      if (event.kind === "request") {
        const request = accessRequestSchema.parse(event.request)
        if (request.serverId !== this.#options.serverId || request.profileId !== this.#options.profileId) throw new Error("WRONG_SERVER")
        this.#requests.set(request.requestId, freezeTree(request))
      } else if (event.kind === "grant") {
        const grant = grantSchema.parse(event.grant)
        if (grant.serverId !== this.#options.serverId || grant.profileId !== this.#options.profileId || !this.#requests.has(grant.requestId)) throw new Error("NO_GRANT")
        this.#grants.set(grant.grantId, { grant: freezeTree(grant), state: "ended", endReason: "RESTART" })
      } else if (event.kind === "state") {
        if (!this.#grants.has(event.grantId)) throw new Error("Invalid executor ledger history")
        // Ended receipts survive restart; active/suspended snapshots never do.
        if (event.state === "ended" && event.endReason) {
          const entry = this.#grants.get(event.grantId)
          if (entry) entry.endReason = event.endReason
        }
      } else throw new Error("Invalid executor ledger history")
    }
    chmodSync(this.#path, 0o600)
  }
}
