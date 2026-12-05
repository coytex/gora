import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CommandEnvelope, Grant } from '../../../shared/executor-protocol'
import type { ExecutorCommandEvent, ExecutorScreenFrame } from '../../../shared/executor-protocol/wire'
import { ExecutorClient } from '../client'
import type { ExecutorLedger, ExecutorLedgerState } from '../ledger'

const bytes = (n: number) => Buffer.alloc(16, n).toString('base64url')
const grantId = `grt-${bytes(1)}`
function fixture(options: {
  onEvent?(event: ExecutorCommandEvent): void
  onScreenFrame?(event: ExecutorScreenFrame): void
  onGrantEnded?(id: string): void
  onTaskCompleted?(id: string): void
  remainingMs?: number
} = {}) {
  const grant = { grantId, deviceId: 'mac', taskId: 'task', runId: 'run', lineageRoot: ['run', 'agent'], endsWithTask: true } as Grant
  let state: ExecutorLedgerState = 'active'
  let suspensionFails = false
  const ledger = {
    getGrant: (id: string) => id === grantId ? { grant, state, remainingMs: options.remainingMs ?? 60_000 } : undefined,
    suspendDevice: () => { if (suspensionFails) throw new Error('Ledger unavailable') },
    setGrantState: (_id: string, next: ExecutorLedgerState) => { state = next },
    markEnded: () => { state = 'ended' },
  } as unknown as ExecutorLedger
  const sent: CommandEnvelope[] = []
  const client = new ExecutorClient('mac', { ledger, now: () => 1_000_000, ...options })
  client.attach({ sessionId: bytes(2), macPublicKey: 'not-used', send: value => sent.push(value as CommandEnvelope) })
  const run = () => client.runCommand({ grantId, scope: 'files.rw', op: 'files.read', args: { path: '/workspace/a', offset: 0, length: 10 } })
  const runScreen = () => client.runCommand({ grantId, scope: 'computer.full', op: 'ui.screenshot', args: {} })
  const runStream = () => client.runCommand({ grantId, scope: 'computer.full', op: 'ui.stream.start', args: {} })
  const stopStream = (streamId: string) => client.runCommand({ grantId, scope: 'computer.full', op: 'ui.stream.stop', args: { streamId } })
  return { client, grant, run, runScreen, runStream, stopStream, sent, setState: (next: ExecutorLedgerState) => { state = next }, failSuspension: () => { suspensionFails = true } }
}

