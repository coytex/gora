import { describe, expect, it, vi } from 'vitest'
import { createRuntimeCapabilityService, runtimeCapabilityToolDefinitions } from '../service'
import type { TrustedCapabilityRun } from '../../../../shared/vault-disclosure'

const runA: TrustedCapabilityRun = { serverId: 'server', profileId: 'profile', ownerId: 'profile', taskId: 'rootA', runId: 'runA', chatId: 'chatA', subChatId: 'subA', providerId: 'codex', agentLineage: ['rootA', 'runA'], agentName: 'coder', ownerEpoch: 1 }
const runB: TrustedCapabilityRun = { ...runA, taskId: 'rootB', runId: 'runB', chatId: 'chatB', subChatId: 'subB', providerId: 'claude-code', agentLineage: ['rootB', 'runB'] }
const ctx = (run: TrustedCapabilityRun) => ({ parent: { runId: run.runId, chatId: run.chatId, subChatId: run.subChatId }, provider: run.providerId })
const command = { op: 'terminal.spawn', args: { argv: ['/bin/zsh', '-lc', 'brew upgrade'] } }

function fixture(options: { acpWaitMs?: number } = {}) {
  const live = new Map<string, TrustedCapabilityRun>([[runA.runId, runA], [runB.runId, runB]])
  const grants = new Map<string, any>(), requests = new Map<string, any>()
  let mode: any = { mode: 'standing', scopes: ['terminal', 'files.rw', 'ui.app'], deadlineAt: null, vaultPaused: false, homeDirectory: '/Users/owner', receivedAt: 1 }
  const addGrant = (id: string, run: TrustedCapabilityRun, extra: Record<string, unknown> = {}, state = 'active') => {
    const grant = { grantId: id, requestId: `req-${id}`, serverId: 'srv-executor', profileId: run.profileId, ownerId: run.ownerId, taskId: run.taskId, runId: run.runId, chatId: run.chatId, deviceId: 'mac', lineageRoot: run.agentLineage, scopes: ['terminal'], deadlineAt: Date.now() + 3_600_000, endsWithTask: false, approvalKind: 'standing', ...extra }
    grants.set(id, { grant, state, remainingMs: 3_600_000 })
    requests.set(grant.requestId, { ...grant, agent: { engine: run.providerId } })
    return grant
  }
  const client = {
    connected: true,
    requestAccess: vi.fn(async (request: any) => { const grant = addGrant('grt-new', live.get(request.runId)!, { scopes: request.scopes, ...(request.fileRoots ? { fileRoots: request.fileRoots } : {}) }); return { kind: 'access.decision', requestId: request.requestId, decision: 'approved', grant } }),
    runCommand: vi.fn(async (_input: any, hooks?: any): Promise<any> => { hooks?.onCommandId?.('cmd-1'); return { kind: 'cmd.result', commandId: 'cmd-1', grantId: _input.grantId, outcome: 'success', data: { stdout: 'ok\n', events: [{ big: true }] } } }),
    output: vi.fn(() => ({ stdout: 'partial' })),
    sendDelegation: vi.fn(), taskCompleted: vi.fn(), cancelCommand: vi.fn(() => true),
  }
  let stopPending = false
  const activity = { record: vi.fn() }
  const endpoint = {
    identity: { serverId: 'srv-executor' }, activity, screenFrame: vi.fn(() => Buffer.from('jpeg-bytes')),
    listDevices: () => [{ deviceId: 'mac', apiDeviceId: 'owner', connected: true, mode }],
    clientFor: () => client, stopPending: () => stopPending,
    ledger: { getGrant: (id: string) => grants.get(id), getRequest: (id: string) => requests.get(id), listGrants: () => [...grants.values()], markEnded: vi.fn((id: string) => { const entry = grants.get(id); if (entry) entry.state = 'ended' }) },
  }
  const signer = { signAccessRequest: vi.fn((trusted: any, input: any) => ({ ...trusted, ...input, requestId: `req-${Math.random()}`, serverId: 'srv-executor' })), signDelegation: vi.fn() }
  const service = createRuntimeCapabilityService({ resolveRun: id => live.get(id) ?? null, getExecutorEndpoint: () => endpoint as any, createSigner: () => signer as any, ...options })
  return { service, client, endpoint, signer, addGrant, live, grants, activity, setMode: (value: any) => { mode = value }, setStopPending: (value: boolean) => { stopPending = value } }
}

