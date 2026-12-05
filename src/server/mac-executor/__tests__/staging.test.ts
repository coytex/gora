import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it } from 'vitest'
import type { ExecutorScreenFrame } from '../../../shared/executor-protocol/wire'
import { ExecutorFrameStaging } from '../staging'

const id = () => randomBytes(16).toString('base64url')
describe('executor task screen staging', () => {
  let root: string, staging: ExecutorFrameStaging
  afterEach(async () => { staging?.close(); if (root) await rm(root, { recursive: true, force: true }) })
  async function setup() {
    root = await mkdtemp(join(tmpdir(), 'executor-staging-'))
    staging = new ExecutorFrameStaging({ dataDir: root })
    return { kind: 'screen.frame', grantId: `grt-${id()}`, commandId: `cmd-${id()}`, seq: 1, ts: 1, bytes: Buffer.from('screen bytes').toString('base64url') } satisfies ExecutorScreenFrame
  }
  it('keeps frames outside the ledger and deletes task bytes at grant end', async () => {
    const frame = await setup()
    staging.stage(frame, 60_000)
    const files = staging.files(frame.grantId)
    expect(files).toHaveLength(1)
    expect(readFileSync(files[0]).toString()).toBe('screen bytes')
    staging.end(frame.grantId)
    expect(existsSync(files[0])).toBe(false)
    expect(staging.files(frame.grantId)).toEqual([])
  })
  it('rejects reordered, oversized and path-injecting frame metadata', async () => {
    const frame = await setup()
    staging.stage(frame, 60_000)
    expect(() => staging.stage(frame, 60_000)).toThrow()
    expect(() => staging.stage({ ...frame, grantId: '../escape' }, 60_000)).toThrow()
    expect(() => staging.stage({ ...frame, seq: 2, bytes: randomBytes(2 * 1024 * 1024).toString('base64url') }, 60_000)).toThrow()
  })
})
