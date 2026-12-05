import { createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, type KeyObject } from "node:crypto"
import { join } from "node:path"
import { lstat } from "node:fs/promises"
import { z } from "zod"
import {
  MAX_REQUEST_TTL_MS, accessRequestSchema, agentPathSchema, decodeBase64Url, delegationSchema,
  exportEd25519PublicKey, fileRootsSchema, identifierSchema, installSpecSchema, scopesSchema,
  signRecord, uiTargetsSchema, wallTimeSchema, type AccessRequest, type Delegation,
} from "../../shared/executor-protocol"
import { LocalDelegationVerifier } from "../../main/lib/mac-executor/delegation"
import { createExecutorClock, sampleExecutorClock, type ExecutorClock, type GrantDeadline } from "../../main/lib/mac-executor/clock"
import { deriveExecutorId, loadExecutorSecret, saveExecutorSecret, withExecutorStoreLock } from "../../main/lib/mac-executor/identity"
import type { GrantSnapshot } from "../../main/lib/mac-executor/grant-store"
import type { ExecutorAuditRecord } from "../../main/lib/mac-executor/audit"
import type { SecretStore } from "../../main/runtime/secret-store"
import type { ExecutorLedger } from "./ledger"

export interface ServerExecutorIdentity {
  readonly version: 1
  readonly serverId: string
  readonly signingPublicKey: string
  readonly agreementPublicKey: string
  readonly signingPrivateKey: KeyObject
  readonly agreementPrivateKey: KeyObject
}
const persistedIdentitySchema = z.object({
  version: z.literal(1), serverId: identifierSchema, signingPublicKey: z.string(), agreementPublicKey: z.string(),
  signingPrivateKey: z.string(), agreementPrivateKey: z.string(),
}).strict()

/** Uses the reviewed protected/atomic executor store, backed by runtime secrets.
 * Importing this module never resolves a runtime or imports Electron.
 */
export async function loadServerExecutorIdentity(options: { dataDir: string; secrets: SecretStore }): Promise<ServerExecutorIdentity> {
  const path = join(options.dataDir, "mac-executor", "server-identity.bin")
  return withExecutorStoreLock(path, async () => {
    const loaded = await loadExecutorSecret<unknown>(path, options.secrets)
    if (loaded !== null) {
      try {
        const stored = persistedIdentitySchema.parse(loaded)
        const signingPrivateKey = createPrivateKey({ key: decodeBase64Url(stored.signingPrivateKey), format: "der", type: "pkcs8" })
        const agreementPrivateKey = createPrivateKey({ key: decodeBase64Url(stored.agreementPrivateKey), format: "der", type: "pkcs8" })
        if (
          signingPrivateKey.asymmetricKeyType !== "ed25519" || agreementPrivateKey.asymmetricKeyType !== "x25519" ||
          exportEd25519PublicKey(signingPrivateKey) !== stored.signingPublicKey ||
          createPublicKey(agreementPrivateKey).export({ format: "jwk" }).x !== stored.agreementPublicKey ||
          deriveExecutorId(stored.signingPublicKey, "srv-") !== stored.serverId
        ) throw new Error()
        return Object.freeze({ version: 1, serverId: stored.serverId, signingPublicKey: stored.signingPublicKey,
          agreementPublicKey: stored.agreementPublicKey, signingPrivateKey, agreementPrivateKey })
      } catch { throw new Error("Invalid server executor identity") }
    }
    // loadExecutorSecret uses null both for absence and decoded JSON null.
    // Preserve a corrupt existing identity; silent rotation breaks its pairing.
    try {
      await lstat(path)
      throw new Error("Invalid server executor identity")
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
    }
    const signing = generateKeyPairSync("ed25519")
    const agreement = generateKeyPairSync("x25519")
    const signingPublicKey = exportEd25519PublicKey(signing.publicKey)
    const agreementPublicKey = agreement.publicKey.export({ format: "jwk" }).x!
    const serverId = deriveExecutorId(signingPublicKey, "srv-")
    await saveExecutorSecret(path, options.secrets, {
      version: 1, serverId, signingPublicKey, agreementPublicKey,
      signingPrivateKey: signing.privateKey.export({ format: "der", type: "pkcs8" }).toString("base64url"),
      agreementPrivateKey: agreement.privateKey.export({ format: "der", type: "pkcs8" }).toString("base64url"),
    })
    return Object.freeze({ version: 1, serverId, signingPublicKey, agreementPublicKey,
      signingPrivateKey: signing.privateKey, agreementPrivateKey: agreement.privateKey })
  })
}

/** This strict schema is the complete model-controlled AccessRequest surface. */
export const macAccessInputSchema = z.object({
  scopes: scopesSchema, intent: z.string().max(400), install: installSpecSchema.optional(),
  fileRoots: fileRootsSchema.optional(), uiTargets: uiTargetsSchema.optional(),
  requestedDurationMs: z.number().int().safe().positive().optional(),
}).strict()
export type MacAccessInput = z.infer<typeof macAccessInputSchema>
export type TrustedMacAccessContext = Pick<AccessRequest,
  "profileId" | "deviceId" | "ownerId" | "taskId" | "runId" | "chatId" | "agent" | "lineageRoot"
