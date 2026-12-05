import { describe, expect, it } from 'vitest'
import {
  accessRequestSchema,
  commandEnvelopeSchema,
  macOperationSchema,
  delegationSchema,
  grantSchema,
  maximumDurationMs, TASK_GRANT_DURATION_MS, BROAD_DURATION_OPTIONS_MS, DEFAULT_GRANT_DURATION_MS,
  RejectionCode,
  rejectionCodeSchema,
} from '../schemas'

const randomId = 'A'.repeat(22)
const signature = 'A'.repeat(86)
const request = {
  version: 1, kind: 'access.request', requestId: `req-${randomId}`,
  serverId: 'srv-owner', profileId: 'profile', deviceId: 'macexec-owner', ownerId: 'owner',
  taskId: 'task', runId: 'run', chatId: 'chat',
  agent: { agentId: 'agent', engine: 'claude', name: 'Agent' }, lineageRoot: ['run', 'agent'],
  scopes: ['ui.browser'], intent: 'Read the page', issuedAt: 1000, expiresAt: 601000,
  nonce: randomId, alg: 'Ed25519', kid: 'srv-owner', signature,
}
const grant = {
  version: 1, kind: 'grant', grantId: `grt-${randomId}`, requestId: request.requestId,
  requestHash: 'A'.repeat(43), serverId: request.serverId, profileId: 'profile', deviceId: request.deviceId,
  ownerId: 'owner', taskId: 'task', runId: 'run', chatId: 'chat', lineageRoot: ['run', 'agent'],
  scopes: ['ui.browser'], approvalId: `apr-${randomId}`, approvalKind: 'in-app',
  issuedAt: 1000, deadlineAt: 1_801_000, durationMs: 1_800_000, endsWithTask: true,
  nonce: randomId, alg: 'Ed25519', kid: request.deviceId, signature,
}
const cmd = {
  version: 1, kind: 'cmd', commandId: `cmd-${randomId}`, sessionId: randomId, sequence: 1,
  issuedAt: 1000, expiresAt: 61000, grantId: grant.grantId, agentPath: ['run', 'agent'],
  taskId: 'task', runId: 'run', scope: 'files.rw', op: 'files.read', args: { path: '/Volumes/work/a', offset: 0, length: 12 },
}

