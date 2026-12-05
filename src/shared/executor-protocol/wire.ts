import { randomBytes } from 'node:crypto'
import { z } from 'zod'
import { canonicalJson } from './crypto'
import {
  grantEndReasonSchema, grantIdSchema, grantSchema, identifierSchema, requestIdSchema,
  commandIdSchema, sessionIdSchema, base64UrlSchema, wallTimeSchema, MAX_EXECUTOR_FRAME_BYTES,
  absolutePathSchema, scopeSchema, STANDING_SCOPES,
} from './schemas'

/**
 * Executor channel framing. The WebSocket runs inside the owner's SSH tunnel
 * (pinned host key, loopback forward) and is authenticated by the Mac's device
 * token in the first message; the server answers with the session id and its
 * pairing identity, which the Mac checks against its encrypted pairing record.
 * Frames are plain JSON after that. What protects authority is the signed
 * records (access requests and delegations by the server key, grants by the
 * Mac key), the per-session command replay guard and the Mac's local
 * GrantStore, not the transport: a session-level cipher added nothing on top
 * of SSH plus the device token, because the server-side keys it would use are
 * readable by the agents that run inside the server container.
 */

/** The device API credential appears only in this first message. */
export const executorAuthSchema = z.object({
  version: z.literal(1), kind: z.literal('executor.auth'),
  token: z.string().min(1).max(512), deviceId: identifierSchema, pairingId: identifierSchema,
}).strict()

/** The server's answer to a valid executor.auth: a fresh session id plus the pairing identity the Mac pins. */
export const sessionReadySchema = z.object({
  kind: z.literal('session.ready'), sessionId: sessionIdSchema,
  serverId: identifierSchema, profileId: identifierSchema,
}).strict()
export type SessionReady = z.infer<typeof sessionReadySchema>

export const accessDecisionSchema = z.object({
  kind: z.literal('access.decision'), requestId: requestIdSchema,
  decision: z.enum(['approved', 'denied']), reasonCode: z.string().min(1).max(128).optional(),
  grant: grantSchema.optional(),
}).strict().refine(value => (value.decision === 'approved') === (value.grant !== undefined), 'Approved decision requires a Mac grant')
export type AccessDecision = z.infer<typeof accessDecisionSchema>

export const commandResultSchema = z.object({
  kind: z.literal('cmd.result'), commandId: commandIdSchema, grantId: grantIdSchema,
  outcome: z.enum(['success', 'error', 'rejected', 'UNKNOWN_OUTCOME', 'ABORTED']),
  code: z.string().min(1).max(128).optional(), data: z.unknown().optional(),
}).strict()
export type CommandResult = z.infer<typeof commandResultSchema>
export const commandEventSchema = z.object({
  kind: z.literal('cmd.event'), commandId: commandIdSchema, grantId: grantIdSchema, data: z.unknown(),
}).strict()
export type ExecutorCommandEvent = z.infer<typeof commandEventSchema>
export const screenFrameSchema = z.object({
  kind: z.literal('screen.frame'), commandId: commandIdSchema, grantId: grantIdSchema,
  seq: z.number().int().safe().positive(), ts: wallTimeSchema,
  bytes: base64UrlSchema.refine(value => Buffer.from(value, 'base64url').length <= 1.5 * 1024 * 1024, 'Screen frame too large'),
}).strict()
export type ExecutorScreenFrame = z.infer<typeof screenFrameSchema>

export const grantStateSchema = z.object({
  kind: z.literal('grant.state'), grantId: grantIdSchema,
  state: z.enum(['active', 'suspended', 'ended']), remainingMs: z.number().finite().nonnegative(),
  endReason: grantEndReasonSchema.optional(), code: z.string().max(128).optional(),
}).strict()
export type GrantStateMessage = z.infer<typeof grantStateSchema>
export const grantEndedSchema = z.object({
  kind: z.literal('grant.ended'), grantId: grantIdSchema, endReason: grantEndReasonSchema,
}).strict()
export const delegationResultSchema = z.object({
  kind: z.literal('delegation.result'), delegationId: identifierSchema,
  ok: z.boolean(), code: z.string().max(128).optional(),
}).strict()
export type DelegationResultMessage = z.infer<typeof delegationResultSchema>
export const heartbeatSchema = z.object({ kind: z.literal('hb'), sentAt: wallTimeSchema }).strict()

/** Server → Mac after session.ready. An older Mac ignores unknown kinds; a
 * newer Mac issues standing grants only to a server that announced them. */
export const EXECUTOR_SERVER_FEATURES = ['standing', 'mode', 'owner-stop'] as const
export const executorHelloSchema = z.object({
  kind: z.literal('executor.hello'), features: z.array(z.enum(EXECUTOR_SERVER_FEATURES)).max(16),
}).strict()
/** Server → Mac, right after `executor.hello`: what the server's mode parser accepts beyond the hello features. A separate message kind
 * because an older Mac refuses unknown hello features but ignores unknown kinds; an older server never sends it, so a Mac sends
 * `iosProtocol` in `executor.mode` only after it saw `ios-mode` here. */
export const EXECUTOR_SERVER_CAPABILITIES = ['ios-mode'] as const
export const executorCapabilitiesSchema = z.object({
  kind: z.literal('executor.capabilities'), capabilities: z.array(z.string().max(40)).max(32),
}).strict()
/** Server → Mac: the owner pressed «Стоп» on another device. Revoking is the
 * safe direction, so the Mac honours it without a local dialog. */