describe('standing Mac access on the server', () => {
  it('lets any live run of the owner use a standing grant and lists it in mac_status', async () => {
    const f = fixture()
    f.addGrant('grt-standing', runA)
    const status = await f.service.execute('mac_status', {}, ctx(runB)) as any
    expect(status.grants).toEqual([expect.objectContaining({ grantId: 'grt-standing', standing: true })])
    expect(status.devices[0]).toMatchObject({ mode: 'standing', homeDirectory: '/Users/owner' })
    const result = await f.service.execute('mac_command', { grantId: 'grt-standing', command }, ctx(runB)) as any
    expect(result).toMatchObject({ outcome: 'success', data: { stdout: 'ok\n' } })
    expect(result.data.events).toBeUndefined()
    expect(f.client.runCommand.mock.calls[0][0]).toMatchObject({ grantId: 'grt-standing', scope: 'terminal', op: 'terminal.spawn', agentPath: ['rootB', 'runB'] })
    expect(f.activity.record).toHaveBeenCalledWith(expect.objectContaining({ kind: 'command', op: 'terminal.spawn', summary: 'brew upgrade', result: 'success', standing: true, runId: 'runB' }))
    f.service.close()
  })

  it('never lets another owner or profile use a standing grant', async () => {
    const f = fixture()
    f.addGrant('grt-standing', runA)
    const stranger = { ...runB, runId: 'runC', subChatId: 'subC', ownerId: 'someone-else' }
    f.live.set('runC', stranger)
    await expect(f.service.execute('mac_command', { grantId: 'grt-standing', command }, ctx(stranger))).rejects.toThrow('GRANT_CONTEXT_MISMATCH')
    expect(f.client.runCommand).not.toHaveBeenCalled()
    f.service.close()
  })

  it('keeps standing grants when the requesting run ends (sweep) but still ends per-run grants', async () => {
    const f = fixture()
    await f.service.execute('mac_request_access', { scopes: ['terminal'], intent: 'maintenance' }, ctx(runA))
    expect(f.grants.get('grt-new')?.state).toBe('active')
    f.live.delete('runA')
    await f.service.sweep()
    expect(f.endpoint.ledger.markEnded).not.toHaveBeenCalled()
    expect(f.client.taskCompleted).not.toHaveBeenCalled()
    f.service.close()
  })

  it('reuses a covering standing grant instead of asking again, and fills files.rw with the Mac home', async () => {
    const f = fixture()
    f.addGrant('grt-standing', runA, { scopes: ['terminal', 'files.rw'], fileRoots: [{ path: '/Users/owner', mode: 'rw' }] })
    const reused = await f.service.execute('mac_request_access', { scopes: ['files.rw'], intent: 'edit', fileRoots: [{ path: '/Users/owner/project', mode: 'rw' }] }, ctx(runB)) as any
    expect(reused).toMatchObject({ decision: 'approved', reused: true, grantId: 'grt-standing' })
    expect(f.client.requestAccess).not.toHaveBeenCalled()
    f.grants.clear()
    await f.service.execute('mac_request_access', { scopes: ['files.rw'], intent: 'edit' }, ctx(runB))
    expect(f.signer.signAccessRequest.mock.calls[0][1]).toMatchObject({ fileRoots: [{ path: '/Users/owner', mode: 'rw' }] })
    f.service.close()
  })

  it('renews an ended standing grant transparently while the Mac stays in standing mode', async () => {
    const f = fixture()
    f.addGrant('grt-old', runA, {}, 'ended')
    const result = await f.service.execute('mac_command', { grantId: 'grt-old', command }, ctx(runB)) as any
    expect(result).toMatchObject({ outcome: 'success', grantId: 'grt-new' })
    expect(f.client.runCommand.mock.calls[0][0]).toMatchObject({ grantId: 'grt-new' })
    f.setMode({ mode: 'on-request', scopes: [], deadlineAt: null, vaultPaused: false, homeDirectory: '/Users/owner', receivedAt: 2 })
    f.grants.get('grt-new').state = 'ended'
    await expect(f.service.execute('mac_command', { grantId: 'grt-new', command }, ctx(runB))).rejects.toThrow('NO_ACTIVE_GRANT')
    f.service.close()
  })

  it('an unconfirmed Stop blocks renewal and reuse of standing access', async () => {
    const f = fixture()
    f.setStopPending(true)
    f.addGrant('grt-old', runA, {}, 'ended')
    await expect(f.service.execute('mac_command', { grantId: 'grt-old', command }, ctx(runB))).rejects.toThrow('NO_ACTIVE_GRANT')
    expect(f.client.requestAccess).not.toHaveBeenCalled()
    f.addGrant('grt-live', runA)
    // Not reused: a fresh request goes to the Mac (whose dialog decides once standing mode is off).
    await f.service.execute('mac_request_access', { scopes: ['terminal'], intent: 'check' }, ctx(runB))
    expect(f.client.requestAccess).toHaveBeenCalledOnce()
    f.service.close()
  })

  it('cancels a run\'s own standing command when the run ends or its signal aborts, other runs keep theirs', async () => {
    const f = fixture({ acpWaitMs: 5 })
    f.addGrant('grt-standing', runA)
    let n = 0
    f.client.runCommand.mockImplementation((_input: any, hooks?: any) => { hooks?.onCommandId?.(`cmd-${++n}`); return new Promise(() => {}) })
    const runC: TrustedCapabilityRun = { ...runB, taskId: 'rootC', runId: 'runC', chatId: 'chatC', subChatId: 'subC', providerId: 'codex', agentLineage: ['rootC', 'runC'] }
    f.live.set(runC.runId, runC)
    await f.service.execute('mac_command', { grantId: 'grt-standing', command }, ctx(runA))
    const abort = new AbortController()
    await f.service.execute('mac_command', { grantId: 'grt-standing', command }, { ...ctx(runC), signal: abort.signal })
    expect(f.client.cancelCommand).not.toHaveBeenCalled()
    // runA ends: the sweep cancels its command only.
    f.live.delete(runA.runId)
    await f.service.sweep()
    expect(f.client.cancelCommand.mock.calls).toEqual([['cmd-1']])
    // runC's chat is stopped: its turn signal cancels its command at once.
    abort.abort()
    expect(f.client.cancelCommand.mock.calls).toEqual([['cmd-1'], ['cmd-2']])
    // The standing grant itself stays for other runs.
    expect(f.grants.get('grt-standing').state).toBe('active')
    f.service.close()
  })

  it('labels scopes in plain Russian in the activity log', async () => {
    const f = fixture()
    await f.service.execute('mac_request_access', { scopes: ['terminal', 'files.rw'], intent: 'check' }, ctx(runB))
    const summary = f.activity.record.mock.calls.find(call => call[0].kind === 'access')![0].summary
    expect(summary).toBe('Постоянный доступ: Терминал, Файлы в домашней папке')
    f.service.close()
  })

  it('returns {pending,id} to ACP engines before the 30 s proxy limit and keeps the result for mac_result', async () => {
    const f = fixture({ acpWaitMs: 20 })
    f.addGrant('grt-standing', runA)
    let finish!: (value: any) => void
    f.client.runCommand.mockImplementationOnce((_input: any, hooks?: any) => { hooks?.onCommandId?.('cmd-long'); return new Promise(resolve => { finish = resolve }) })
    const pending = await f.service.execute('mac_command', { grantId: 'grt-standing', command }, ctx(runA)) as any
    expect(pending).toMatchObject({ pending: true, stdoutSoFar: 'partial' })
    expect(f.client.output).toHaveBeenCalledWith('cmd-long')
    // Another chat cannot read this result.
    await expect(f.service.execute('mac_result', { id: pending.id }, ctx(runB))).rejects.toThrow('UNKNOWN_RESULT_ID')
    finish({ kind: 'cmd.result', commandId: 'cmd-long', grantId: 'grt-standing', outcome: 'success', data: { stdout: 'done' } })
    expect(await f.service.execute('mac_result', { id: pending.id }, ctx(runA))).toMatchObject({ outcome: 'success', data: { stdout: 'done' } })
    f.service.close()
  })

  it('returns a pending access request to ACP and lets the agent poll the owner decision', async () => {
    const f = fixture({ acpWaitMs: 20 })
    let decide!: () => void
    f.client.requestAccess.mockImplementationOnce((request: any) => new Promise(resolve => { decide = () => resolve({ kind: 'access.decision', requestId: request.requestId, decision: 'approved', grant: f.addGrant('grt-late', runA, { approvalKind: 'in-app+native', endsWithTask: true }) }) }))
    f.setMode({ mode: 'on-request', scopes: [], deadlineAt: null, vaultPaused: false, homeDirectory: '/Users/owner', receivedAt: 2 })
    const pending = await f.service.execute('mac_request_access', { scopes: ['terminal'], intent: 'build' }, ctx(runA)) as any
    expect(pending).toMatchObject({ pending: true })
    decide()
    expect(await f.service.execute('mac_result', { id: pending.id }, ctx(runA))).toMatchObject({ decision: 'approved', grantId: 'grt-late', standing: false })
    f.service.close()
  })

  it('turns ui.screenshot frames into image blocks and infers ui.app scope', async () => {
    const f = fixture()
    f.addGrant('grt-ui', runA, { scopes: ['ui.app'], uiTargets: [{ bundleId: 'com.apple.Terminal' }] })
    f.client.runCommand.mockImplementationOnce(async (input: any, hooks?: any) => { hooks?.onCommandId?.('cmd-shot'); return { kind: 'cmd.result', commandId: 'cmd-shot', grantId: input.grantId, outcome: 'success', data: { width: 1280, height: 800 } } })
    const result = await f.service.execute('mac_command', { grantId: 'grt-ui', command: { op: 'ui.screenshot', args: { bundleId: 'com.apple.Terminal' } } }, ctx(runB)) as any
    expect(f.client.runCommand.mock.calls[0][0]).toMatchObject({ scope: 'ui.app' })
    expect(f.endpoint.screenFrame).toHaveBeenCalledWith('grt-ui', 'cmd-shot')
    expect(result.images).toEqual([{ type: 'image', data: Buffer.from('jpeg-bytes').toString('base64'), mimeType: 'image/jpeg' }])
    await expect(f.service.execute('mac_command', { grantId: 'grt-ui', command }, ctx(runB))).rejects.toThrow('SCOPE_NOT_GRANTED')
    f.service.close()
  })

  it('rejects untyped or mistyped operations before anything reaches the Mac', () => {
    const schema = runtimeCapabilityToolDefinitions.mac_command.schema
    expect(schema.safeParse({ grantId: 'g', command: { op: 'terminal.spawn', args: { argv: ['/bin/ls'] } } }).success).toBe(true)
    expect(schema.safeParse({ grantId: 'g', command: { op: 'terminal.spawn', args: { command: 'ls' } } }).success).toBe(false)
    expect(schema.safeParse({ grantId: 'g', command: { op: 'shell.exec', args: {} } }).success).toBe(false)
    expect(schema.safeParse({ grantId: 'g', scope: 'terminal', op: 'terminal.spawn', args: { argv: ['/bin/ls'] } }).success).toBe(false)
    expect(runtimeCapabilityToolDefinitions.mac_command.description).toContain('/bin/zsh')
    expect(runtimeCapabilityToolDefinitions.mac_command.description).toContain('sudo')
  })
})
