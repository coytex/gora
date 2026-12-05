import { EventEmitter } from "node:events"
import { mkdtemp, realpath, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { PassThrough } from "node:stream"
import { afterEach, describe, expect, it, vi } from "vitest"
import { DEFAULT_TERMINAL_LIMIT_MS, MAX_TERMINAL_LIMIT_MS, operationArgsSchemas, type CommandEnvelope, type Grant } from "../../../../shared/executor-protocol"
import type { EffectiveScope } from "../delegation"
import { GrantStore } from "../grant-store"
import { TerminalCapability, type TerminalChild, type TerminalProcessInfo } from "../capabilities/terminal"

const token = (n = 1) => Buffer.alloc(16, n).toString("base64url")
const id = (prefix: string, n = 1) => `${prefix}-${token(n)}`
const scope: EffectiveScope = { scopes: ["terminal"] }
const resources: Array<() => Promise<unknown>> = []
class FakeChild extends EventEmitter {
  pid = 12345; stdin = new PassThrough(); stdout = new PassThrough(); stderr = new PassThrough()
  exit(code = 0) { this.emit("exit", code, null); this.emit("close", code, null) }
}

async function setup(options: { listProcesses?: () => Promise<readonly TerminalProcessInfo[]> } = {}) {
  const now = 1_000_000
  const store = new GrantStore({ autoStartTimers: false, clock: { wallNow: () => now, monotonicNow: () => BigInt(now) * 1_000_000n } })
  const grant: Grant = {
    version: 1, kind: "grant", grantId: id("grt"), requestId: id("req"), requestHash: "1".repeat(64), serverId: "server", deviceId: "mac", profileId: "profile", ownerId: "owner",
    taskId: "task", runId: "run", chatId: "chat", lineageRoot: ["root"], scopes: ["terminal"], approvalId: id("apr"), approvalKind: "in-app+native",
    issuedAt: now, deadlineAt: now + 43_200_000, durationMs: 43_200_000, endsWithTask: true, nonce: token(), alg: "Ed25519", kid: "mac", signature: Buffer.alloc(64).toString("base64url"),
  }
  store.approve(grant, token())
  resources.push(async () => { store.close(); await store.whenIdle() })
  const cwd = await realpath(await mkdtemp(join(tmpdir(), "gora-terminal-limits-")))
  resources.push(() => rm(cwd, { recursive: true, force: true }))
  const child = new FakeChild(), calls: Array<unknown> = []
  let gone = false
  const table: TerminalProcessInfo[] = [{ pid: child.pid, ppid: process.pid, pgid: child.pid, name: "sh" }]
  const capability = new TerminalCapability({
    grantStore: store, homeDirectory: cwd, cwdRoots: [cwd], audit: { record: async () => ({}) as never },
    spawn: (program, args) => { calls.push({ program, args }); return child as TerminalChild },
    listProcesses: options.listProcesses ?? (async () => gone ? [] : table),
    kill: (pid, signal) => {
      calls.push([pid, signal])
      if (signal === 0 && gone) throw Object.assign(new Error("ESRCH"), { code: "ESRCH" })
      if (signal === "SIGKILL") { gone = true; child.exit(137) }
    },
    sleep: async () => {},
  })
  const command = (args: Record<string, unknown> = { argv: ["/bin/sh"] }, n = 1): CommandEnvelope => ({ version: 1, kind: "cmd", commandId: id("cmd", n), sessionId: token(), sequence: n, issuedAt: now, expiresAt: now + 60_000, grantId: grant.grantId, agentPath: ["root"], taskId: "task", runId: "run", scope: "terminal", op: "terminal.spawn", args }) as CommandEnvelope
  return { capability, child, calls, command, finish: () => { gone = true; child.exit(0) } }
}

afterEach(async () => {
  for (const cleanup of resources.splice(0).reverse()) await cleanup()
  vi.useRealTimers(); vi.restoreAllMocks()
})

describe("terminal: a command is stopped for a stated reason, never by accident", () => {
  it("has a generous default limit and lets a long build ask for more, up to a maximum", () => {
    expect(DEFAULT_TERMINAL_LIMIT_MS).toBe(60 * 60_000)
    expect(MAX_TERMINAL_LIMIT_MS).toBe(4 * 60 * 60_000)
    const spawn = operationArgsSchemas["terminal.spawn"]
    expect(spawn.safeParse({ argv: ["/bin/sh"], timeoutMs: MAX_TERMINAL_LIMIT_MS }).success).toBe(true)
    expect(spawn.safeParse({ argv: ["/bin/sh"], timeoutMs: MAX_TERMINAL_LIMIT_MS + 1 }).success).toBe(false)
    expect(spawn.safeParse({ argv: ["/bin/sh"], timeoutMs: 10 }).success).toBe(false)
  })

  it("arms the default limit when the command asks for none", async () => {
    const timers = vi.spyOn(globalThis, "setTimeout")
    const f = await setup()
    const started = await f.capability.execute(f.command(), scope, { signal: new AbortController().signal })
    expect(started.ok).toBe(true)
    expect(timers.mock.calls.some(call => call[1] === DEFAULT_TERMINAL_LIMIT_MS)).toBe(true)
    f.finish()
    if (started.ok) await started.completion
  })

  it("stops a command at its limit and says so: outcome error, stopReason time-limit, the limit in the result", async () => {
    vi.useFakeTimers()
    const f = await setup()
    const started = await f.capability.execute(f.command({ argv: ["/bin/sh"], timeoutMs: 2_000 }), scope, { signal: new AbortController().signal })
    if (!started.ok || !started.completion) throw new Error("no completion")
    await vi.advanceTimersByTimeAsync(1_999)
    expect(f.calls).not.toContainEqual([-12345, "SIGTERM"])
    await vi.advanceTimersByTimeAsync(2)
    const result = await started.completion
    expect(f.calls).toContainEqual([-12345, "SIGTERM"])
    expect(result).toMatchObject({ outcome: "error", stopReason: "time-limit", limitMs: 2_000 })
  })

  it("a cancelled call or run says run-cancelled (and stays «cancelled», not an error)", async () => {
    const f = await setup()
    const controller = new AbortController()
    const started = await f.capability.execute(f.command(), scope, { signal: controller.signal })
    if (!started.ok || !started.completion) throw new Error("no completion")
    controller.abort()
    expect(await started.completion).toMatchObject({ outcome: "cancelled", stopReason: "run-cancelled" })
  })

  it("a command that ends on its own carries no stop reason", async () => {
    const f = await setup()
    const started = await f.capability.execute(f.command(), scope, { signal: new AbortController().signal })
    if (!started.ok || !started.completion) throw new Error("no completion")
    f.finish()
    const result = await started.completion
    expect(result).toMatchObject({ outcome: "success", exitCode: 0 })
    expect(result.stopReason).toBeUndefined()
  })
})

describe("terminal: a busy Mac does not kill a running command", () => {
  it("a process listing that hangs or fails is not a reason to stop the command (it used to end in SIGTERM, outcome error)", async () => {
    vi.useFakeTimers()
    const f = await setup({ listProcesses: () => new Promise(() => {}) })
    const started = await f.capability.execute(f.command(), scope, { signal: new AbortController().signal })
    if (!started.ok || !started.completion) throw new Error("no completion")
    // Far longer than the old 250 ms bound and longer than the watcher's own bound.
    await vi.advanceTimersByTimeAsync(30_000)
    expect(f.calls.filter(call => Array.isArray(call) && call[1] === "SIGTERM")).toEqual([])
    expect(f.calls.filter(call => Array.isArray(call) && call[1] === "SIGKILL")).toEqual([])
    f.finish()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(await started.completion).toMatchObject({ outcome: "success", exitCode: 0, observationLimited: true })
  })
})

describe("terminal: a refusal by the persistence policy says which rule matched", () => {
  it("returns the rule with the code, and spawns nothing", async () => {
    const f = await setup()
    expect(await f.capability.execute(f.command({ argv: ["nohup", "/bin/sleep", "30"] }), scope, { signal: new AbortController().signal })).toEqual({ ok: false, code: "PERSISTENCE_REJECTED", rule: "detached-job" })
    expect(await f.capability.execute(f.command({ argv: ["/bin/sh", "-c", "crontab -l"] }, 2), scope, { signal: new AbortController().signal })).toEqual({ ok: false, code: "PERSISTENCE_REJECTED", rule: "cron" })
    expect(f.calls).toEqual([])
  })

  it("lets a plain environment variable such as PIP_INDEX_URL, and a search for a word like nohup, through", async () => {
    for (const script of ["PIP_INDEX_URL=https://pypi.example/simple pip install requests", "export PIP_INDEX_URL=https://pypi.example/simple && pip install requests", "grep -rn nohup ~/notes", "which crontab"]) {
      const f = await setup()
      const started = await f.capability.execute(f.command({ argv: ["/bin/sh", "-c", script] }), scope, { signal: new AbortController().signal })
      expect(started.ok, script).toBe(true)
      f.finish()
      if (started.ok) await started.completion
    }
  })
})
