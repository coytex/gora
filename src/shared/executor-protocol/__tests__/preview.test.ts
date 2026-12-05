import { describe, expect, it } from 'vitest'
import { BROAD_SCOPES, SCOPES, STANDING_SCOPES, commandEnvelopeSchema, grantSchema, macOperationSchema, operationArgsSchemas, scopesForOperation } from '../schemas'
import { executorModeSchema } from '../wire'
import { EXECUTOR_PREVIEW_PROTOCOL, PREVIEW_ACTIONS, PREVIEW_ERROR_CODES, PREVIEW_ERROR_HINTS, previewExecArgsSchema } from '../preview'

const id = 'A'.repeat(22)
const envelope = (patch: Record<string, unknown>) => ({
  version: 1, kind: 'cmd', commandId: `cmd-${id}`, sessionId: id, sequence: 1, issuedAt: 1000, expiresAt: 61000,
  grantId: `grt-${id}`, agentPath: ['run', 'agent'], taskId: 'task', runId: 'run', scope: 'ui.preview', op: 'preview.exec',
  args: { action: 'snapshot', chatId: 'chat-1' }, ...patch,
})

describe('ui.preview scope', () => {
  it('is a narrow scope: not broad, allowed in standing mode, and the only one that covers preview.exec', () => {
    expect(SCOPES).toContain('ui.preview')
    expect(BROAD_SCOPES).not.toContain('ui.preview')
    expect(STANDING_SCOPES).toContain('ui.preview')
    expect(scopesForOperation('preview.exec')).toEqual(['ui.preview'])
    // neither the browser scope nor full control reaches the owner's preview window
    expect(scopesForOperation('browser.click')).not.toContain('ui.preview')
    expect(scopesForOperation('preview.exec')).not.toContain('computer.full')
    expect(scopesForOperation('preview.exec')).not.toContain('ui.browser')
  })

  it('binds the operation to the scope in a command envelope', () => {
    expect(commandEnvelopeSchema.safeParse(envelope({})).success).toBe(true)
    for (const scope of ['ui.browser', 'ui.app', 'terminal', 'files.rw', 'computer.full']) {
      expect(commandEnvelopeSchema.safeParse(envelope({ scope })).success, scope).toBe(false)
    }
    expect(commandEnvelopeSchema.safeParse(envelope({ op: 'browser.navigate', args: { url: 'http://localhost:5300/' } })).success).toBe(false)
  })

  it('rejects typed args that are not exactly one preview action', () => {
    for (const args of [
      { action: 'eval', chatId: 'c', code: '1+1' }, { action: 'snapshot' }, { action: 'snapshot', chatId: 'c', extra: 1 },
      { action: 'click', chatId: 'c', ref: 'node-1' }, { action: 'click', chatId: 'c' }, { action: 'open', chatId: 'c', url: '' },
    ]) {
      expect(commandEnvelopeSchema.safeParse(envelope({ args })).success, JSON.stringify(args)).toBe(false)
    }
  })

  it('is never offered to the model-facing mac_command: its chat comes from the run', () => {
    expect(macOperationSchema.safeParse({ op: 'preview.exec', args: { action: 'snapshot', chatId: 'someone-elses-chat' } }).success).toBe(false)
    expect(macOperationSchema.safeParse({ op: 'browser.screenshot', args: {} }).success).toBe(true)
    expect(Object.keys(operationArgsSchemas)).toContain('preview.exec')
  })

  it('may be granted per run (30 minutes, no dialog) or standing', () => {
    const grant = {
      version: 1, kind: 'grant', grantId: `grt-${id}`, requestId: `req-${id}`, requestHash: 'A'.repeat(43), serverId: 'srv', profileId: 'p', deviceId: 'macexec-x', ownerId: 'o',
      taskId: 't', runId: 'r', chatId: 'c', lineageRoot: ['r'], scopes: ['ui.preview'], approvalId: `apr-${id}`, approvalKind: 'in-app',
      issuedAt: 1000, deadlineAt: 1_801_000, durationMs: 1_800_000, endsWithTask: true, nonce: id, alg: 'Ed25519', kid: 'macexec-x', signature: 'A'.repeat(86),
    }
    expect(grantSchema.safeParse(grant).success).toBe(true)
    expect(grantSchema.safeParse({ ...grant, approvalKind: 'standing', endsWithTask: false }).success).toBe(true)
    // no extra detail rides along with it
    expect(grantSchema.safeParse({ ...grant, fileRoots: [{ path: '/Users/o', mode: 'ro' }] }).success).toBe(false)
  })
})

