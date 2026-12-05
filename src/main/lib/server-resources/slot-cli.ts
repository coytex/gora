/**
 * `gora-slot`: the shell side of the heavy-job queue, run as `node server.cjs slot ...` (a shim in the agents' PATH does it).
 *
 *   gora-slot run [--mem 6g] [--label text] [--timeout <sec>] -- <command ...>   wait for a slot, run, release (exit code of the command)
 *   gora-slot status [--json]                                                     memory, CPU, containers per task, queue
 *
 * The slot belongs to this process: if it dies the ticket goes with it. Stdout of the command is untouched; queue
 * messages go to stderr.
 */
import { spawn } from "node:child_process"
import { chmodSync, mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createSlotDeps, DEFAULT_MEM_MB, enqueue, parseMemory, poll, release, snapshot, type SlotDeps } from "./slots"
import { buildServerStatus, realStatusDeps } from "./status"

export interface SlotCliIo {
  out(line: string): void
  err(line: string): void
  sleep(ms: number): Promise<void>
}

const realIo: SlotCliIo = { out: (line) => console.log(line), err: (line) => console.error(line), sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)) }

export const SLOT_USAGE = "usage: gora-slot run [--mem 6g] [--label text] [--timeout sec] -- <command...>\n       gora-slot status [--json]"

export interface RunOptions {
  memMb: number
  label: string
  timeoutSec: number
  command: string[]
}

export function parseRunArgs(args: string[]): RunOptions | string {
  const options: RunOptions = { memMb: DEFAULT_MEM_MB, label: "", timeoutSec: 0, command: [] }
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!
    if (arg === "--") { options.command = args.slice(index + 1); break }
    if (arg === "--mem") {
      const mem = parseMemory(args[++index])
      if (mem === null) return "--mem needs a size like 6g or 4096 (MB)"
      options.memMb = mem
    } else if (arg === "--label") options.label = args[++index] ?? ""
    else if (arg === "--timeout") options.timeoutSec = Number(args[++index]) || 0
    else return `unknown option ${arg}`
  }
  return options.command.length ? options : "no command after --"
}

export async function runWithSlot(options: RunOptions, deps: SlotDeps, io: SlotCliIo, pollMs = 2_000): Promise<number> {
  let view = enqueue(deps, { label: options.label, memMb: options.memMb, pid: process.pid })
  const startedAt = Date.now()
  let lastNote = 0
  while (view.state === "waiting") {
    if (options.timeoutSec > 0 && Date.now() - startedAt > options.timeoutSec * 1000) {
      release(deps, view.id)
      io.err(`gora-slot: no slot after ${options.timeoutSec}s; not started`)
      return 75
    }
    if (Date.now() - lastNote > 30_000) {
      io.err(`gora-slot: waiting for a heavy slot (position ${view.position}); free memory or CPU is short`)
      lastNote = Date.now()
    }
    await io.sleep(pollMs)
    const next = poll(deps, view.id)
    if (!next) {
      view = enqueue(deps, { label: options.label, memMb: options.memMb, pid: process.pid })
      continue
    }
    view = next
  }
  io.err(`gora-slot: slot ${view.id} granted${Date.now() - startedAt > 2_000 ? ` after ${Math.round((Date.now() - startedAt) / 1000)}s` : ""}`)
  const child = spawn(options.command[0]!, options.command.slice(1), { stdio: "inherit", env: { ...process.env, GORA_SLOT_ID: view.id } })
  const forward = (signal: NodeJS.Signals) => () => { try { child.kill(signal) } catch { /* gone */ } }
  const onTerm = forward("SIGTERM")
  const onInt = forward("SIGINT")
  process.on("SIGTERM", onTerm)
  process.on("SIGINT", onInt)
  const code = await new Promise<number>((resolve) => {
    child.on("error", (error) => { io.err(`gora-slot: cannot run ${options.command[0]}: ${error.message}`); resolve(127) })
    child.on("exit", (exitCode, signal) => resolve(exitCode ?? (signal ? 128 + (signal === "SIGKILL" ? 9 : signal === "SIGTERM" ? 15 : 2) : 1)))
  })
  process.off("SIGTERM", onTerm)
  process.off("SIGINT", onInt)
  release(deps, view.id)
  return code
}

export async function runSlotCommand(argv: string[], io: SlotCliIo = realIo, deps: SlotDeps = createSlotDeps()): Promise<number> {
  const [command, ...rest] = argv
  if (command === "run") {
    const options = parseRunArgs(rest)
    if (typeof options === "string") { io.err(`gora-slot: ${options}\n${SLOT_USAGE}`); return 64 }
    return runWithSlot(options, deps, io)
  }
  if (command === "status") {
    const status = await buildServerStatus(realStatusDeps(() => [], deps), { chatId: null })
    if (rest.includes("--json")) { io.out(JSON.stringify(status, null, 2)); return 0 }
    const { memory, cpu, queue, pids } = status
    io.out(`memory: ${memory.availableMb} MB available of ${memory.totalMb} MB (used ${memory.usedMb}, oom kills ${memory.oomKills})`)
    io.out(`cpu: ${cpu.cores} cores, load ${cpu.load1}${pids ? `   pids: ${pids.current}/${pids.max ?? "unlimited"}` : ""}`)
    if (queue) {
      io.out(`slots: ${queue.held.length}/${queue.limits.maxSlots} held, ${queue.waiting.length} waiting`)
      for (const slot of queue.held) io.out(`  held    ${slot.id} ${slot.memMb} MB (${slot.ageSeconds}s)`)
      for (const slot of queue.waiting) io.out(`  waiting #${slot.position} ${slot.id} ${slot.memMb} MB`)
    }
    if (status.otherContainers) io.out(`containers: ${status.otherContainers} running (names are not shown here; use server_status for your own)`)
    for (const line of status.advice) io.out(`! ${line}`)
    return 0
  }
  io.err(SLOT_USAGE)
  return command ? 64 : 0
}

/** Write the `gora-slot` shim into a folder that is on the agents' PATH. Idempotent; never throws. */
export function installSlotShim(binDir: string, serverBundle: string, nodePath = process.execPath): boolean {
  try {
    mkdirSync(binDir, { recursive: true })
    const file = join(binDir, "gora-slot")
    writeFileSync(file, `#!/bin/sh\n# Written by the Gora server at startup.\nexec "${nodePath}" "${serverBundle}" slot "$@"\n`)
    chmodSync(file, 0o755)
    return true
  } catch {
    return false
  }
}
