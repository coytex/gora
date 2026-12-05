import { SERVICE_LOG_RING_BYTES } from "../../../../shared/executor-protocol"

/** Why Gora stopped a managed service (absent while it runs or when it ended on its own). */
export type ServiceStopReason = "access-ended" | "owner-stop" | "agent-stop" | "app-quit" | "run-cancelled"
/** starting/failed are internal: the agent only ever sees running | exited | stopped. */
export type ManagedServiceState = "starting" | "running" | "exited" | "stopped" | "failed"
export interface ManagedServiceSurvivor { pid: number; name: string }

/** One service the agent left running on the Mac. The process itself is a RunningCommand in terminal.ts. */
export interface ManagedService {
  readonly id: string
  readonly name: string
  readonly summary: string
  /** The whole command as run (argv joined, control and invisible characters made visible), capped. */
  readonly command: string
  readonly commandTruncated: boolean
  readonly cwd: string
  readonly port?: number
  readonly commandId: string
  /** Who started it: another chat's run can neither list, read nor stop it. */
  readonly chatId: string
  readonly profileId: string
  readonly ownerId: string
  /** The grant that started it: ending that grant stops the service (unless standing access carries it on). */
  readonly grantId: string
  readonly standing: boolean
  readonly ring: ServiceRing
  state: ManagedServiceState
  pid?: number
  startedAt: number
  endedAt?: number
  exitCode?: number | null
  signal?: NodeJS.Signals | null
  stopReason?: ServiceStopReason
  survivors?: readonly ManagedServiceSurvivor[]
  /** The last look at the process list (the owner's second button press) still found the survivors alive: the row may be dismissed. */
  rechecked?: boolean
  /** Standing access carried it past the end of its grant (a reconnect, Mac sleep, a daily renewal). */
  carried: boolean
}

/** What the agent and the owner's panel see: the one-line summary and the whole command. */
export interface ManagedServiceView {
  serviceId: string
  name: string
  summary: string
  command: string
  commandTruncated?: boolean
  cwd: string
  port?: number
  pid?: number
  startedAt: number
  state: "running" | "exited" | "stopped"
  exitCode?: number | null
  signal?: string | null
  stopReason?: ServiceStopReason
  endedAt?: number
  tail: string
  survivors?: readonly ManagedServiceSurvivor[]
  /** The survivors were looked for again and are still there: the owner may remove the row (nothing is signalled). */
  canDismiss?: true
}

/** A fixed-size output buffer: the newest SERVICE_LOG_RING_BYTES bytes, never more. */
export class ServiceRing {
  readonly #cap: number
  #chunks: Buffer[] = []
  #bytes = 0
  #total = 0
  constructor(cap = SERVICE_LOG_RING_BYTES) { this.#cap = cap }
  get size(): number { return this.#bytes }
  /** Everything ever written, including what already fell out of the buffer. */
  get totalBytes(): number { return this.#total }
  append(data: Uint8Array): void {
    if (!data.byteLength) return
    this.#total += data.byteLength
    const buffer = Buffer.from(data)
    if (buffer.byteLength >= this.#cap) { this.#chunks = [Buffer.from(buffer.subarray(buffer.byteLength - this.#cap))]; this.#bytes = this.#cap; return }
    this.#chunks.push(buffer)
    this.#bytes += buffer.byteLength
    while (this.#bytes > this.#cap) {
      const first = this.#chunks[0]
      const over = this.#bytes - this.#cap
      if (first.byteLength <= over) { this.#chunks.shift(); this.#bytes -= first.byteLength } else { this.#chunks[0] = first.subarray(over); this.#bytes -= over }
    }
  }
  tail(bytes: number): string {
    const all = Buffer.concat(this.#chunks)
    const slice = all.subarray(Math.max(0, all.byteLength - Math.max(0, bytes)))
    // eslint-disable-next-line no-control-regex
    return slice.toString("utf8").replace(/^�+/, "").replace(/\u0000/g, "")
  }
}

const SUMMARY_MAX = 120
export const COMMAND_MAX = 2000
/** Nothing in a command is hidden from the owner: line breaks show as ↵, other control and invisible characters as \\u{…}. */
export function visibleText(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\r\n|\r|\n/g, "↵").replace(/[\u0000-\u001f\u007f\p{Cf}\p{Zl}\p{Zp}]/gu, char => `\\u{${char.codePointAt(0)!.toString(16)}}`)
}
/** One line for a list row: the start of the whole command (never only its first line), capped. */
export function summarizeArgv(argv: readonly string[]): string {
  const line = visibleText(argv.join(" ")).trim()
  return line.length > SUMMARY_MAX ? `${line.slice(0, SUMMARY_MAX - 1)}…` : line
}
/** The whole command for the owner's «show command»: capped at COMMAND_MAX characters, with a flag when something was cut. */
export function describeCommand(argv: readonly string[]): { command: string; truncated: boolean } {
  const line = visibleText(argv.join(" ")).trim()
  return line.length > COMMAND_MAX ? { command: line.slice(0, COMMAND_MAX - 1) + "…", truncated: true } : { command: line, truncated: false }
}

/** The last few lines of the output, for a list row. */
export function lastLines(text: string, lines = 5, maxChars = 600): string {
  const kept = text.replace(/\r/g, "").split("\n").filter(line => line.trim()).slice(-lines).join("\n")
  return kept.length > maxChars ? kept.slice(kept.length - maxChars) : kept
}

export function viewOf(service: ManagedService): ManagedServiceView {
  const state = service.state === "running" || service.state === "starting" ? "running" : service.state === "stopped" ? "stopped" : "exited"
  return {
    serviceId: service.id, name: service.name, summary: service.summary, command: service.command, ...(service.commandTruncated ? { commandTruncated: true } : {}), cwd: service.cwd,
    ...(service.port ? { port: service.port } : {}), ...(service.pid ? { pid: service.pid } : {}),
    startedAt: service.startedAt, state,
    ...(service.exitCode !== undefined ? { exitCode: service.exitCode } : {}),
    ...(service.signal ? { signal: service.signal } : {}),
    ...(service.stopReason ? { stopReason: service.stopReason } : {}),
    ...(service.endedAt !== undefined ? { endedAt: service.endedAt } : {}),
    tail: lastLines(service.ring.tail(4096)),
    ...(service.survivors?.length ? { survivors: service.survivors, ...(service.rechecked ? { canDismiss: true as const } : {}) } : {}),
  }
}