describe('executor signed record schemas', () => {
  it('accepts exact bounded access requests and rejects extra authority fields', () => {
    expect(accessRequestSchema.safeParse(request).success).toBe(true)
    expect(accessRequestSchema.safeParse({ ...request, approved: true }).success).toBe(false)
    expect(accessRequestSchema.safeParse({ ...request, agent: { ...request.agent, approved: true } }).success).toBe(false)
  })
  it.each([
    { scopes: [] }, { scopes: ['terminal', 'terminal'] }, { scopes: ['workspace.read'] },
    { lineageRoot: [] }, { lineageRoot: Array(9).fill('agent') }, { intent: 'a'.repeat(401) },
    { requestId: 'req-bad' }, { nonce: 'not-a-nonce' }, { signature: 'bad' },
    { kid: 'other-server' }, { alg: 'HS256' }, { issuedAt: 1.5 },
    { expiresAt: 1000 }, { expiresAt: 601001 }, { requestedDurationMs: -1 },
  ])('rejects malformed request constraints %j', (patch) => {
    expect(accessRequestSchema.safeParse({ ...request, ...patch }).success).toBe(false)
  })
  it('requires corresponding scope details and forbids irrelevant details', () => {
    expect(accessRequestSchema.safeParse({ ...request, scopes: ['install.typed'] }).success).toBe(false)
    expect(accessRequestSchema.safeParse({ ...request, scopes: ['files.rw'] }).success).toBe(false)
    expect(accessRequestSchema.safeParse({ ...request, scopes: ['ui.app'] }).success).toBe(false)
    expect(accessRequestSchema.safeParse({ ...request, uiTargets: [{ bundleId: 'com.apple.TextEdit' }] }).success).toBe(false)
    expect(accessRequestSchema.safeParse({ ...request, scopes: ['files.rw'], fileRoots: [{ path: '/Volumes/work', mode: 'rw' }] }).success).toBe(true)
    expect(accessRequestSchema.safeParse({ ...request, scopes: ['ui.app'], uiTargets: [{ bundleId: 'com.apple.TextEdit' }] }).success).toBe(true)
    expect(accessRequestSchema.safeParse({ ...request, scopes: ['install.typed'], install: { kind: 'brew-cask', identifier: 'firefox', displayName: 'Firefox', source: 'homebrew/cask' } }).success).toBe(true)
  })
  it.each(['relative', '~/work', '/Users/me/.ssh', '/Users/me/Library/Keychains', '/Users/me/.gnupg', '/Users/me/Library/LaunchAgents', '/Volumes/work/../work'])('rejects unsafe root syntax %s', (path) => {
    expect(accessRequestSchema.safeParse({ ...request, scopes: ['files.rw'], fileRoots: [{ path, mode: 'rw' }] }).success).toBe(false)
  })
  it('accepts signed grants with local approval duration and signer binding', () => {
    expect(grantSchema.safeParse(grant).success).toBe(true)
    expect(grantSchema.safeParse({ ...grant, kid: request.serverId }).success).toBe(false)
    expect(grantSchema.safeParse({ ...grant, deadlineAt: grant.deadlineAt + 1 }).success).toBe(false)
    expect(grantSchema.safeParse({ ...grant, scopes: ['terminal'], approvalKind: 'in-app' }).success).toBe(false)
    expect(grantSchema.safeParse({ ...grant, scopes: ['terminal'], approvalKind: 'in-app+native' }).success).toBe(true)
    expect(grantSchema.safeParse({ ...grant, scopes: ['terminal'], approvalKind: 'in-app+native', durationMs: 1_000, deadlineAt: 2_000 }).success).toBe(false)
    expect(grantSchema.safeParse({ ...grant, durationMs: 1_000, deadlineAt: 2_000 }).success).toBe(true)
    expect(grantSchema.safeParse({ ...grant, durationMs: 14_400_000, deadlineAt: 14_401_000 }).success).toBe(true)
    expect(grantSchema.safeParse({ ...grant, scopes: ['terminal'], approvalKind: 'in-app+native', durationMs: 3_600_001, deadlineAt: 3_601_001 }).success).toBe(false)
  })
  it('accepts «until the end of the task» for broad and narrow grants, and nothing between or beyond', () => {
    const task = TASK_GRANT_DURATION_MS
    expect(task).toBe(12 * 3_600_000)
    expect(grantSchema.safeParse({ ...grant, scopes: ['terminal'], approvalKind: 'in-app+native', durationMs: task, deadlineAt: 1_000 + task }).success).toBe(true)
    expect(grantSchema.safeParse({ ...grant, scopes: ['terminal'], approvalKind: 'in-app+native', durationMs: 2 * 3_600_000, deadlineAt: 1_000 + 2 * 3_600_000 }).success).toBe(false)
    expect(grantSchema.safeParse({ ...grant, scopes: ['terminal'], approvalKind: 'in-app+native', durationMs: task + 1, deadlineAt: 1_001 + task }).success).toBe(false)
    expect(grantSchema.safeParse({ ...grant, durationMs: task, deadlineAt: 1_000 + task }).success).toBe(true)
    expect(grantSchema.safeParse({ ...grant, durationMs: task + 1, deadlineAt: 1_001 + task }).success).toBe(false)
  })
  it('caps every scope set at the task ceiling and the broad terms are the short ones plus the task term', () => {
    expect(maximumDurationMs(['files.rw'])).toBe(TASK_GRANT_DURATION_MS)
    expect(maximumDurationMs(['files.rw', 'terminal'])).toBe(TASK_GRANT_DURATION_MS)
    expect([...BROAD_DURATION_OPTIONS_MS]).toEqual([900_000, 1_800_000, 3_600_000, TASK_GRANT_DURATION_MS])
    expect(DEFAULT_GRANT_DURATION_MS).toBe(1_800_000)
  })
  it('validates delegations structurally without pretending to establish narrowing', () => {
    const delegation = { kind: 'delegation', delegationId: 'delegation-1', grantId: grant.grantId, agentPath: ['run', 'agent', 'child'], scopes: ['ui.browser'], deadlineAt: 2000, issuedAt: 1000, nonce: randomId, alg: 'Ed25519', kid: request.serverId, signature }
    expect(delegationSchema.safeParse(delegation).success).toBe(true)
    expect(delegationSchema.safeParse({ ...delegation, scopes: ['terminal', 'terminal'] }).success).toBe(false)
    expect(delegationSchema.safeParse({ ...delegation, agentPath: Array(9).fill('a') }).success).toBe(false)
    expect(delegationSchema.safeParse({ ...delegation, taskId: 'other-task' }).success).toBe(false)
  })
})

