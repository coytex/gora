import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { screenFrameSchema, type ExecutorScreenFrame } from '../../shared/executor-protocol/wire'

const MAX_GRANT_BYTES = 32 * 1024 * 1024
const MAX_GRANT_FRAMES = 1_000
interface Stage {
  paths: string[]
  bytes: number
  sequences: Map<string, number>
  timer: ReturnType<typeof setTimeout>
}

/** Ephemeral task artifacts only. Screens never enter ledger/audit/chat records. */
export class ExecutorFrameStaging {
  readonly #directory: string
  readonly #grants = new Map<string, Stage>()
  #closed = false
  constructor(options: { dataDir: string }) {
    this.#directory = join(options.dataDir, 'mac-executor', 'server-staging')
    // The server ledger restores no live tasks/grants after restart.
    rmSync(this.#directory, { recursive: true, force: true })
    mkdirSync(this.#directory, { recursive: true, mode: 0o700 })
  }
  stage(input: ExecutorScreenFrame, remainingMs: number): void {
    if (this.#closed || !Number.isFinite(remainingMs) || remainingMs <= 0) throw new Error('Screen grant ended')
    const frame = screenFrameSchema.parse(input)
    const bytes = Buffer.from(frame.bytes, 'base64url')
    let grant = this.#grants.get(frame.grantId)
    if (!grant) {
      const timer = setTimeout(() => this.end(frame.grantId), Math.min(remainingMs, 240 * 60_000))
      timer.unref?.()
      grant = { paths: [], bytes: 0, sequences: new Map(), timer }
      this.#grants.set(frame.grantId, grant)
    }
    if (frame.seq <= (grant.sequences.get(frame.commandId) ?? 0)) throw new Error('Replayed screen frame')
    if (grant.bytes + bytes.length > MAX_GRANT_BYTES || grant.paths.length >= MAX_GRANT_FRAMES) throw new Error('Task screen staging limit exceeded')
    const directory = join(this.#directory, frame.grantId)
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    const path = join(directory, `${frame.commandId}-${frame.seq}.bin`)
    writeFileSync(path, bytes, { mode: 0o600, flag: 'wx' })
    grant.sequences.set(frame.commandId, frame.seq)
    grant.bytes += bytes.length; grant.paths.push(path)
  }
  /** The newest staged frame of one command (ui.screenshot returns one frame). */
  latest(grantId: string, commandId: string): Buffer | undefined {
    const grant = this.#grants.get(grantId), seq = grant?.sequences.get(commandId)
    if (!grant || !seq) return undefined
    try { return readFileSync(join(this.#directory, grantId, `${commandId}-${seq}.bin`)) } catch { return undefined }
  }
  files(grantId: string): readonly string[] { return Object.freeze([...(this.#grants.get(grantId)?.paths ?? [])]) }
  end(grantId: string): void {
    const grant = this.#grants.get(grantId)
    if (!grant) return
    clearTimeout(grant.timer)
    this.#grants.delete(grantId)
    rmSync(join(this.#directory, grantId), { recursive: true, force: true })
  }
  close(): void {
    if (this.#closed) return
    this.#closed = true
    for (const grantId of this.#grants.keys()) this.end(grantId)
    rmSync(this.#directory, { recursive: true, force: true })
  }
}
