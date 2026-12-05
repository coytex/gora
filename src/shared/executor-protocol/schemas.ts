import { z } from 'zod'
import { previewExecArgsSchema } from './preview'
import { iosExecArgsSchema } from './ios'

export const MAX_COMMAND_TTL_MS = 60_000
export const MAX_CLOCK_SKEW_MS = 5_000
export const EXECUTOR_PROTOCOL_VERSION = 1 as const
export const MAX_EXECUTOR_FRAME_BYTES = 256 * 1024
export const EXECUTOR_SESSION_TTL_MS = 15 * 60_000
export const MAX_REQUEST_TTL_MS = 10 * 60_000
export const MAX_SEEN_COMMAND_IDS = 4096
export const HEARTBEAT_INTERVAL_MS = 5000
export const LIVENESS_GRACE_MS = 20_000
export const MAX_SUSPENDED_MS = 5 * 60_000
/** «До конца задачи»: the owner's deliberate choice on the approval card. The grant still has
 * `endsWithTask: true`, so it ends with the run; this deadline is only a safety ceiling for a run that never ends.
 * A short default stays what the card pre-selects and what a plain «Разрешить» issues. */
export const TASK_GRANT_DURATION_MS = 12 * 60 * 60_000
export const MAX_CONSTRAINED_DURATION_MS = TASK_GRANT_DURATION_MS
export const MAX_BROAD_DURATION_MS = TASK_GRANT_DURATION_MS
export const DEFAULT_GRANT_DURATION_MS = 30 * 60_000
/** Broad scopes (terminal, apps, whole screen) take one of these terms only; the last one is «до конца задачи». */
export const BROAD_DURATION_OPTIONS_MS = [15 * 60_000, 30 * 60_000, 60 * 60_000, TASK_GRANT_DURATION_MS] as const
/** Standing ("Постоянный доступ") grants are issued without a per-run dialog
 * after the owner confirmed the mode once in a native dialog. One grant lives
 * at most a day; "until switched off" and "forever" renew grants on demand.
 * Neither has a deadline. "forever" is the owner's explicit choice of access
 * that also returns by itself: the Mac restores it after a Gora restart and
 * keeps it across a re-pairing with the very same server. */
export const MAX_STANDING_GRANT_MS = 24 * 60 * 60_000
export const MIN_STANDING_GRANT_MS = 60_000
export const STANDING_DURATION_OPTIONS = ['until-off', '8h', '24h', 'forever'] as const
export type StandingDuration = (typeof STANDING_DURATION_OPTIONS)[number]
export function standingDurationMs(choice: StandingDuration): number | null {
  return choice === '8h' ? 8 * 60 * 60_000 : choice === '24h' ? 24 * 60 * 60_000 : null
}
/** A terminal command that has not finished after this long is stopped with a clear reason (never a bare SIGTERM).
 * A build or an install may ask for more with `timeoutMs`, up to the maximum; the agent can also poll mac_result. */
export const DEFAULT_TERMINAL_LIMIT_MS = 60 * 60_000
export const MAX_TERMINAL_LIMIT_MS = 4 * 60 * 60_000
/** Managed services (service.start): at most this many run at once; exited ones stay listed for a while so the agent can read why one died. */
export const MAX_MANAGED_SERVICES = 8
export const SERVICE_NAME_MAX = 40
export const SERVICE_LOG_RING_BYTES = 256 * 1024
export const SERVICE_EXITED_KEEP = 10
export const SERVICE_EXITED_KEEP_MS = 30 * 60_000
export const MAX_FILE_READ_BYTES = 8 * 1024 * 1024

