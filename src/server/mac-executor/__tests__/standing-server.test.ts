import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Grant } from '../../../shared/executor-protocol'
import { MacActivityLog, summarizeMacOperation } from '../activity-log'
import { ExecutorClient } from '../client'
import type { ExecutorLedger, ExecutorLedgerState } from '../ledger'
import { createMacExecutorRouter } from '../../../main/lib/trpc/routers/mac-executor'

const bytes = (n: number) => Buffer.alloc(16, n).toString('base64url')
const grantId = `grt-${bytes(1)}`
const roots: string[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))) })

function client() {
  const grant = { grantId, deviceId: 'mac', taskId: 'task', runId: 'run', lineageRoot: ['run'], endsWithTask: false, approvalKind: 'standing' } as Grant
  let state: ExecutorLedgerState = 'active', endReason: string | undefined
  const ledger = {
    getGrant: (id: string) => id === grantId ? { grant, state, remainingMs: 60_000, ...(endReason ? { endReason } : {}) } : undefined,
    suspendDevice: () => {}, setGrantState: (_id: string, next: ExecutorLedgerState) => { state = next },
    markEnded: (_id: string, reason: string) => { state = 'ended'; endReason = reason },
  } as unknown as ExecutorLedger
  const sent: any[] = []
  const value = new ExecutorClient('mac', { ledger, now: () => 1_000 })
  value.attach({ sessionId: bytes(2), macPublicKey: 'unused', send: message => sent.push(message) })
  return { client: value, sent, state: () => state, endReason: () => endReason }
}