>
const trustedContextSchema = z.object({
  profileId: identifierSchema, deviceId: identifierSchema, ownerId: identifierSchema,
  taskId: identifierSchema, runId: identifierSchema, chatId: identifierSchema,
  agent: z.object({ agentId: identifierSchema, engine: identifierSchema, name: z.string().min(1).max(256) }).strict(),
  lineageRoot: agentPathSchema,
}).strict()
const delegationInputSchema = z.object({
  agentPath: agentPathSchema, scopes: scopesSchema,
  fileRoots: fileRootsSchema.optional(), uiTargets: uiTargetsSchema.optional(), deadlineAt: wallTimeSchema.optional(),
}).strict()
export type NarrowDelegationInput = z.infer<typeof delegationInputSchema>

export class ExecutorDelegationSigner {
  readonly #identity: ServerExecutorIdentity
  readonly #ledger: ExecutorLedger
  readonly #clock: ExecutorClock
  readonly #verifier: LocalDelegationVerifier
  readonly #anchors = new Map<string, GrantDeadline>()

  constructor(options: { identity: ServerExecutorIdentity; ledger: ExecutorLedger; clock?: ExecutorClock }) {
    this.#identity = options.identity
    this.#ledger = options.ledger
    this.#clock = options.clock ?? createExecutorClock()
    this.#verifier = new LocalDelegationVerifier({
      clock: this.#clock, serverId: options.identity.serverId, serverSigningPublicKey: options.identity.signingPublicKey,
      // Server ledger persists records; Mac remains the authoritative audit sink.
      audit: { record: async () => ({} as ExecutorAuditRecord) },
    })
  }

  signAccessRequest(context: TrustedMacAccessContext, modelInput: unknown): AccessRequest {
    // Reject unknown fields before spreading model data into a signed object.
    const model = macAccessInputSchema.parse(modelInput)
    const trusted = trustedContextSchema.parse(context)
    const now = sampleExecutorClock(this.#clock).wallMs
    const request = {
      version: 1 as const, kind: "access.request" as const,
      requestId: `req-${randomBytes(16).toString("base64url")}`,
      serverId: this.#identity.serverId, ...trusted, ...model,
      issuedAt: now, expiresAt: now + MAX_REQUEST_TTL_MS, nonce: randomBytes(16).toString("base64url"),
      alg: "Ed25519" as const, kid: this.#identity.serverId, signature: Buffer.alloc(64).toString("base64url"),
    }
    // Contextual scope/detail validation also occurs BEFORE using the key.
    const validated = accessRequestSchema.parse(request)
    return signRecord(validated, this.#identity.signingPrivateKey, this.#identity.serverId)
  }

  signDelegation(grantId: string, input: unknown): Delegation {
    const received = this.#ledger.getGrant(grantId)
    if (!received || received.state === "ended") throw new Error(received?.endReason === "EXPIRED" ? "GRANT_EXPIRED" : "NO_GRANT")
    if (received.state !== "active") throw new Error("GRANT_SUSPENDED")
    const parsed = delegationInputSchema.safeParse(input)
    if (!parsed.success) throw new Error("DELEGATION_INVALID")
    const now = sampleExecutorClock(this.#clock)
    const unsigned = {
      kind: "delegation" as const, delegationId: `dlg-${randomBytes(16).toString("base64url")}`,
      grantId, ...parsed.data, deadlineAt: parsed.data.deadlineAt ?? received.grant.deadlineAt,
      issuedAt: now.wallMs, nonce: randomBytes(16).toString("base64url"),
      alg: "Ed25519" as const, kid: this.#identity.serverId, signature: Buffer.alloc(64).toString("base64url"),
    }
    if (!delegationSchema.safeParse(unsigned).success) throw new Error("DELEGATION_INVALID")
    const delegation = signRecord(unsigned, this.#identity.signingPrivateKey, this.#identity.serverId)
    let anchor = this.#anchors.get(grantId)
    if (!anchor) {
      anchor = {
        approvedWallMs: now.wallMs, approvedMonotonicNs: now.monotonicNs,
        wallDeadlineMs: received.grant.deadlineAt,
        monotonicDeadlineNs: now.monotonicNs + BigInt(Math.max(0, received.grant.deadlineAt - now.wallMs)) * 1_000_000n,
      }
      this.#anchors.set(grantId, anchor)
    }
    const snapshot: GrantSnapshot = {
      grant: received.grant, state: "active", remainingMs: received.remainingMs, ...anchor,
      sessionId: "server-ledger", suspendedMs: 0, sequenceHigh: 0, seenCommandCount: 0, ownedWorkCount: 0,
    }
    // Reuse exactly the Mac's reviewed path/root/scope checks (depth one).
    if (!this.#verifier.verify(delegation, snapshot).ok) throw new Error("DELEGATION_INVALID")
    return delegation
  }
}