export const SCOPES = ['install.typed', 'files.rw', 'ui.browser', 'ui.preview', 'ios.simulator', 'ui.app', 'terminal', 'computer.full'] as const
export const scopeSchema = z.enum(SCOPES)
export type Scope = z.infer<typeof scopeSchema>
export const BROAD_SCOPES: readonly Scope[] = ['ui.app', 'terminal', 'computer.full']
/** computer.full is never part of standing mode: it ignores app targets and file roots. */
export const STANDING_SCOPES: readonly Scope[] = ['terminal', 'files.rw', 'ui.app', 'ui.browser', 'ui.preview', 'install.typed']
export function isBroadScope(scope: Scope): boolean { return BROAD_SCOPES.includes(scope) }
export function maximumDurationMs(scopes: readonly Scope[]): number {
  return scopes.some(isBroadScope) ? MAX_BROAD_DURATION_MS : MAX_CONSTRAINED_DURATION_MS
}
export const scopesSchema = z.array(scopeSchema).min(1).max(SCOPES.length).refine(
  scopes => new Set(scopes).size === scopes.length, 'Scopes must be unique',
)

export enum RejectionCode {
  NO_GRANT = 'NO_GRANT', GRANT_SUSPENDED = 'GRANT_SUSPENDED', GRANT_EXPIRED = 'GRANT_EXPIRED',
  GRANT_REVOKED = 'GRANT_REVOKED', GRANT_COMPLETED = 'GRANT_COMPLETED', WRONG_DEVICE = 'WRONG_DEVICE',
  WRONG_SERVER = 'WRONG_SERVER', WRONG_TASK = 'WRONG_TASK', LINEAGE_DENIED = 'LINEAGE_DENIED',
  DELEGATION_INVALID = 'DELEGATION_INVALID', SCOPE_DENIED = 'SCOPE_DENIED', REPLAY_REJECTED = 'REPLAY_REJECTED',
  STALE_SESSION = 'STALE_SESSION', COMMAND_EXPIRED = 'COMMAND_EXPIRED', COMMAND_NOT_YET_VALID = 'COMMAND_NOT_YET_VALID',
  PATH_OUTSIDE_ROOTS = 'PATH_OUTSIDE_ROOTS', TARGET_NOT_ALLOWED = 'TARGET_NOT_ALLOWED',
  INSTALL_IDENTITY_MISMATCH = 'INSTALL_IDENTITY_MISMATCH', PERSISTENCE_REJECTED = 'PERSISTENCE_REJECTED',
  VAULT_UNLOCKED = 'VAULT_UNLOCKED', PERMISSION_MISSING = 'PERMISSION_MISSING', ADMIN_REQUIRED = 'ADMIN_REQUIRED',
  UNCANCELLABLE = 'UNCANCELLABLE', CLOCK_INCONSISTENT = 'CLOCK_INCONSISTENT',
  SERVICE_LIMIT = 'SERVICE_LIMIT', SERVICE_NOT_FOUND = 'SERVICE_NOT_FOUND', SERVICE_FAILED = 'SERVICE_FAILED',
}
export const rejectionCodeSchema = z.nativeEnum(RejectionCode)
export const GRANT_END_REASONS = ['EXPIRED', 'REVOKED', 'COMPLETED', 'DISCONNECTED', 'RESTART', 'CLOCK_INCONSISTENT'] as const
export const grantEndReasonSchema = z.enum(GRANT_END_REASONS)
export type GrantEndReason = z.infer<typeof grantEndReasonSchema>