export const ownerStopSchema = z.object({ kind: z.literal('owner.stop'), source: z.enum(['phone', 'desktop', 'server']) }).strict()
/** Mac → Server: the owner-selected access mode, for status on any device. */
export const executorModeSchema = z.object({
  kind: z.literal('executor.mode'),
  mode: z.enum(['on-request', 'standing']),
  scopes: z.array(scopeSchema).max(STANDING_SCOPES.length).refine(scopes => scopes.every(scope => STANDING_SCOPES.includes(scope)), 'Not a standing scope'),
  /** null: until the owner switches it off. */
  deadlineAt: wallTimeSchema.nullable(),
  /** Broad scopes are paused while the owner uses the private vault. */
  vaultPaused: z.boolean(),
  homeDirectory: absolutePathSchema,
  /** Present on a Mac that implements ui.preview (EXECUTOR_PREVIEW_PROTOCOL); older Macs never send it. */
  previewProtocol: z.number().int().min(1).max(1000).optional(),
  /** Present on a Mac that implements ios.exec (EXECUTOR_IOS_PROTOCOL) and runs macOS; says nothing about Xcode, that is checked per call. */
  iosProtocol: z.number().int().min(1).max(1000).optional(),
}).strict()
export type ExecutorModeMessage = z.infer<typeof executorModeSchema>

// 64 KiB raw pieces leave room for the base64 and JSON overhead under the 256 KiB frame cap.
const PART_BYTES = 64 * 1024
export const MAX_EXECUTOR_MESSAGE_BYTES = 32 * 1024 * 1024
const MAX_PARTS = Math.ceil(MAX_EXECUTOR_MESSAGE_BYTES / PART_BYTES)
const chunkSchema = z.object({
  kind: z.literal('chunk'), messageId: identifierSchema,
  partIndex: z.number().int().min(0).max(MAX_PARTS - 1),
  partCount: z.number().int().min(2).max(MAX_PARTS),
  bytes: base64UrlSchema.refine(value => Buffer.from(value, 'base64url').length <= PART_BYTES, 'Chunk too large'),
}).strict()
export type ExecutorChunk = z.infer<typeof chunkSchema>

/** A message as sent on the socket: the message itself, or one chunk of a large one. */
export type ExecutorFrame = unknown

/** Frame arrays are sent together in order. No cross-session output queue exists. */
export function encodeExecutorMessage(message: unknown): ExecutorFrame[] {
  const raw = Buffer.from(canonicalJson(message))
  if (raw.length > MAX_EXECUTOR_MESSAGE_BYTES) throw new Error('Executor message too large')
  if (message && typeof message === 'object' && (message as { kind?: unknown }).kind === 'chunk') throw new Error('Nested executor chunks')
  if (raw.length <= PART_BYTES) {
    if (raw.length > MAX_EXECUTOR_FRAME_BYTES) throw new Error('Executor frame too large; chunk payload')
    return [message]
  }
  const messageId = randomBytes(16).toString('base64url')
  const partCount = Math.ceil(raw.length / PART_BYTES)
  return Array.from({ length: partCount }, (_, partIndex) => ({
    kind: 'chunk', messageId, partIndex, partCount,
    bytes: raw.subarray(partIndex * PART_BYTES, (partIndex + 1) * PART_BYTES).toString('base64url'),
  }))
}

/** One bounded assembly per socket; interrupted output is discarded on reconnect. */
export class ExecutorMessageReader {
  #pending?: { id: string; count: number; parts: Buffer[]; bytes: number; started: number }
  constructor(readonly now: () => number = Date.now) {}

  clear(): void { this.#pending = undefined }

  /** `frame` is one decoded JSON frame; returns the message, or undefined while a chunked one is still assembling. */
  open(frame: ExecutorFrame): unknown | undefined {
    if (Buffer.byteLength(JSON.stringify(frame) ?? '') > MAX_EXECUTOR_FRAME_BYTES) throw new Error('Executor frame too large')
    canonicalJson(frame)
    if (!frame || typeof frame !== 'object' || (frame as { kind?: unknown }).kind !== 'chunk') return frame
    const chunk = chunkSchema.parse(frame)
    if (this.#pending && this.now() - this.#pending.started >= 20_000) {
      this.clear()
      throw new Error('Executor chunk assembly expired')
    }
    if (!this.#pending) {
      if (chunk.partIndex !== 0) throw new Error('Missing first executor chunk')
      this.#pending = { id: chunk.messageId, count: chunk.partCount, parts: [], bytes: 0, started: this.now() }
    }
    const pending = this.#pending
    if (chunk.messageId !== pending.id || chunk.partCount !== pending.count || chunk.partIndex !== pending.parts.length) {
      this.clear()
      throw new Error('Reordered or interleaved executor chunks')
    }
    const bytes = Buffer.from(chunk.bytes, 'base64url')
    pending.bytes += bytes.length
    if (pending.bytes > MAX_EXECUTOR_MESSAGE_BYTES) { this.clear(); throw new Error('Executor message too large') }
    pending.parts.push(bytes)
    if (pending.parts.length < pending.count) return undefined
    this.clear()
    const message: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(pending.parts)))
    canonicalJson(message)
    if (message && typeof message === 'object' && (message as { kind?: unknown }).kind === 'chunk') throw new Error('Nested executor chunks')
    return message
  }
}
