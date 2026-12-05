import { describe, expect, it, vi } from 'vitest'
import { createRuntimeCapabilityService, macToolError, noActiveGrant } from '../service'
import type { TrustedCapabilityRun } from '../../../../shared/vault-disclosure'

const run: TrustedCapabilityRun = { serverId: 'server', profileId: 'profile', ownerId: 'profile', taskId: 'root', runId: 'run', chatId: 'chat', subChatId: 'sub', providerId: 'codex', agentLineage: ['root', 'run'], agentName: 'coder', ownerEpoch: 1 }
const ctx = { parent: { runId: run.runId, chatId: run.chatId, subChatId: run.subChatId }, provider: run.providerId }
const command = { op: 'terminal.spawn', args: { argv: ['/bin/zsh', '-lc', 'ls'] } }

describe('Mac tool errors the agent can act on', () => {
  it('keep the code first and say what happened and what to do', () => {
    expect(macToolError('MAC_DISCONNECTED').message).toMatch(/^MAC_DISCONNECTED: Mac не на связи/)
    expect(macToolError('DELEGATION_REQUIRED').message).toMatch(/^DELEGATION_REQUIRED: .*mac_delegate/)
    expect(macToolError('GRANT_CONTEXT_CHANGED').message).toMatch(/^GRANT_CONTEXT_CHANGED: .*mac_request_access/)
    // A code without a sentence stays a bare code.
    expect(macToolError('SOMETHING_ELSE').message).toBe('SOMETHING_ELSE')
  })

  it('NO_ACTIVE_GRANT carries the end reason the ledger knows', () => {
    expect(noActiveGrant({ state: 'ended', endReason: 'REVOKED' }).message).toBe('NO_ACTIVE_GRANT/REVOKED: Доступ к Mac остановлен владельцем (Стоп). Не повторяй действие без нового разрешения; спроси владельца, если доступ нужен.')
    expect(noActiveGrant({ state: 'ended', endReason: 'EXPIRED' }).message).toMatch(/^NO_ACTIVE_GRANT\/EXPIRED: Срок доступа к Mac истёк/)
    expect(noActiveGrant({ state: 'ended', endReason: 'COMPLETED' }).message).toMatch(/^NO_ACTIVE_GRANT\/COMPLETED: /)
    expect(noActiveGrant({ state: 'ended', endReason: 'DISCONNECTED' }).message).toMatch(/^NO_ACTIVE_GRANT\/DISCONNECTED: .*mac_status/)
    expect(noActiveGrant({ state: 'suspended' }).message).toMatch(/^NO_ACTIVE_GRANT\/SUSPENDED: /)
    expect(noActiveGrant().message).toMatch(/^NO_ACTIVE_GRANT: Действующего доступа к Mac/)
  })

  function fixture(state: string, endReason?: string) {
    const grant = { grantId: 'grt-1', requestId: 'req-1', serverId: 'srv-executor', profileId: run.profileId, ownerId: run.ownerId, taskId: run.taskId, runId: run.runId, chatId: run.chatId, deviceId: 'mac', lineageRoot: run.agentLineage, scopes: ['terminal'], deadlineAt: Date.now() + 3_600_000, endsWithTask: true, approvalKind: 'in-app+native' }
    const entry = { grant, state, ...(endReason ? { endReason } : {}) }
    let connected = true
    const client = { runCommand: vi.fn(async (input: any, hooks?: any): Promise<any> => { hooks?.onCommandId?.('cmd-1'); return { kind: 'cmd.result', commandId: 'cmd-1', grantId: input.grantId, outcome: 'rejected', code: 'GRANT_REVOKED' } }), output: vi.fn(), cancelCommand: vi.fn() }
    const endpoint = {
      identity: { serverId: 'srv-executor' }, activity: { record: vi.fn() },
      listDevices: () => [{ deviceId: 'mac', apiDeviceId: 'owner', connected, mode: { mode: 'on-request', scopes: [] } }],
      clientFor: () => client, stopPending: () => false,
      ledger: { getGrant: (id: string) => id === 'grt-1' ? entry : undefined, getRequest: () => ({ ...grant, agent: { engine: run.providerId } }), listGrants: () => [entry], markEnded: vi.fn() },
    }
    const service = createRuntimeCapabilityService({ resolveRun: id => id === run.runId ? run : null, getExecutorEndpoint: () => endpoint as any, createSigner: () => ({ signAccessRequest: vi.fn(), signDelegation: vi.fn() }) as any })
    return { service, client, disconnect: () => { connected = false } }
  }

  it('after the owner pressed «Стоп» the next command says so, not a bare code', async () => {
    const f = fixture('ended', 'REVOKED')
    await expect(f.service.execute('mac_command', { grantId: 'grt-1', command }, ctx)).rejects.toThrow('NO_ACTIVE_GRANT/REVOKED: Доступ к Mac остановлен владельцем (Стоп)')
    f.service.close()
  })

  it('an expired grant, an unknown grant and an offline Mac each get their own sentence', async () => {
    const expired = fixture('ended', 'EXPIRED')
    await expect(expired.service.execute('mac_command', { grantId: 'grt-1', command }, ctx)).rejects.toThrow(/NO_ACTIVE_GRANT\/EXPIRED: Срок доступа/)
    await expect(expired.service.execute('mac_command', { grantId: 'grt-unknown', command }, ctx)).rejects.toThrow(/^NO_ACTIVE_GRANT: Действующего доступа/)
    expired.service.close()
    const offline = fixture('active')
    offline.disconnect()
    await expect(offline.service.execute('mac_command', { grantId: 'grt-1', command }, ctx)).rejects.toThrow(/^MAC_DISCONNECTED: Mac не на связи/)
    await expect(offline.service.execute('mac_request_access', { scopes: ['terminal'], intent: 'run the tests' }, ctx)).rejects.toThrow(/^MAC_DISCONNECTED: /)
    offline.service.close()
  })

  it('a command the Mac itself refuses for a stopped grant carries the same sentence', async () => {
    const f = fixture('active')
    const result = await f.service.execute('mac_command', { grantId: 'grt-1', command }, ctx) as any
    expect(result).toMatchObject({ outcome: 'rejected', code: 'GRANT_REVOKED' })
    expect(result.message).toContain('остановлен владельцем (Стоп)')
    f.service.close()
  })

  it('a persistence refusal tells the agent what was refused and why, in plain Russian, never a bare code', async () => {
    const f = fixture('active')
    f.client.runCommand.mockImplementationOnce(async (input: any, hooks?: any) => { hooks?.onCommandId?.('cmd-2'); return { kind: 'cmd.result', commandId: 'cmd-2', grantId: input.grantId, outcome: 'error', code: 'PERSISTENCE_REJECTED', data: { ok: false, code: 'PERSISTENCE_REJECTED', rule: 'detached-job' } } })
    const result = await f.service.execute('mac_command', { grantId: 'grt-1', command }, ctx) as any
    expect(result).toMatchObject({ outcome: 'error', code: 'PERSISTENCE_REJECTED' })
    expect(result.message).toMatch(/^Команда отклонена: она отрывает процесс от задачи \(nohup, setsid или disown\)/)
    expect(result.message).toContain('mac_result')
    // An unknown or missing rule still gets a sentence, and it says that plain environment variables are not the reason.
    f.client.runCommand.mockImplementationOnce(async (input: any, hooks?: any) => { hooks?.onCommandId?.('cmd-3'); return { kind: 'cmd.result', commandId: 'cmd-3', grantId: input.grantId, outcome: 'error', code: 'PERSISTENCE_REJECTED', data: { ok: false, code: 'PERSISTENCE_REJECTED' } } })
    const generic = await f.service.execute('mac_command', { grantId: 'grt-1', command }, ctx) as any
    expect(generic.message).toMatch(/^Команда отклонена политикой Gora/)
    expect(generic.message).toContain('PIP_INDEX_URL')
    f.service.close()
  })

  it('a command Gora stopped says why: the limit, a cancelled run or ended access, instead of a bare SIGTERM', async () => {
    const f = fixture('active')
    const stopped = (stopReason: string, extra: object = {}) => f.client.runCommand.mockImplementationOnce(async (input: any, hooks?: any) => { hooks?.onCommandId?.('cmd-4'); return { kind: 'cmd.result', commandId: 'cmd-4', grantId: input.grantId, outcome: 'error', data: { outcome: 'error', exitCode: 143, signal: null, stopReason, ...extra } } })
    stopped('time-limit', { limitMs: 3_600_000 })
    expect((await f.service.execute('mac_command', { grantId: 'grt-1', command }, ctx) as any).message).toMatch(/^Команда остановлена по лимиту 60 мин, а не сама\..*timeoutMs.*mac_result/)
    stopped('run-cancelled')
    expect((await f.service.execute('mac_command', { grantId: 'grt-1', command }, ctx) as any).message).toMatch(/^Команда остановлена, потому что вызов агента или запуск отменили/)
    stopped('access-ended')
    expect((await f.service.execute('mac_command', { grantId: 'grt-1', command }, ctx) as any).message).toMatch(/^Команда остановлена, потому что доступ к Mac закрылся/)
    // A command that simply failed has no message of ours.
    f.client.runCommand.mockImplementationOnce(async (input: any, hooks?: any) => { hooks?.onCommandId?.('cmd-5'); return { kind: 'cmd.result', commandId: 'cmd-5', grantId: input.grantId, outcome: 'error', data: { outcome: 'error', exitCode: 1, signal: null } } })
    expect((await f.service.execute('mac_command', { grantId: 'grt-1', command }, ctx) as any).message).toBeUndefined()
    f.service.close()
  })

  it('the nohup refusal points to service.start (ru and en), and the operations guide explains services', async () => {
    const f = fixture('active')
    f.client.runCommand.mockImplementationOnce(async (input: any, hooks?: any) => { hooks?.onCommandId?.('cmd-6'); return { kind: 'cmd.result', commandId: 'cmd-6', grantId: input.grantId, outcome: 'error', code: 'PERSISTENCE_REJECTED', data: { ok: false, code: 'PERSISTENCE_REJECTED', rule: 'detached-job' } } })
    const result = await f.service.execute('mac_command', { grantId: 'grt-1', command }, ctx) as any
    expect(result.message).toContain('service.start')
    expect(result.message).not.toContain('Запусти команду обычным способом')
    const { srvMisc: ru } = await import('../../../../shared/i18n/locales/ru/srvMisc')
    const { srvMisc: en } = await import('../../../../shared/i18n/locales/en/srvMisc')
    expect((en as any).capabilityTools.errors.persistence.detachedJob).toContain('service.start')
    expect((ru as any).capabilityTools.errors.serviceDesktopOld).toMatch(/обновить Gora на Mac/)
    expect((ru as any).capabilityTools.errors.serviceDesktopOld).toMatch(/^Mac отклонил операцию службы.*Сначала проверь аргументы.*Только если всё верно/)
    expect((en as any).capabilityTools.errors.serviceDesktopOld).toMatch(/First check the arguments.*Only if all of that is right/)
    expect((en as any).capabilityTools.errors.serviceDesktopOld).toMatch(/update Gora on the Mac/)
    const { MAC_OPERATIONS_GUIDE } = await import('../mac-guide')
    for (const word of ['service.start', 'service.list', 'service.logs', 'service.stop', 'terminal.spawn is for commands that finish', 'nohup, setsid, disown, tmux, screen and launchctl stay refused'])
      expect(MAC_OPERATIONS_GUIDE).toContain(word)
    f.service.close()
  })

  it('an older Gora on the Mac refuses service.* (SCOPE_DENIED): the agent is told to update Gora on the Mac, not left with a bare code', async () => {
    const f = fixture('active')
    f.client.runCommand.mockImplementationOnce(async (input: any, hooks?: any) => { hooks?.onCommandId?.('cmd-7'); return { kind: 'cmd.result', commandId: 'cmd-7', grantId: input.grantId, outcome: 'rejected', code: 'SCOPE_DENIED' } })
    const result = await f.service.execute('mac_command', { grantId: 'grt-1', command: { op: 'service.start', args: { name: 'dev', argv: ['/bin/zsh', '-lc', 'npm run dev'], port: 5173 } } }, ctx) as any
    expect(result).toMatchObject({ outcome: 'rejected', code: 'SCOPE_DENIED' })
    expect(result.message).toMatch(/обновить Gora на Mac/)
    expect(result.message).toContain('terminal.spawn')
    // The same code for an ordinary operation keeps its own wording.
    f.client.runCommand.mockImplementationOnce(async (input: any, hooks?: any) => { hooks?.onCommandId?.('cmd-8'); return { kind: 'cmd.result', commandId: 'cmd-8', grantId: input.grantId, outcome: 'rejected', code: 'SCOPE_DENIED' } })
    expect(((await f.service.execute('mac_command', { grantId: 'grt-1', command }, ctx)) as any).message ?? '').not.toMatch(/обновить Gora/)
    f.service.close()
  })

  it('service answers reach the agent: a started service, a SERVICE_LIMIT refusal with its sentence, and the logs tail', async () => {
    const f = fixture('active')
    f.client.runCommand.mockImplementationOnce(async (input: any, hooks?: any) => { hooks?.onCommandId?.('cmd-9'); return { kind: 'cmd.result', commandId: 'cmd-9', grantId: input.grantId, outcome: 'success', data: { serviceId: 'svc-abcdefghijkl', name: 'dev', port: 5173, pid: 4242, startedAt: 1, note: 'Running.' } } })
    expect(await f.service.execute('mac_command', { grantId: 'grt-1', command: { op: 'service.start', args: { name: 'dev', argv: ['/bin/zsh', '-lc', 'npm run dev'] } } }, ctx)).toMatchObject({ outcome: 'success', data: { serviceId: 'svc-abcdefghijkl', port: 5173 } })
    f.client.runCommand.mockImplementationOnce(async (input: any, hooks?: any) => { hooks?.onCommandId?.('cmd-10'); return { kind: 'cmd.result', commandId: 'cmd-10', grantId: input.grantId, outcome: 'error', code: 'SERVICE_LIMIT', data: { ok: false, code: 'SERVICE_LIMIT', details: { message: 'At most 8 services can run at once' } } } })
    expect(await f.service.execute('mac_command', { grantId: 'grt-1', command: { op: 'service.start', args: { name: 'dev', argv: ['/bin/zsh', '-lc', 'x'] } } }, ctx)).toMatchObject({ outcome: 'error', code: 'SERVICE_LIMIT', data: { details: { message: expect.stringContaining('8 services') } } })
    f.client.runCommand.mockImplementationOnce(async (input: any, hooks?: any) => { hooks?.onCommandId?.('cmd-11'); return { kind: 'cmd.result', commandId: 'cmd-11', grantId: input.grantId, outcome: 'success', data: { serviceId: 'svc-abcdefghijkl', output: 'x'.repeat(200_000) } } })
    const logs = await f.service.execute('mac_command', { grantId: 'grt-1', command: { op: 'service.logs', args: { serviceId: 'svc-abcdefghijkl' } } }, ctx) as any
    expect(logs.data.output.length).toBeLessThan(101_000)
    f.service.close()
  })
})