export const identifierSchema = z.string().min(1).max(256)
const integer = z.number().int().safe()
export const wallTimeSchema = integer.nonnegative()
const positiveInteger = integer.positive()
export function isCanonicalBase64Url(value: string, bytes?: number): boolean {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) return false
  const decoded = Buffer.from(value, 'base64url')
  return (bytes === undefined || decoded.length === bytes) && decoded.toString('base64url') === value
}
export const base64UrlSchema = z.string().min(1).refine(value => isCanonicalBase64Url(value), 'Expected canonical base64url')
export const nonceSchema = z.string().refine(value => isCanonicalBase64Url(value, 16), 'Expected 16-byte base64url nonce')
export const sessionIdSchema = nonceSchema
export const sha256Schema = z.string().refine(value => /^[a-fA-F0-9]{64}$/.test(value) || isCanonicalBase64Url(value, 32), 'Expected SHA-256 hex or base64url')
export const signatureSchema = z.string().refine(value => isCanonicalBase64Url(value, 64), 'Expected Ed25519 signature')
function randomIdSchema(prefix: string) {
  return z.string().max(128).refine(value => value.startsWith(prefix) && isCanonicalBase64Url(value.slice(prefix.length), 16), `Expected ${prefix} + 16-byte base64url`)
}
export const requestIdSchema = randomIdSchema('req-')
export const grantIdSchema = randomIdSchema('grt-')
export const approvalIdSchema = randomIdSchema('apr-')
export const commandIdSchema = randomIdSchema('cmd-')
export const agentPathSchema = z.array(identifierSchema).min(1).max(8)
const signingFields = { alg: z.literal('Ed25519'), kid: identifierSchema, signature: signatureSchema, nonce: nonceSchema }

export const installSpecSchema = z.object({
  kind: z.enum(['brew-cask', 'brew-formula', 'pkg', 'dmg', 'mas']), identifier: identifierSchema,
  displayName: z.string().min(1).max(256), source: z.string().min(1).max(2048),
  expectedTeamId: identifierSchema.optional(), expectedSha256: sha256Schema.optional(),
}).strict()
export type InstallSpec = z.infer<typeof installSpecSchema>

// Actual $HOME, userData, vault paths and symlink confinement require a local
// capability preflight; this schema rejects unsafe lexical roots without I/O.
export const serviceIdSchema = z.string().regex(/^svc-[A-Za-z0-9_-]{8,64}$/)
export const absolutePathSchema = z.string().min(1).max(4096).refine(
  path => path.startsWith('/') && !path.includes('\0') && !path.split('/').some(part => part === '.' || part === '..'),
  'Expected an absolute path without traversal',
)
export const fileRootSchema = z.object({
  path: absolutePathSchema.refine(path => !/(?:^|\/)\.(?:ssh|gnupg)(?:\/|$)|(?:^|\/)Library\/(?:Keychains|LaunchAgents|LaunchDaemons)(?:\/|$)/.test(path), 'Forbidden private or persistence root'),
  mode: z.enum(['ro', 'rw']),
}).strict()
export type FileRoot = z.infer<typeof fileRootSchema>
export const fileRootsSchema = z.array(fileRootSchema).min(1).max(8).refine(roots => new Set(roots.map(root => root.path)).size === roots.length, 'Duplicate file roots')
export const uiTargetSchema = z.object({ bundleId: z.string().regex(/^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/) }).strict()
export const uiTargetsSchema = z.array(uiTargetSchema).min(1).max(8).refine(targets => new Set(targets.map(target => target.bundleId)).size === targets.length, 'Duplicate UI targets')
export type UiTarget = z.infer<typeof uiTargetSchema>
const scopeDetailFields = { install: installSpecSchema.optional(), fileRoots: fileRootsSchema.optional(), uiTargets: uiTargetsSchema.optional() }
function checkScopeDetails(record: { scopes: Scope[]; install?: InstallSpec; fileRoots?: FileRoot[]; uiTargets?: UiTarget[] }, context: z.RefinementCtx): void {
  for (const [scope, field] of [['install.typed', 'install'], ['files.rw', 'fileRoots'], ['ui.app', 'uiTargets']] as const) {
    if (record.scopes.includes(scope) !== (record[field] !== undefined)) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: [field], message: `${field} is required exactly when ${scope} is present` })
    }
  }
}
function checkLifetime(record: { issuedAt: number; expiresAt: number }, max: number, context: z.RefinementCtx): void {
  if (record.expiresAt <= record.issuedAt || record.expiresAt - record.issuedAt > max) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['expiresAt'], message: `Validity must be positive and no longer than ${max}ms` })
  }
}
const runIdentityFields = {
  serverId: identifierSchema, profileId: identifierSchema, deviceId: identifierSchema, ownerId: identifierSchema,
  taskId: identifierSchema, runId: identifierSchema, chatId: identifierSchema,
}
export const accessRequestSchema = z.object({
  version: z.literal(EXECUTOR_PROTOCOL_VERSION), kind: z.literal('access.request'), requestId: requestIdSchema,
  ...runIdentityFields,
  agent: z.object({ agentId: identifierSchema, engine: identifierSchema, name: z.string().min(1).max(256) }).strict(),
  lineageRoot: agentPathSchema, scopes: scopesSchema, intent: z.string().max(400), ...scopeDetailFields,
  requestedDurationMs: positiveInteger.optional(), issuedAt: wallTimeSchema, expiresAt: wallTimeSchema,
  ...signingFields,
}).strict().superRefine((record, context) => {
  checkLifetime(record, MAX_REQUEST_TTL_MS, context)
  checkScopeDetails(record, context)
  if (record.kid !== record.serverId) context.addIssue({ code: z.ZodIssueCode.custom, path: ['kid'], message: 'Request signer must be the server' })
})
export type AccessRequest = z.infer<typeof accessRequestSchema>