describe('executor client authenticated streaming', () => {
  afterEach(() => vi.useRealTimers())
  it('retains execution output and final outcome past admission TTL until the grant deadline', async () => {
    vi.useFakeTimers(); const events: ExecutorCommandEvent[] = [], f = fixture({ remainingMs: 900000, onEvent: e => events.push(e) })
    const pending = f.client.runCommand({ grantId, scope: 'terminal', op: 'terminal.spawn', args: { argv: ['/bin/sleep', '90'] } }), commandId = f.sent[0].commandId
    let settled = false; void pending.then(() => { settled = true })
    await vi.advanceTimersByTimeAsync(90000); expect(settled).toBe(false)
    f.client.receive({ kind: 'cmd.event', grantId, commandId, data: { type: 'output', stream: 'stdout', encoding: 'base64url', data: Buffer.from('after sixty seconds').toString('base64url') } })
    f.client.receive({ kind: 'cmd.result', grantId, commandId, outcome: 'success', data: { exitCode: 0 } })
    expect(events).toHaveLength(1)
    expect(await pending).toMatchObject({ outcome: 'success', data: { exitCode: 0, stdout: 'after sixty seconds', events: [{ type: 'output', stream: 'stdout' }] } })
    f.client.detach()
  })
  it('cancels explicitly without observing a late result or replaying after reconnect', async () => {
    const f = fixture({ remainingMs: 900000 }), pending = f.run(), id = f.sent[0].commandId
    expect(f.client.cancelCommand(id)).toBe(true)
    expect(await pending).toMatchObject({ outcome: 'UNKNOWN_OUTCOME', code: 'CANCEL_REQUESTED' })
    expect(f.sent.at(-1)).toMatchObject({ kind: 'cmd.cancel', commandId: id })
    f.client.receive({ kind: 'cmd.result', grantId, commandId: id, outcome: 'success' })
    f.client.detach(); expect(f.client.cancelCommand(id)).toBe(false)
  })
  it('delivers matched command events and screen frames without settling the command', async () => {
    const events: ExecutorCommandEvent[] = [], frames: ExecutorScreenFrame[] = []
    const f = fixture({ onEvent: event => events.push(event), onScreenFrame: frame => frames.push(frame) })
    const pending = f.runScreen(), commandId = f.sent[0].commandId
    const event: ExecutorCommandEvent = { kind: 'cmd.event', grantId, commandId, data: { progress: 5 } }
    const frame: ExecutorScreenFrame = { kind: 'screen.frame', grantId, commandId, seq: 1, ts: 1_000_000, bytes: 'eA' }
    expect(() => f.client.receive(event)).not.toThrow()
    expect(() => f.client.receive(frame)).not.toThrow()
    expect(events).toEqual([event]); expect(frames).toEqual([frame])
    f.client.receive({ kind: 'cmd.result', grantId, commandId, outcome: 'success' })
    expect((await pending).outcome).toBe('success')
    f.client.receive(event); f.client.receive({ ...frame, seq: 2 })
    expect(events).toHaveLength(1); expect(frames).toHaveLength(1)
    f.client.detach()
  })

  it('drops unmatched or inactive output and rejects malformed screen frames', async () => {
    let observed = 0
    const f = fixture({ onEvent: () => { observed++ }, onScreenFrame: () => { observed++ } })
    const pending = f.runScreen(), commandId = f.sent[0].commandId
    const event = { kind: 'cmd.event', grantId, commandId, data: 'text' }
    const frame = { kind: 'screen.frame', grantId, commandId, seq: 1, ts: 1_000_000, bytes: 'eA' }
    f.client.receive({ ...event, commandId: `cmd-${bytes(8)}` })
    f.client.receive({ ...frame, grantId: `grt-${bytes(9)}` })
    f.setState('suspended'); f.client.receive(event); f.client.receive(frame)
    expect(observed).toBe(0)
    expect(() => f.client.receive({ ...frame, bytes: 'not+base64' })).toThrow()
    expect(() => f.client.receive({ ...frame, bytes: Buffer.alloc(1.5 * 1024 * 1024 + 1).toString('base64url') })).toThrow()
    f.client.detach(); expect((await pending).outcome).toBe('UNKNOWN_OUTCOME')
  })

  it('isolates observers and announces ended grants and task completion', async () => {
    const ended: string[] = []
    const f = fixture({ onEvent: () => { throw new Error('observer') }, onScreenFrame: () => { throw new Error('observer') }, onGrantEnded: id => { ended.push(id); throw new Error('observer') } })
    const pending = f.runScreen(), commandId = f.sent[0].commandId
    expect(() => f.client.receive({ kind: 'cmd.event', grantId, commandId, data: null })).not.toThrow()
    expect(() => f.client.receive({ kind: 'screen.frame', grantId, commandId, seq: 1, ts: 1_000_000, bytes: 'eA' })).not.toThrow()
    expect(() => f.client.taskCompleted(grantId)).not.toThrow()
    expect(ended).toEqual([grantId])
    expect(() => f.client.receive({ kind: 'grant.ended', grantId, endReason: 'COMPLETED' })).not.toThrow()
    expect(ended).toEqual([grantId, grantId])
    f.client.detach(); expect((await pending).outcome).toBe('UNKNOWN_OUTCOME')
  })

  it('retains successful screen streams only until stop, grant end or session detach', async () => {
    const frames: ExecutorScreenFrame[] = []
    const f = fixture({ onScreenFrame: frame => frames.push(frame) })
    const pending = f.runStream(), commandId = f.sent[0].commandId
    f.client.receive({ kind: 'cmd.result', grantId, commandId, outcome: 'success', data: { streamId: 'stream-1' } })
    await pending
    const frame = { kind: 'screen.frame', grantId, commandId, seq: 1, ts: 1_000_000, bytes: 'eA' }
    f.client.receive(frame); expect(frames).toHaveLength(1)
    const file = f.run(), fileId = f.sent[1].commandId
    f.client.receive({ ...frame, commandId: fileId }); expect(frames).toHaveLength(1)
    const stop = f.stopStream('stream-1'), stopId = f.sent[2].commandId
    f.client.receive({ ...frame, seq: 2 }); expect(frames).toHaveLength(1)
    f.client.receive({ kind: 'cmd.result', grantId, commandId: stopId, outcome: 'success' }); await stop
    const second = f.runStream(), secondId = f.sent[3].commandId
    f.client.receive({ kind: 'cmd.result', grantId, commandId: secondId, outcome: 'success', data: { streamId: 'stream-2' } }); await second
    f.client.receive({ ...frame, commandId: secondId }); expect(frames).toHaveLength(2)
    f.client.receive({ kind: 'grant.ended', grantId, endReason: 'REVOKED' })
    f.client.receive({ ...frame, commandId: secondId, seq: 2 }); expect(frames).toHaveLength(2)
    f.client.detach(); await file
    f.setState('active')
    f.client.attach({ sessionId: bytes(4), macPublicKey: 'unused', send: () => {} })
    f.client.receive({ ...frame, commandId: secondId, seq: 3 }); expect(frames).toHaveLength(2)
    f.client.detach()
  })

  it('bounds retained screen commands per grant and clears the bound on detach', async () => {
    const f = fixture(), pending = []
    for (let index = 0; index < 32; index++) pending.push(f.runStream())
    expect(await f.runStream()).toMatchObject({ outcome: 'rejected', code: 'SCREEN_STREAM_LIMIT' })
    f.client.detach()
    expect((await Promise.all(pending)).every(result => result.outcome === 'UNKNOWN_OUTCOME')).toBe(true)
  })

  it('announces task completion even when its grant remains active', async () => {
    const completed: string[] = [], ended: string[] = [], frames: ExecutorScreenFrame[] = []
    const f = fixture({ onTaskCompleted: id => completed.push(id), onGrantEnded: id => ended.push(id), onScreenFrame: frame => frames.push(frame) })
    f.grant.endsWithTask = false
    const started = f.runStream(), streamCommandId = f.sent[0].commandId
    f.client.receive({ kind: 'cmd.result', grantId, commandId: streamCommandId, outcome: 'success', data: { streamId: 'task-stream' } })
    await started
    f.client.taskCompleted(grantId)
    expect(completed).toEqual([grantId]); expect(ended).toEqual([])
    f.client.receive({ kind: 'screen.frame', grantId, commandId: streamCommandId, seq: 1, ts: 1_000_000, bytes: 'eA' })
    expect(frames).toEqual([])
    const pending = f.run(), commandId = f.sent[2].commandId
    f.client.receive({ kind: 'cmd.result', grantId, commandId, outcome: 'success' })
    expect((await pending).outcome).toBe('success')
    f.client.detach()
  })

  it('settles all in-flight calls even when ledger suspension cannot persist', async () => {
    const f = fixture(), pending = f.run()
    f.failSuspension()
    expect(() => f.client.detach()).toThrow('Ledger unavailable')
    expect(f.client.connected).toBe(false)
    expect((await pending).outcome).toBe('UNKNOWN_OUTCOME')
  })
})