describe('executor command and wire schemas', () => {
  it('supports a finite nonnegative expected mtime for conditional file writes', () => {
    const write = { ...cmd, op: 'files.write', args: { path: '/Volumes/work/a', content: '', atomic: true, ifMatchMtimeMs: 1234.5 } }
    expect(commandEnvelopeSchema.safeParse(write).success).toBe(true)
    for (const ifMatchMtimeMs of [-1, NaN, Infinity, '1234']) {
      expect(commandEnvelopeSchema.safeParse({ ...write, args: { ...write.args, ifMatchMtimeMs } }).success).toBe(false)
    }
  })
  it('accepts a boolean createOnly on file writes and nothing else new', () => {
    const write = { ...cmd, op: 'files.write', args: { path: '/Volumes/work/a', content: '', atomic: false, createOnly: true } }
    expect(commandEnvelopeSchema.safeParse(write).success).toBe(true)
    expect(commandEnvelopeSchema.safeParse({ ...write, args: { ...write.args, createOnly: 'yes' } }).success).toBe(false)
    expect(commandEnvelopeSchema.safeParse({ ...write, args: { ...write.args, overwrite: true } }).success).toBe(false)
  })
  it('accepts a permission mode (bits only) on file writes and a hash guard on trash, nothing else new', () => {
    const write = { ...cmd, op: 'files.write', args: { path: '/Volumes/work/a', content: '', atomic: true, createOnly: true, mode: 0o755 } }
    expect(commandEnvelopeSchema.safeParse(write).success).toBe(true)
    for (const mode of [-1, 0o1000, 0o4755, 1.5, '755']) expect(commandEnvelopeSchema.safeParse({ ...write, args: { ...write.args, mode } }).success).toBe(false)
    const trash = { ...cmd, op: 'files.trash', args: { path: '/Volumes/work/a', ifMatchSha256: 'ab'.repeat(32) } }
    expect(commandEnvelopeSchema.safeParse(trash).success).toBe(true)
    expect(commandEnvelopeSchema.safeParse({ ...trash, args: { path: '/Volumes/work/a' } }).success).toBe(true)
    expect(commandEnvelopeSchema.safeParse({ ...trash, args: { ...trash.args, ifMatchSha256: 'xyz' } }).success).toBe(false)
    expect(commandEnvelopeSchema.safeParse({ ...trash, args: { ...trash.args, force: true } }).success).toBe(false)
  })
  it('accepts the mirror-only noSymlinks and confineTo on the wire for every files operation, but never from the model', () => {
    const guard = { noSymlinks: true, confineTo: '/Volumes/work' }
    const ops: Array<[string, Record<string, unknown>]> = [
      ['files.list', { path: '/Volumes/work/a' }], ['files.stat', { path: '/Volumes/work/a' }], ['files.mkdir', { path: '/Volumes/work/a' }], ['files.trash', { path: '/Volumes/work/a' }],
      ['files.read', { path: '/Volumes/work/a', offset: 0, length: 4 }], ['files.write', { path: '/Volumes/work/a', content: '', atomic: true }],
      ['files.move', { from: '/Volumes/work/a', to: '/Volumes/work/b' }],
    ]
    for (const [op, args] of ops) {
      expect(commandEnvelopeSchema.safeParse({ ...cmd, op, args: { ...args, ...guard } }).success, op).toBe(true)
      expect(commandEnvelopeSchema.safeParse({ ...cmd, op, args: { ...args, noSymlinks: 'yes' } }).success, op).toBe(false)
      expect(commandEnvelopeSchema.safeParse({ ...cmd, op, args: { ...args, confineTo: 'relative' } }).success, op).toBe(false)
      expect(macOperationSchema.safeParse({ op, args }).success, op).toBe(true)
      expect(macOperationSchema.safeParse({ op, args: { ...args, noSymlinks: false } }).success, op).toBe(false)
      expect(macOperationSchema.safeParse({ op, args: { ...args, confineTo: '/Volumes/work' } }).success, op).toBe(false)
    }
  })
  it('validates command metadata and typed file read arguments', () => {
    expect(commandEnvelopeSchema.safeParse(cmd).success).toBe(true)
    expect(commandEnvelopeSchema.safeParse({ ...cmd, args: { ...cmd.args, length: 8 * 1024 * 1024 + 1 } }).success).toBe(false)
    expect(commandEnvelopeSchema.safeParse({ ...cmd, args: { ...cmd.args, argv: ['sh'] } }).success).toBe(false)
  })
  it.each([
    { sequence: 0 }, { sequence: Number.MAX_SAFE_INTEGER + 1 }, { commandId: 'cmd-short' },
    { sessionId: 'short' }, { expiresAt: 61001 }, { expiresAt: 1000 },
    { scope: 'terminal' }, { op: 'files.exec' }, { agentPath: [] }, { extra: true },
  ])('rejects invalid command fields %j', (patch) => {
    expect(commandEnvelopeSchema.safeParse({ ...cmd, ...patch }).success).toBe(false)
  })
  it('rejects absent, null or unchecked argument values', () => {
    const { args: _args, ...withoutArgs } = cmd
    expect(commandEnvelopeSchema.safeParse(withoutArgs).success).toBe(false)
    expect(commandEnvelopeSchema.safeParse({ ...cmd, args: null }).success).toBe(false)
    expect(commandEnvelopeSchema.safeParse({ ...cmd, args: {} }).success).toBe(false)
    expect(commandEnvelopeSchema.safeParse({ ...cmd, scope: 'install.typed', op: 'install.run', args: undefined }).success).toBe(false)
  })
  it('requires an app target for ui.app and permits full-computer UI without a target', () => {
    const ui = { ...cmd, scope: 'ui.app', op: 'ui.click', args: { x: 1, y: 2 } }
    expect(commandEnvelopeSchema.safeParse(ui).success).toBe(false)
    expect(commandEnvelopeSchema.safeParse({ ...ui, args: { ...ui.args, bundleId: 'com.apple.TextEdit' } }).success).toBe(true)
    expect(commandEnvelopeSchema.safeParse({ ...ui, scope: 'computer.full' }).success).toBe(true)
  })
  it('exports every protocol rejection code without inventing success/error codes', () => {
    expect(rejectionCodeSchema.parse('CLOCK_INCONSISTENT')).toBe(RejectionCode.CLOCK_INCONSISTENT)
    expect(rejectionCodeSchema.safeParse('DISCONNECTED').success).toBe(false)
  })
})
