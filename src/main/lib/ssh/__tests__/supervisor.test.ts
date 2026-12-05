import { EventEmitter } from "node:events"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  SshBackoff,
  StderrTail,
  classifySshStderr,
  pollUntilUp,
  sshBackoffDelayMs,
  sshSpawnEnv,
  terminateChild,
} from "../supervisor"

describe("sshBackoffDelayMs / SshBackoff", () => {
  it("doubles from 1 s and caps at 30 s", () => {
    expect([1, 2, 3, 4, 5, 6, 7, 11].map((retry) => sshBackoffDelayMs(retry))).toEqual([1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000, 30_000])
    expect(sshBackoffDelayMs(0)).toBe(1_000)
    expect(sshBackoffDelayMs(3, { initialMs: 10 })).toBe(40)
    expect(sshBackoffDelayMs(9, { initialMs: 10, maxMs: 20 })).toBe(20)
  })

  it("counts attempts and forgives them after a stable connection", () => {
    const backoff = new SshBackoff({ stableUpMs: 30_000 })
    expect(backoff.starting()).toBe(1)
    backoff.down(1_000) // never up: no reset
    expect(backoff.delayMs()).toBe(1_000)
    expect(backoff.starting()).toBe(2)
    backoff.down(2_000)
    expect(backoff.delayMs()).toBe(2_000)
    expect(backoff.starting()).toBe(3)
    backoff.up(10_000)
    backoff.down(20_000) // up for 10 s only
    expect(backoff.attempt).toBe(3)
    expect(backoff.delayMs()).toBe(4_000)
    backoff.starting()
    backoff.up(100_000)
    backoff.down(131_000) // stable: back to the first delay
    expect(backoff.attempt).toBe(0)
    expect(backoff.delayMs()).toBe(1_000)
    backoff.starting()
    backoff.reset()
    expect(backoff.attempt).toBe(0)
  })
})

describe("classifySshStderr", () => {
  it("recognises the non-retryable failures and treats network trouble as transient", () => {
    expect(classifySshStderr("Host key verification failed.")).toBe("host-key-not-trusted")
    expect(classifySshStderr("gora-tunnel@host: Permission denied (publickey).")).toBe("auth-failed")
    expect(classifySshStderr("Warning: Identity file /x not accessible: No such file or directory.")).toBe("identity-missing")
    expect(classifySshStderr("ssh: connect to host x port 22: Connection refused")).toBeNull()
    expect(classifySshStderr("")).toBeNull()
  })
})

describe("StderrTail", () => {
  it("keeps the tail and reports the last lines", () => {
    const tail = new StderrTail(12)
    tail.append("one\n")
    tail.append(Buffer.from("two\nthree\n"))
    expect(tail.text.length).toBeLessThanOrEqual(12)
    expect(tail.lastLine()).toBe("three")
    expect(tail.lastLines(2)).toBe("two | three")
    expect(new StderrTail().lastLine()).toBe("")
  })

  it("attaches to a child's stderr", () => {
    const child = new EventEmitter() as EventEmitter & { stderr: EventEmitter }
    child.stderr = new EventEmitter()
    const tail = new StderrTail()
    tail.attach(child as never)
    child.stderr.emit("data", Buffer.from("Connection reset by peer\n"))
    expect(tail.lastLine()).toBe("Connection reset by peer")
  })
})

describe("sshSpawnEnv", () => {
  it("passes only HOME, PATH, LANG and USER", () => {
    const env = sshSpawnEnv("/Users/owner")
    expect(env.HOME).toBe("/Users/owner")
    expect(Object.keys(env).sort()).toEqual(["HOME", "LANG", "PATH", ...(process.env.USER ? ["USER"] : [])].sort())
  })
})

describe("terminateChild", () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it("sends SIGTERM, escalates to SIGKILL after the grace, and resolves on exit", async () => {
    const child = Object.assign(new EventEmitter(), {
      pid: 1, exitCode: null as number | null, signalCode: null as string | null, signals: [] as string[],
      kill(this: { signals: string[] }, signal: string) { this.signals.push(signal); return true },
    })
    const done = terminateChild(child as never, 500)
    expect(child.signals).toEqual(["SIGTERM"])
    await vi.advanceTimersByTimeAsync(500)
    expect(child.signals).toEqual(["SIGTERM", "SIGKILL"])
    child.exitCode = null; child.signalCode = "SIGKILL"
    child.emit("exit", null, "SIGKILL")
    await expect(done).resolves.toBeUndefined()
  })

  it("resolves at once for a child that never spawned or already exited", async () => {
    await expect(terminateChild({ pid: undefined } as never)).resolves.toBeUndefined()
    await expect(terminateChild({ pid: 4, exitCode: 0, signalCode: null } as never)).resolves.toBeUndefined()
  })
})

describe("pollUntilUp", () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it("reports up once the probe answers, and times out at the deadline", async () => {
    let up = false
    let now = 0
    const onUp = vi.fn(), onTimeout = vi.fn()
    pollUntilUp({ probe: async () => up, intervalMs: 100, deadlineAt: 1_000, now: () => now, isLive: () => true, onUp, onTimeout })
    await vi.advanceTimersByTimeAsync(250)
    expect(onUp).not.toHaveBeenCalled()
    up = true
    await vi.advanceTimersByTimeAsync(100)
    expect(onUp).toHaveBeenCalledTimes(1)
    const late = vi.fn()
    pollUntilUp({ probe: async () => false, intervalMs: 100, deadlineAt: 1_000, now: () => now, isLive: () => true, onUp: late, onTimeout })
    now = 1_000
    await vi.advanceTimersByTimeAsync(100)
    expect(onTimeout).toHaveBeenCalledTimes(1)
    expect(late).not.toHaveBeenCalled()
  })

  it("ignores a late positive answer after cancellation", async () => {
    let resolveProbe!: (value: boolean) => void
    const onUp = vi.fn()
    const poll = pollUntilUp({ probe: () => new Promise<boolean>((resolve) => { resolveProbe = resolve }), intervalMs: 100, deadlineAt: 10_000, isLive: () => true, onUp, onTimeout: vi.fn() })
    await vi.advanceTimersByTimeAsync(100)
    poll.cancel()
    resolveProbe(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(onUp).not.toHaveBeenCalled()
  })
})
