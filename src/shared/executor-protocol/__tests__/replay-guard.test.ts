import { describe, expect, it } from 'vitest'
import { ExecutorReplayGuard } from '../replay-guard'
import { RejectionCode } from '../schemas'
const session = 'A'.repeat(22)
const nextSession = 'B'.repeat(21) + 'A'
const command = { commandId: 'cmd-first', grantId: 'grant', sessionId: session, sequence: 1, issuedAt: 10000, expiresAt: 70000 }

describe('ExecutorReplayGuard', () => {
  it('checks without mutation, records admitted commands and rejects duplicate ids', () => {
    const guard = new ExecutorReplayGuard({ now: () => 10000, currentSessionId: session })
    expect(guard.check(command)).toEqual({ ok: true })
    expect(guard.check(command)).toEqual({ ok: true })
    expect(guard.accept(command)).toEqual({ ok: true })
    expect(guard.accept({ ...command, sequence: 2 })).toEqual({ ok: false, code: RejectionCode.REPLAY_REJECTED })
    expect(guard.getSequenceHigh('grant')).toBe(1)
  })
  it('requires increasing sequences with gaps, independent for each grant', () => {
    const guard = new ExecutorReplayGuard({ now: () => 10000, currentSessionId: session })
    expect(guard.accept({ ...command, sequence: 20 })).toEqual({ ok: true })
    expect(guard.accept({ ...command, commandId: 'cmd-two', sequence: 20 })).toEqual({ ok: false, code: RejectionCode.REPLAY_REJECTED })
    expect(guard.accept({ ...command, commandId: 'cmd-two', sequence: 19 })).toEqual({ ok: false, code: RejectionCode.REPLAY_REJECTED })
    expect(guard.accept({ ...command, grantId: 'other' })).toEqual({ ok: true })
    expect(guard.accept({ ...command, commandId: 'cmd-two', sequence: 100 })).toEqual({ ok: true })
  })
  it('resets sequences but retains grant command ids across fresh sessions', () => {
    const guard = new ExecutorReplayGuard({ now: () => 10000, currentSessionId: session })
    guard.accept({ ...command, sequence: 20 })
    guard.setSession(nextSession)
    expect(guard.accept({ ...command, commandId: 'new', sequence: 21 })).toEqual({ ok: false, code: RejectionCode.STALE_SESSION })
    expect(guard.accept({ ...command, sessionId: nextSession })).toEqual({ ok: false, code: RejectionCode.REPLAY_REJECTED })
    expect(guard.accept({ ...command, commandId: 'new', sessionId: nextSession })).toEqual({ ok: true })
    guard.setSession(nextSession)
    expect(guard.getSequenceHigh('grant')).toBe(1)
  })
  it('checks duplicate id before stale-session and rejects before committing state', () => {
    const guard = new ExecutorReplayGuard({ now: () => 10000, currentSessionId: session })
    guard.accept(command)
    guard.setSession(nextSession)
    expect(guard.accept(command)).toEqual({ ok: false, code: RejectionCode.REPLAY_REJECTED })
    expect(guard.getSequenceHigh('grant')).toBe(0)
  })
  it('enforces five-second issue skew, sixty-second TTL and inclusive wall expiry', () => {
    const guard = new ExecutorReplayGuard({ now: () => 10000, currentSessionId: session })
    expect(guard.check({ ...command, issuedAt: 15000, expiresAt: 75000 })).toEqual({ ok: true })
    expect(guard.check({ ...command, issuedAt: 15001, expiresAt: 75001 })).toEqual({ ok: false, code: RejectionCode.COMMAND_NOT_YET_VALID })
    expect(guard.check({ ...command, expiresAt: 70001 })).toEqual({ ok: false, code: RejectionCode.COMMAND_EXPIRED })
    expect(guard.check({ ...command, issuedAt: 1, expiresAt: 10000 })).toEqual({ ok: true })
    expect(guard.check({ ...command, issuedAt: 1, expiresAt: 9999 })).toEqual({ ok: false, code: RejectionCode.COMMAND_EXPIRED })
    expect(guard.getSequenceHigh('grant')).toBe(0)
  })
  it('fails closed at 4096 grant-lifetime ids without evicting on timestamp expiry', () => {
    let now = 10000
    const guard = new ExecutorReplayGuard({ now: () => now, currentSessionId: session })
    for (let index = 0; index < 4096; index++) {
      expect(guard.accept({ ...command, commandId: `cmd-${index}`, sequence: index + 1 })).toEqual({ ok: true })
    }
    expect(guard.trackedCommandCount('grant')).toBe(4096)
    expect(guard.accept({ ...command, commandId: 'overflow', sequence: 4097 })).toEqual({ ok: false, code: RejectionCode.REPLAY_REJECTED })
    now = 70001
    expect(guard.accept({ ...command, commandId: 'new', sequence: 4097, issuedAt: now, expiresAt: now + 60000 })).toEqual({ ok: false, code: RejectionCode.REPLAY_REJECTED })
    expect(guard.trackedCommandCount('grant')).toBe(4096)
    expect(guard.accept({ ...command, commandId: 'other', sequence: 4096, issuedAt: now, expiresAt: now + 60000 })).toEqual({ ok: false, code: RejectionCode.REPLAY_REJECTED })
  })
  it('rejects reused ids after TTL and fresh session with rewritten timestamps', () => {
    let now = 10000
    const guard = new ExecutorReplayGuard({ now: () => now, currentSessionId: session })
    guard.accept(command)
    now = 70001
    guard.setSession(nextSession)
    expect(guard.accept({ ...command, sessionId: nextSession, issuedAt: now, expiresAt: now + 60000 })).toEqual({ ok: false, code: RejectionCode.REPLAY_REJECTED })
  })
  it('rejects switching back to a retired session rather than resetting its sequence', () => {
    const guard = new ExecutorReplayGuard({ now: () => 10000, currentSessionId: session })
    guard.accept(command)
    guard.setSession(nextSession)
    expect(() => guard.setSession(session)).toThrow('retired')
  })
  it('forgets grants only on explicit cleanup', () => {
    const guard = new ExecutorReplayGuard({ now: () => 10000, currentSessionId: session })
    guard.accept(command)
    guard.forgetGrant('grant')
    expect(guard.trackedCommandCount('grant')).toBe(0)
    expect(guard.getSequenceHigh('grant')).toBe(0)
  })
})