describe('server half of standing access', () => {
  it('greets the Mac, records its mode and forgets it on disconnect', () => {
    const f = client()
    f.client.hello()
    // The hello keeps its old shape (an older Mac refuses unknown features); iOS mode support comes as a separate kind an older Mac ignores.
    expect(f.sent.at(-2)).toEqual({ kind: 'executor.hello', features: ['standing', 'mode', 'owner-stop'] })
    expect(f.sent.at(-1)).toEqual({ kind: 'executor.capabilities', capabilities: ['ios-mode'] })
    f.client.receive({ kind: 'executor.mode', mode: 'standing', scopes: ['terminal', 'files.rw'], deadlineAt: null, vaultPaused: false, homeDirectory: '/Users/owner' })
    expect(f.client.mode).toMatchObject({ mode: 'standing', homeDirectory: '/Users/owner', receivedAt: 1_000 })
    expect(() => f.client.receive({ kind: 'executor.mode', mode: 'standing', scopes: ['computer.full'], deadlineAt: null, vaultPaused: false, homeDirectory: '/Users/owner' })).toThrow()
    f.client.detach()
    expect(f.client.mode).toBeUndefined()
  })

  it('Stop closes server admission at once and sends owner.stop; pending commands resolve', async () => {
    const f = client()
    const pending = f.client.runCommand({ grantId, scope: 'terminal', op: 'terminal.spawn', args: { argv: ['/bin/sleep', '100'] } })
    const commandId = f.sent.at(-1).commandId
    expect(f.client.output(commandId)).toEqual({})
    // Standing grant: the envelope names the calling run, for the Mac audit.
    void f.client.runCommand({ grantId, scope: 'terminal', op: 'terminal.spawn', args: { argv: ['/bin/ls'] }, taskId: 'other-task', runId: 'other-run' })
    expect(f.sent.at(-1)).toMatchObject({ taskId: 'other-task', runId: 'other-run' })
    f.client.receive({ kind: 'cmd.event', grantId, commandId, data: { type: 'output', stream: 'stdout', encoding: 'base64url', data: Buffer.from('half').toString('base64url') } })
    expect(f.client.output(commandId)).toEqual({ stdout: 'half' })
    expect(f.client.revokeLocally(grantId)).toBe(true)
    expect(f.state()).toBe('ended'); expect(f.endReason()).toBe('REVOKED')
    expect(await pending).toMatchObject({ outcome: 'UNKNOWN_OUTCOME' })
    expect(f.client.ownerStop('phone')).toBe(true)
    expect(f.sent.at(-1)).toEqual({ kind: 'owner.stop', source: 'phone' })
    f.client.detach()
    expect(f.client.ownerStop('phone')).toBe(false)
  })

  it('activity summaries never contain typed text or file bytes, and hide obvious secrets', () => {
    expect(summarizeMacOperation('ui.type', { text: 'my password 123', bundleId: 'com.apple.Notes' })).toBe('15 символов · com.apple.Notes')
    expect(summarizeMacOperation('files.write', { path: '/Users/owner/a.txt', content: Buffer.from('secret').toString('base64url'), atomic: true })).toBe('/Users/owner/a.txt · 6 байт')
    expect(summarizeMacOperation('terminal.spawn', { argv: ['/bin/zsh', '-lc', 'curl -H token=abc https://x'] })).toBe('curl -H token=*** https://x')
    expect(summarizeMacOperation('terminal.spawn', { argv: ['/usr/bin/git', 'commit', '-m', 'fix bug'], cwd: '/Users/owner/p' })).toBe('/usr/bin/git commit -m "fix bug" (в /Users/owner/p)')
    expect(summarizeMacOperation('browser.navigate', { url: 'https://example.com/path?session=abc' })).toBe('https://example.com/path')
  })

  it('activity redacts bearer headers, URL credentials and well-known token shapes', () => {
    const spawn = (command: string) => summarizeMacOperation('terminal.spawn', { argv: ['zsh', '-lc', command] })
    const cases: [string, string][] = [
      ["curl -H 'Authorization: Bearer ghp_abcdefgh1234' https://api.github.com", 'ghp_abcdefgh1234'],
      ['git clone https://user:TOKEN123@github.com/a/b', 'TOKEN123'],
      ['curl -H "X-Key: x" -u admin:hunter2 https://x', 'hunter2'],
      ['OPENAI_API_KEY=sk-proj-abcdefghijkl python run.py', 'sk-proj-abcdefghijkl'],
      ['echo xoxb-1234567890-abcdef | pbcopy', 'xoxb-1234567890-abcdef'],
      ['aws configure set aws_access_key_id AKIAABCDEFGHIJKLMNOP', 'AKIAABCDEFGHIJKLMNOP'],
      ['gh auth login --with-token github_pat_11ABCDEFG_abcdefghijk', 'github_pat_11ABCDEFG_abcdefghijk'],
      ['mysql --password=hunter2 -u root db', 'hunter2'],
    ]
    for (const [command, secret] of cases) expect(spawn(command), command).not.toContain(secret)
    expect(spawn('git clone https://user:TOKEN123@github.com/a/b')).toBe('git clone https://***@github.com/a/b')
    expect(spawn('ls -la ~/Documents && npm test')).toBe('ls -la ~/Documents && npm test')
  })

  it('activity log persists newest-first history and skips damaged lines', async () => {
    const root = await mkdtemp(join(tmpdir(), 'gora-activity-')); roots.push(root)
    let now = 10
    const log = new MacActivityLog({ dataDir: root, now: () => now++ })
    log.record({ kind: 'command', deviceId: 'mac', op: 'terminal.spawn', scope: 'terminal', summary: 'ls', result: 'success' })
    log.record({ kind: 'stop', deviceId: 'mac', summary: 'Стоп с телефона', result: 'stopped' })
    expect(log.record({ kind: 'command', deviceId: 'mac', op: 'nope' as any, summary: 'x', result: 'success' })).toBeUndefined()
    const path = join(root, 'mac-executor', 'activity.jsonl')
    await import('node:fs/promises').then(fs => fs.appendFile(path, '{broken\n'))
    const again = new MacActivityLog({ dataDir: root })
    expect(again.list().map(entry => entry.summary)).toEqual(['Стоп с телефона', 'ls'])
    expect(again.list({ before: 11 }).map(entry => entry.summary)).toEqual(['ls'])
    expect((await readFile(path, 'utf8')).includes('password')).toBe(false)
  })

  it('tRPC: devices see status, history and Stop; agents are refused; nothing turns access on', async () => {
    const stops: any[] = []
    const endpoint = {
      listDevices: () => [{ deviceId: 'mac', apiDeviceId: 'desk', connected: true, mode: { mode: 'standing', scopes: ['terminal'], deadlineAt: null, vaultPaused: false, homeDirectory: '/Users/owner', receivedAt: 1 } }],
      ledger: { listGrants: () => [{ grant: { grantId, deviceId: 'mac', scopes: ['terminal'], deadlineAt: Date.now() + 60_000, runId: 'run', chatId: 'chat', approvalKind: 'standing', endsWithTask: false }, state: 'active' }] },
      activity: { list: () => [{ id: 'act-1', at: 1, kind: 'command', deviceId: 'mac', summary: 'ls', result: 'success' }] },
      stopAll: (source: string, deviceId?: string) => { stops.push({ source, deviceId }); return { devices: 1, revoked: 1, delivered: stops.length > 1 ? 0 : 1 } },
      deviceStatus: () => ({ paired: true, connected: true }),
    }
    const router = createMacExecutorRouter(() => endpoint as any)
    const phone = router.createCaller({ identity: { kind: 'device', deviceId: 'phone' } } as any)
    expect(await phone.status()).toMatchObject({ available: true, devices: [{ deviceId: 'mac', mode: 'standing', activeGrants: 1, grants: [{ standing: true }] }] })
    expect(await phone.activity({ limit: 5 })).toMatchObject({ entries: [{ summary: 'ls' }] })
    expect(await phone.stopAll()).toMatchObject({ revoked: 1, pending: 0, message: 'Доступ остановлен.' })
    expect(stops).toEqual([{ source: 'phone', deviceId: undefined }])
    // An offline Mac: the phone is told the Stop will arrive when it connects.
    expect(await phone.stopAll()).toMatchObject({ delivered: 0, pending: 1, message: expect.stringContaining('при подключении') })
    stops.splice(1)
    const agent = router.createCaller({ identity: { kind: 'agent', tokenId: 't', scopes: ['runs:start'] } } as any)
    await expect(agent.status()).rejects.toThrow()
    await expect(agent.stopAll()).rejects.toThrow()
    expect(Object.keys((router as any)._def.procedures).sort()).toEqual(['activity', 'status', 'stopAll'])
  })
})
