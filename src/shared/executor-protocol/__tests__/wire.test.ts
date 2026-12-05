import { randomBytes } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { MAX_EXECUTOR_FRAME_BYTES } from '../schemas'
import { encodeExecutorMessage, ExecutorMessageReader, sessionReadySchema } from '../wire'

describe('executor framing', () => {
  it('sends a small message as itself and round trips a large file result in frames below 256 KiB', () => {
    const reader = new ExecutorMessageReader()
    const small = { kind: 'hb', sentAt: 1 }
    expect(encodeExecutorMessage(small)).toEqual([small])
    expect(reader.open(small)).toEqual(small)
    const message = { kind: 'cmd.result', data: { content: randomBytes(700_000).toString('base64url') } }
    const frames = encodeExecutorMessage(message)
    expect(frames.length).toBeGreaterThan(1)
    let received: unknown
    for (const frame of frames) {
      expect(Buffer.byteLength(JSON.stringify(frame))).toBeLessThanOrEqual(MAX_EXECUTOR_FRAME_BYTES)
      received = reader.open(frame)
    }
    expect(received).toEqual(message)
  })

  it('does not accept duplicate, interleaved or nested chunks', () => {
    const reader = new ExecutorMessageReader()
    const frames = encodeExecutorMessage({ content: 'x'.repeat(400_000) })
    expect(reader.open(frames[0])).toBeUndefined()
    expect(() => reader.open(frames[0])).toThrow(/Reordered/)
    const other = encodeExecutorMessage({ content: 'y'.repeat(400_000) })
    expect(reader.open(frames[0])).toBeUndefined()
    expect(() => reader.open(other[1])).toThrow(/Reordered/)
    expect(() => encodeExecutorMessage({ kind: 'chunk', messageId: 'm', partIndex: 0, partCount: 2, bytes: 'eA' })).toThrow(/Nested/)
  })

  it('rejects missing first parts, oversized frames and discards expired assemblies', () => {
    let now = 0
    const reader = new ExecutorMessageReader(() => now)
    expect(() => reader.open({ kind: 'chunk', messageId: 'orphan', partIndex: 1, partCount: 2, bytes: 'eA' })).toThrow(/Missing first/)
    expect(() => reader.open({ kind: 'cmd.event', data: 'x'.repeat(MAX_EXECUTOR_FRAME_BYTES) })).toThrow(/too large/)
    const frames = encodeExecutorMessage({ content: 'x'.repeat(400_000) })
    expect(reader.open(frames[0])).toBeUndefined()
    now = 20_001
    expect(() => reader.open(frames[1])).toThrow(/expired/)
  })

  it('pins the session.ready shape to a 16-byte id plus the pairing identity', () => {
    const ready = { kind: 'session.ready', sessionId: randomBytes(16).toString('base64url'), serverId: 'srv-a', profileId: 'profile' }
    expect(sessionReadySchema.safeParse(ready).success).toBe(true)
    expect(sessionReadySchema.safeParse({ ...ready, sessionId: 'short' }).success).toBe(false)
    expect(sessionReadySchema.safeParse({ kind: 'session.ready', sessionId: ready.sessionId }).success).toBe(false)
  })
})
