import { EventEmitter } from "node:events"
import { PassThrough } from "node:stream"
import { describe, expect, it, vi } from "vitest"
import { buildRemoteCommand, clampTimeout, runProcess, shQuote, TailCollector } from "../exec"

class FakeChild extends EventEmitter {
  stdout = new PassThrough()
  stderr = new PassThrough()
  stdin = new PassThrough()
  pid = 4242
  exitCode: number | null = null
  signalCode: string | null = null
  kill = vi.fn((sig?: string) => {
    this.signalCode = sig ?? "SIGTERM"
    queueMicrotask(() => { this.emit("exit", null, this.signalCode); this.emit("close", null, this.signalCode) })
    return true
  })
  finish(code: number) {
    this.exitCode = code
    this.emit("exit", code, null)
    this.emit("close", code, null)
  }
}

describe("quoting and wrapper", () => {
  it("round-trips hostile operands through shQuote", () => {
    expect(shQuote("it's $(rm -rf /)")).toBe(`'it'\\''s $(rm -rf /)'`)
  })

  it("builds the remote command", () => {
    expect(buildRemoteCommand({ command: "echo 'x'", cwd: "/srv/my app", env: { FOO: "a b", BAR_1: "it's" }, timeoutMs: 30_000 })).toBe(
      `cd -- '/srv/my app' && exec env FOO='a b' BAR_1='it'\\''s' timeout -k 5 30 bash -lc 'echo '\\''x'\\'''`,
    )
    expect(buildRemoteCommand({ command: "ls", login: false })).toBe("exec timeout -k 5 120 bash -c 'ls'")
  })

  it("rejects bad env names and clamps timeouts", () => {
    expect(() => buildRemoteCommand({ command: "x", env: { "a;b": "1" } })).toThrow(/Invalid environment/)
    expect(clampTimeout(undefined)).toBe(120_000)
    expect(clampTimeout(99_999_999)).toBe(3_600_000)
    expect(clampTimeout(1)).toBe(1_000)
  })
})

describe("output caps", () => {
  it("keeps the tail and flags truncation", () => {
    const c = new TailCollector(10)
    c.push(Buffer.from("0123456789"))
    c.push(Buffer.from("abcdefghij"))
    c.push(Buffer.from("KLMNO"))
    expect(c.result().toString()).toBe("fghijKLMNO")
    expect(c.truncated).toBe(true)
    const d = new TailCollector(10)
    d.push(Buffer.from("short"))
    expect(d.result().toString()).toBe("short")
    expect(d.truncated).toBe(false)
  })
})

describe("runProcess", () => {
  it("streams chunks, collects output, passes stdin and the exit code", async () => {
    const child = new FakeChild()
    const spawn = vi.fn(() => child) as never
    const chunks: string[] = []
    const p = runProcess("ssh", ["x"], { spawn, stdin: "input", maxOutputBytes: 5, onChunk: (s, b) => chunks.push(`${s}:${b}`) })
    child.stdout.write("hello world")
    child.stderr.write("warn")
    await new Promise((r) => setImmediate(r))
    child.finish(3)
    const res = await p
    expect(res.exitCode).toBe(3)
    expect(res.stdout.toString()).toBe("world")
    expect(res.stdoutTruncated).toBe(true)
    expect(res.stderr.toString()).toBe("warn")
    expect(chunks).toEqual(["stdout:hello world", "stderr:warn"])
    expect(child.stdin.read()?.toString()).toBe("input")
    expect((spawn as any).mock.calls[0][2].stdio).toEqual(["pipe", "pipe", "pipe"])
  })

  it("kills the child and flags timedOut on the local backstop", async () => {
    vi.useFakeTimers()
    try {
      const child = new FakeChild()
      const p = runProcess("ssh", [], { spawn: (() => child) as never, timeoutMs: 1_000 })
      await vi.advanceTimersByTimeAsync(1_001)
      const res = await p
      expect(res.timedOut).toBe(true)
      expect(child.kill).toHaveBeenCalledWith("SIGTERM")
    } finally {
      vi.useRealTimers()
    }
  })

  it("reports spawn failures without throwing", async () => {
    const res = await runProcess("ssh", [], { spawn: (() => { throw new Error("ENOENT") }) as never })
    expect(res.spawnError).toBe("ENOENT")
    expect(res.exitCode).toBeNull()
  })

  it("aborts via signal", async () => {
    const child = new FakeChild()
    const ac = new AbortController()
    const p = runProcess("ssh", [], { spawn: (() => child) as never, signal: ac.signal })
    ac.abort()
    const res = await p
    expect(res.signal).toBe("SIGTERM")
  })
})