describe('preview.exec args', () => {
  it('has a typed action for each of the nine tools and status, and no eval', () => {
    expect([...PREVIEW_ACTIONS].sort()).toEqual(['click', 'console', 'highlight', 'open', 'resize', 'screenshot', 'snapshot', 'status', 'type'])
    const valid = [
      { action: 'open', chatId: 'c', url: 'http://localhost:5300/', wait: false },
      { action: 'snapshot', chatId: 'c' }, { action: 'status', chatId: 'c' },
      { action: 'screenshot', chatId: 'c', mode: 'element', ref: 'ref_3' }, { action: 'screenshot', chatId: 'c' },
      { action: 'console', chatId: 'c', kind: 'network', errorsOnly: true, limit: 50 },
      { action: 'click', chatId: 'c', selector: '#go' }, { action: 'type', chatId: 'c', ref: 'ref_1', text: 'hi', submit: true },
      { action: 'resize', chatId: 'c', preset: 'phone' }, { action: 'resize', chatId: 'c', width: 500, height: 700, dpr: 2 }, { action: 'resize', chatId: 'c', scheme: 'dark' },
      { action: 'highlight', chatId: 'c', ref: 'ref_1', label: 'Here', ms: 3000 },
    ]
    for (const args of valid) expect(previewExecArgsSchema.safeParse(args).success, JSON.stringify(args)).toBe(true)
  })

  it('needs a target where an element is acted on and a size where it is resized', () => {
    for (const args of [
      { action: 'click', chatId: 'c' }, { action: 'type', chatId: 'c', text: 'x' }, { action: 'highlight', chatId: 'c' },
      { action: 'screenshot', chatId: 'c', mode: 'element' }, { action: 'resize', chatId: 'c' }, { action: 'resize', chatId: 'c', width: 500 },
      { action: 'resize', chatId: 'c', preset: 'phone-xxl' }, { action: 'resize', chatId: 'c', width: 50, height: 50 }, { action: 'resize', chatId: 'c', width: 400, height: 400, dpr: 4 },
      { action: 'highlight', chatId: 'c', ref: 'ref_1', ms: 60_000 }, { action: 'console', chatId: 'c', limit: 1000 }, { action: 'type', chatId: 'c', ref: 'ref_1', text: 'x'.repeat(4001) },
    ]) expect(previewExecArgsSchema.safeParse(args).success, JSON.stringify(args)).toBe(false)
  })

  it('has an actionable hint for every error code', () => {
    for (const code of PREVIEW_ERROR_CODES) expect(PREVIEW_ERROR_HINTS[code].length, code).toBeGreaterThan(20)
  })
})

describe('executor.mode announces preview support', () => {
  const mode = { kind: 'executor.mode', mode: 'on-request', scopes: [], deadlineAt: null, vaultPaused: false, homeDirectory: '/Users/o' }
  it('a Mac that implements it says so; an older Mac message still parses', () => {
    expect(executorModeSchema.safeParse({ ...mode, previewProtocol: EXECUTOR_PREVIEW_PROTOCOL }).success).toBe(true)
    expect(executorModeSchema.safeParse(mode).success).toBe(true)
    expect(executorModeSchema.safeParse({ ...mode, previewProtocol: 'yes' }).success).toBe(false)
    expect(executorModeSchema.safeParse({ ...mode, mode: 'standing', scopes: ['ui.preview'], deadlineAt: null }).success).toBe(true)
  })
})