export const grantSchema = z.object({
  version: z.literal(EXECUTOR_PROTOCOL_VERSION), kind: z.literal('grant'), grantId: grantIdSchema,
  requestId: requestIdSchema, requestHash: sha256Schema, ...runIdentityFields,
  lineageRoot: agentPathSchema, scopes: scopesSchema, ...scopeDetailFields,
  approvalId: approvalIdSchema, approvalKind: z.enum(['in-app', 'in-app+native', 'standing']),
  issuedAt: wallTimeSchema, deadlineAt: wallTimeSchema, durationMs: positiveInteger, endsWithTask: z.boolean(),
  ...signingFields,
}).strict().superRefine((record, context) => {
  checkScopeDetails(record, context)
  if (record.kid !== record.deviceId) context.addIssue({ code: z.ZodIssueCode.custom, path: ['kid'], message: 'Grant signer must be the Mac' })
  if (record.deadlineAt !== record.issuedAt + record.durationMs) context.addIssue({ code: z.ZodIssueCode.custom, path: ['deadlineAt'], message: 'Deadline must equal approval time plus duration' })
  if (record.approvalKind === 'standing') {
    // Confirmed once natively when the owner switched standing mode on; it
    // outlives one run (endsWithTask false) but never includes computer.full.
    if (record.endsWithTask) context.addIssue({ code: z.ZodIssueCode.custom, path: ['endsWithTask'], message: 'Standing grants do not end with one task' })
    if (record.durationMs > MAX_STANDING_GRANT_MS) context.addIssue({ code: z.ZodIssueCode.custom, path: ['durationMs'], message: 'Standing grant exceeds one day' })
    if (record.scopes.some(scope => !STANDING_SCOPES.includes(scope))) context.addIssue({ code: z.ZodIssueCode.custom, path: ['scopes'], message: 'Scope is not available in standing mode' })
    return
  }
  if (record.durationMs > maximumDurationMs(record.scopes)) context.addIssue({ code: z.ZodIssueCode.custom, path: ['durationMs'], message: 'Duration exceeds scope maximum' })
  if (record.scopes.some(isBroadScope) && !(BROAD_DURATION_OPTIONS_MS as readonly number[]).includes(record.durationMs)) context.addIssue({ code: z.ZodIssueCode.custom, path: ['durationMs'], message: 'Broad duration must be 15, 30 or 60 minutes or until the end of the task' })
  if (record.scopes.some(isBroadScope) && record.approvalKind !== 'in-app+native') context.addIssue({ code: z.ZodIssueCode.custom, path: ['approvalKind'], message: 'Broad scopes require native approval' })
})
export type Grant = z.infer<typeof grantSchema>
/** Standing grants are bound to the paired server, profile, owner and Mac, not to one run. */
export function isStandingGrant(grant: Pick<Grant, 'approvalKind' | 'endsWithTask'>): boolean {
  return grant.approvalKind === 'standing' && grant.endsWithTask === false
}

// Grant lookup, strict prefix, narrowing, signer identity, nonce uniqueness and
// wall skew are contextual admission checks (slice 4). A delegation always
// narrows the grant itself (depth one): there is no parent delegation field, so
// a delegated child cannot delegate further.
export const delegationSchema = z.object({
  kind: z.literal('delegation'), delegationId: identifierSchema, grantId: grantIdSchema,
  agentPath: agentPathSchema, scopes: scopesSchema,
  fileRoots: fileRootsSchema.optional(), uiTargets: uiTargetsSchema.optional(),
  deadlineAt: wallTimeSchema, issuedAt: wallTimeSchema, ...signingFields,
}).strict().superRefine((record, context) => {
  if (record.deadlineAt <= record.issuedAt) context.addIssue({ code: z.ZodIssueCode.custom, path: ['deadlineAt'], message: 'Delegation must expire after issue time' })
  if (record.fileRoots && !record.scopes.includes('files.rw') && !record.scopes.includes('computer.full')) context.addIssue({ code: z.ZodIssueCode.custom, path: ['fileRoots'], message: 'Delegation roots require file scope' })
  if (record.uiTargets && !record.scopes.includes('ui.app') && !record.scopes.includes('computer.full')) context.addIssue({ code: z.ZodIssueCode.custom, path: ['uiTargets'], message: 'Delegation targets require UI scope' })
})
export type Delegation = z.infer<typeof delegationSchema>

// §6 names operations but does not fix their argument wire format. This is the
// explicit v1 subset; no arbitrary argument object or arbitrary op is accepted.
// Mirror-only guards on every files operation the Mac mirror uses; the model-facing schema below leaves them out, so an agent can neither
// set nor unset them. noSymlinks: a link anywhere below the grant root (final name included) is refused (PATH_OUTSIDE_ROOTS with
// reason 'symlink'); ordinary calls follow a link whose real target stays inside a grant root. confineTo: the real path must also be
// inside this folder, which must itself be inside a grant root (reason 'confine').
const MIRROR_GUARD_KEYS = { noSymlinks: true, confineTo: true } as const
const mirrorGuard = { noSymlinks: z.boolean().optional(), confineTo: absolutePathSchema.optional() }
const pathArgs = z.object({ path: absolutePathSchema, ...mirrorGuard }).strict()
// ifMatchSha256: move to the Trash only while the file still has this content (a regular file; the executor checks it itself)
const trashArgs = z.object({ path: absolutePathSchema, ifMatchSha256: sha256Schema.optional(), ...mirrorGuard }).strict()
const bundleId = uiTargetSchema.shape.bundleId.optional()
export const operationArgsSchemas = {
  'files.list': pathArgs, 'files.stat': pathArgs, 'files.mkdir': pathArgs, 'files.trash': trashArgs,
  'files.read': z.object({ path: absolutePathSchema, offset: integer.nonnegative(), length: positiveInteger.max(MAX_FILE_READ_BYTES), ...mirrorGuard }).strict(),
  'files.write': z.object({ path: absolutePathSchema, content: z.string().refine(value => value === '' || isCanonicalBase64Url(value), 'Expected base64url file content'), ifMatchSha256: sha256Schema.optional(), ifMatchMtimeMs: z.number().finite().nonnegative().optional(), atomic: z.boolean(), createOnly: z.boolean().optional(), mode: integer.nonnegative().max(0o777).optional(), ...mirrorGuard }).strict(),
  'files.move': z.object({ from: absolutePathSchema, to: absolutePathSchema, ...mirrorGuard }).strict(),
  'terminal.spawn': z.object({ argv: z.array(z.string().refine(value => !value.includes('\0'), 'NUL is not allowed')).min(1).max(4096).refine(argv => argv[0].length > 0, 'Program is required'), cwd: absolutePathSchema.optional(), interactive: z.boolean().optional(), timeoutMs: z.number().int().min(1_000).max(MAX_TERMINAL_LIMIT_MS).optional() }).strict(),
  'terminal.stdin': z.object({ commandId: commandIdSchema, data: z.string() }).strict(),
  // Managed services: started like terminal.spawn but kept running after the call (see capabilities/terminal.ts).
  'service.start': z.object({
    name: z.string().min(1).max(SERVICE_NAME_MAX).refine(value => !/[\u0000-\u001f\u007f\p{Cf}\p{Zl}\p{Zp}]/u.test(value) && value.trim().length > 0, 'Name must be plain text'),
    argv: z.array(z.string().refine(value => !value.includes('\0'), 'NUL is not allowed')).min(1).max(4096).refine(argv => argv.length === 0 || argv[0].length > 0, 'Program is required'),
    cwd: absolutePathSchema.optional(), port: z.number().int().min(1).max(65535).optional(),
  }).strict(),
  'service.list': z.object({}).strict(),
  'service.logs': z.object({ serviceId: serviceIdSchema, tailBytes: z.number().int().min(1).max(SERVICE_LOG_RING_BYTES).optional() }).strict(),
  'service.stop': z.object({ serviceId: serviceIdSchema }).strict(),
  'ui.click': z.object({ x: z.number().finite(), y: z.number().finite(), bundleId }).strict(),
  'ui.move': z.object({ x: z.number().finite(), y: z.number().finite(), bundleId }).strict(),
  'ui.scroll': z.object({ x: z.number().finite(), y: z.number().finite(), deltaX: z.number().int().min(-1000).max(1000), deltaY: z.number().int().min(-1000).max(1000), bundleId }).strict(),
  'ui.type': z.object({ text: z.string().max(16000), bundleId }).strict(),
  'ui.key': z.object({ key: z.enum(['return', 'tab', 'escape', 'space', 'backspace', 'delete', 'left', 'right', 'up', 'down', 'home', 'end', 'pageup', 'pagedown']), modifiers: z.array(z.enum(['command', 'control', 'option', 'shift'])).max(4).optional(), bundleId }).strict(),
  'ui.inspect': z.object({ bundleId }).strict(),
  'ui.screenshot': z.object({ bundleId }).strict(),
  'ui.stream.start': z.object({ bundleId }).strict(),
  'ui.stream.stop': z.object({ streamId: identifierSchema, bundleId }).strict(),
  'browser.navigate': z.object({ url: z.string().url() }).strict(),
  'browser.click': z.object({ selector: z.string().min(1) }).strict(),
  'browser.type': z.object({ selector: z.string().min(1), text: z.string() }).strict(),
  'browser.screenshot': z.object({}).strict(),
  // The owner's Preview panel (src/shared/executor-protocol/preview.ts). The server fills chatId; never offered to mac_command.
  'preview.exec': previewExecArgsSchema,
  // The iOS Simulator on the owner's Mac (src/shared/executor-protocol/ios.ts). Needs the owner's approval card; never offered to mac_command.
  'ios.exec': iosExecArgsSchema,
  'install.run': z.object({}).strict(),
} as const
export type ExecutorOperation = keyof typeof operationArgsSchemas
const operations = Object.keys(operationArgsSchemas) as [ExecutorOperation, ...ExecutorOperation[]]
export const operationSchema = z.enum(operations)
function scopeAllowsOperation(scope: Scope, op: ExecutorOperation): boolean {
  if (scope === 'computer.full') return /^(terminal|service|ui|files)\./.test(op)
  if (scope === 'install.typed') return op.startsWith('install.')
  if (scope === 'files.rw') return op.startsWith('files.')
  if (scope === 'ui.browser') return op.startsWith('browser.')
  if (scope === 'ui.preview') return op.startsWith('preview.')
  if (scope === 'ios.simulator') return op.startsWith('ios.')
  if (scope === 'ui.app') return op.startsWith('ui.')
  return op.startsWith('terminal.') || op.startsWith('service.')
}
/** Scopes able to run an operation, narrowest first. */
export function scopesForOperation(op: ExecutorOperation): Scope[] {
  return SCOPES.filter(scope => scopeAllowsOperation(scope, op)).sort((a, b) => Number(a === 'computer.full') - Number(b === 'computer.full'))
}
/** The model-facing typed operation: `{ op, args }` validated per operation. */
/** Operations the model may name in mac_command. Preview control has its own tools: its chatId comes from the run, not from the model. */
const modelOperations = operations.filter(op => !op.startsWith('preview.') && !op.startsWith('ios.'))
/** What the model may pass: the wire schema without the mirror-only guards. */
const modelArgsSchema = (op: ExecutorOperation): z.ZodTypeAny => {
  const schema = operationArgsSchemas[op]
  return op.startsWith('files.') ? (schema as z.AnyZodObject).omit(MIRROR_GUARD_KEYS).strict() : schema
}
export const macOperationSchema = z.discriminatedUnion('op', modelOperations.map(op => z.object({ op: z.literal(op), args: modelArgsSchema(op) }).strict()) as unknown as [
  z.ZodObject<{ op: z.ZodLiteral<ExecutorOperation>; args: z.ZodTypeAny }>, z.ZodObject<{ op: z.ZodLiteral<ExecutorOperation>; args: z.ZodTypeAny }>, ...z.ZodObject<{ op: z.ZodLiteral<ExecutorOperation>; args: z.ZodTypeAny }>[],
])
export type MacOperation = { [Op in ExecutorOperation]: { op: Op; args: z.infer<(typeof operationArgsSchemas)[Op]> } }[ExecutorOperation]
const checkedCommandEnvelopeSchema = z.object({
  version: z.literal(EXECUTOR_PROTOCOL_VERSION), kind: z.literal('cmd'), commandId: commandIdSchema,
  sessionId: sessionIdSchema, sequence: positiveInteger, issuedAt: wallTimeSchema, expiresAt: wallTimeSchema,
  grantId: grantIdSchema, delegationId: identifierSchema.optional(), agentPath: agentPathSchema,
  taskId: identifierSchema, runId: identifierSchema, scope: scopeSchema, op: operationSchema, args: z.unknown(),
}).strict().superRefine((record, context) => {
  checkLifetime(record, MAX_COMMAND_TTL_MS, context)
  if (!scopeAllowsOperation(record.scope, record.op)) context.addIssue({ code: z.ZodIssueCode.custom, path: ['scope'], message: 'Scope does not match operation family' })
  const args = operationArgsSchemas[record.op].safeParse(record.args)
  if (!args.success) for (const issue of args.error.issues) context.addIssue({ ...issue, path: ['args', ...issue.path] })
  if (record.scope === 'ui.app' && args.success && !('bundleId' in args.data && args.data.bundleId)) context.addIssue({ code: z.ZodIssueCode.custom, path: ['args', 'bundleId'], message: 'ui.app requires a bundle target' })
})
type CommandMetadata = Omit<z.infer<typeof checkedCommandEnvelopeSchema>, 'op' | 'args'>
export type CommandEnvelope = {
  [Op in ExecutorOperation]: CommandMetadata & { op: Op; args: z.infer<(typeof operationArgsSchemas)[Op]> }
}[ExecutorOperation]
// The refinement checks the op-specific schema, including its required args.
export const commandEnvelopeSchema = checkedCommandEnvelopeSchema as unknown as z.ZodType<CommandEnvelope>
export type ExecutorCommand = CommandEnvelope
