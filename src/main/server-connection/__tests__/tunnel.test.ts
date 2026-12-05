/**
 * Managed SSH tunnel (server-runtime slice S9) with an injected `spawn`: the
 * exact ssh argument vector, host-key refusal without retry, reconnect
 * backoff, and stop(). No real ssh process is ever started here.
 */
import { EventEmitter } from "node:events"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  buildSshArgs,
  classifySshStderr,
  DEFAULT_TUNNEL_USER,
  defaultIdentityFile,
  SshTunnel,
  TunnelError,
  type SpawnLike,
  type TunnelState,
} from "../tunnel"

class FakeChild extends EventEmitter {
  stderr = new EventEmitter()
  pid: number | undefined = 4242
  exitCode: number | null = null
  signalCode: string | null = null
  signals: string[] = []
  holdTerm = false

  kill(signal: string = "SIGTERM"): boolean {
    this.signals.push(signal)
    if (signal === "SIGTERM" && this.holdTerm) return true
    this.exit(null, signal)
    return true
  }

  exit(code: number | null, signal: string | null = null): void {
    if (this.exitCode !== null || this.signalCode !== null) return
    this.exitCode = code
    this.signalCode = signal
    this.emit("exit", code, signal)
  }

  stderrLine(text: string): void {
    this.stderr.emit("data", Buffer.from(`${text}\n`))
  }
}

interface Harness {
  spawn: ReturnType<typeof vi.fn> & SpawnLike
  children: FakeChild[]
  states: TunnelState[]
  probe: { up: boolean }
  tunnel: SshTunnel
}

function harness(overrides: Partial<ConstructorParameters<typeof SshTunnel>[0]> = {}): Harness {
  const children: FakeChild[] = []
  const states: TunnelState[] = []
  const probe = { up: false }
  const spawn = vi.fn((_command: string, _args: readonly string[], _options: unknown) => {
    const child = new FakeChild()
    children.push(child)
    return child as unknown as ReturnType<SpawnLike>
  }) as unknown as Harness["spawn"]
  const tunnel = new SshTunnel({
    host: "gora.example",
    home: "/Users/owner",
    spawn,
    allocatePort: async () => 50123,
    probeLocalPort: async () => probe.up,
    log: () => {},
    onStateChange: (state) => states.push(state),
    ...overrides,
  })
  return { spawn, children, states, probe, tunnel }
}

const EXPECTED_ARGS = [
  "-N",
  "-o",
  "ExitOnForwardFailure=yes",
  "-o",
  "ServerAliveInterval=5",
  "-o",
  "ServerAliveCountMax=4",
  "-o",
  "TCPKeepAlive=yes",
  "-o",
  "StrictHostKeyChecking=yes",
  "-o",
  "IdentitiesOnly=yes",
  "-o",
  "BatchMode=yes",
  "-o",
  "ConnectTimeout=10",
  "-o",
  "Compression=yes",
  "-o",
  "ControlMaster=no",
  "-o",
  "ControlPath=none",
  "-i",
  "/Users/owner/.ssh/gora_server_tunnel_ed25519",
  "-L",
  "127.0.0.1:50123:127.0.0.1:4820",
  "gora-tunnel@gora.example",
]

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe("ssh argument vector", () => {
  it("is exactly the owner-approved command with the defaults", () => {
    expect(
      buildSshArgs({
        host: "gora.example",
        identityFile: defaultIdentityFile("/Users/owner"),
        localPort: 50123,
      }),
    ).toEqual(EXPECTED_ARGS)
    expect(DEFAULT_TUNNEL_USER).toBe("gora-tunnel")
  })

  it("honours a custom user, identity, remote port and ssh port", () => {
    const args = buildSshArgs({
      host: "10.0.0.5",
      user: "ops",
      identityFile: "/tmp/key",
      remotePort: 4821,
      sshPort: 2222,
      localPort: 40000,
    })
    expect(args.slice(-5)).toEqual(["-p", "2222", "-L", "127.0.0.1:40000:127.0.0.1:4821", "ops@10.0.0.5"])
    expect(args).toContain("StrictHostKeyChecking=yes")
  })

  it("never disables host key checking or accepts new keys", () => {
    const args = buildSshArgs({ host: "h", identityFile: "/k", localPort: 1 }).join(" ")
    expect(args).not.toMatch(/StrictHostKeyChecking=(no|accept-new|off)/)
    expect(args).not.toMatch(/UserKnownHostsFile=\/dev\/null/)
    expect(args).toMatch(/StrictHostKeyChecking=yes/)
  })
})

describe("stderr classification", () => {
  it("recognises the non-retryable failures", () => {
    expect(classifySshStderr("Host key verification failed.")).toBe("host-key-not-trusted")
    expect(classifySshStderr("No ED25519 host key is known for gora.example and you have requested strict checking.")).toBe(
      "host-key-not-trusted",
    )
    expect(classifySshStderr("@ WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! @")).toBe("host-key-not-trusted")
    expect(classifySshStderr("gora-tunnel@gora.example: Permission denied (publickey).")).toBe("auth-failed")
    expect(classifySshStderr("Warning: Identity file /x not accessible: No such file or directory.")).toBe(
      "identity-missing",
    )
  })

  it("treats network trouble as transient", () => {
    expect(classifySshStderr("ssh: connect to host gora.example port 22: Connection refused")).toBeNull()
    expect(classifySshStderr("Connection closed by remote host")).toBeNull()
    expect(classifySshStderr("Timeout, server gora.example not responding.")).toBeNull()
    expect(classifySshStderr("")).toBeNull()
  })
})

describe("SshTunnel", () => {
  it("spawns ssh with the exact arguments, a minimal environment and no shell", async () => {
    const h = harness()
    const started = h.tunnel.start()
    h.probe.up = true
    await vi.advanceTimersByTimeAsync(150)
    await expect(started).resolves.toEqual({ localPort: 50123 })

    expect(h.spawn).toHaveBeenCalledTimes(1)
    const [command, args, options] = h.spawn.mock.calls[0] as [string, string[], { env: Record<string, string>; shell?: boolean }]
    expect(command).toBe("ssh")
    expect(args).toEqual(EXPECTED_ARGS)
    expect(options.shell).toBeUndefined()
    const envKeys = Object.keys(options.env)
    expect(envKeys).toEqual(expect.arrayContaining(["HOME", "LANG", "PATH"]))
    expect(envKeys.every((key) => ["HOME", "LANG", "PATH", "USER"].includes(key))).toBe(true)
    expect(options.env.HOME).toBe("/Users/owner")
    expect(h.tunnel.getState()).toMatchObject({ status: "up", localPort: 50123, pid: 4242 })
    expect(h.tunnel.describeCommand()).toEqual({ command: "ssh", args: EXPECTED_ARGS })
  })

  it("reports an untrusted host key, never retries and never accepts it", async () => {
    const h = harness()
    const started = h.tunnel.start()
    await vi.advanceTimersByTimeAsync(10)
    const child = h.children[0]!
    child.stderrLine("Host key verification failed.")
    child.exit(255)

    await expect(started).rejects.toMatchObject({ reason: "host-key-not-trusted" })
    await expect(started).rejects.toBeInstanceOf(TunnelError)
    expect(h.tunnel.getState()).toMatchObject({ status: "failed", reason: "host-key-not-trusted" })
    expect((h.tunnel.getState() as { message: string }).message).toMatch(/Host key not trusted/)

    await vi.advanceTimersByTimeAsync(120_000)
    expect(h.spawn).toHaveBeenCalledTimes(1)
    for (const call of h.spawn.mock.calls) {
      expect((call[1] as string[]).join(" ")).not.toMatch(/StrictHostKeyChecking=(no|accept-new)/)
    }
  })

  it("stops on authentication failure instead of hammering the server", async () => {
    const h = harness()
    const started = h.tunnel.start()
    await vi.advanceTimersByTimeAsync(10)
    h.children[0]!.stderrLine("gora-tunnel@gora.example: Permission denied (publickey).")
    h.children[0]!.exit(255)
    await expect(started).rejects.toMatchObject({ reason: "auth-failed" })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(h.spawn).toHaveBeenCalledTimes(1)
  })

  it("reconnects with exponential backoff after a transient drop and resets once up", async () => {
    const h = harness()
    const started = h.tunnel.start()
    h.probe.up = true
    await vi.advanceTimersByTimeAsync(150)
    await started
    expect(h.spawn).toHaveBeenCalledTimes(1)

    // Drop 1 → 1 s backoff.
    h.probe.up = false
    h.children[0]!.stderrLine("Connection closed by remote host")
    h.children[0]!.exit(255)
    expect(h.tunnel.getState()).toMatchObject({ status: "reconnecting", attempt: 1, delayMs: 1_000, localPort: 50123 })
    await vi.advanceTimersByTimeAsync(999)
    expect(h.spawn).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(h.spawn).toHaveBeenCalledTimes(2)
    expect((h.spawn.mock.calls[1] as [string, string[]])[1]).toEqual(EXPECTED_ARGS)

    // Drop 2 before coming up → 2 s, drop 3 → 4 s.
    await vi.advanceTimersByTimeAsync(10)
    h.children[1]!.exit(255)
    expect(h.tunnel.getState()).toMatchObject({ status: "reconnecting", attempt: 2, delayMs: 2_000 })
    await vi.advanceTimersByTimeAsync(2_000)
    expect(h.spawn).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(10)
    h.children[2]!.exit(255)
    expect(h.tunnel.getState()).toMatchObject({ status: "reconnecting", attempt: 3, delayMs: 4_000 })
    await vi.advanceTimersByTimeAsync(4_000)
    expect(h.spawn).toHaveBeenCalledTimes(4)

    // Comes up again; after 30 s of stability the backoff restarts at 1 s.
    h.probe.up = true
    await vi.advanceTimersByTimeAsync(150)
    expect(h.tunnel.getState()).toMatchObject({ status: "up", localPort: 50123 })
    await vi.advanceTimersByTimeAsync(31_000)
    h.children[3]!.exit(255)
    expect(h.tunnel.getState()).toMatchObject({ status: "reconnecting", delayMs: 1_000 })
    expect(h.states.filter((s) => s.status === "up")).toHaveLength(2)
  })

  it("caps the backoff at 30 s", async () => {
    const h = harness()
    const started = h.tunnel.start()
    h.probe.up = true
    await vi.advanceTimersByTimeAsync(150)
    await started
    h.probe.up = false
    let delays: number[] = []
    for (let drop = 0; drop < 8; drop += 1) {
      h.children[h.children.length - 1]!.exit(255)
      const state = h.tunnel.getState()
      expect(state.status).toBe("reconnecting")
      const delay = (state as { delayMs: number }).delayMs
      delays.push(delay)
      await vi.advanceTimersByTimeAsync(delay + 10)
    }
    expect(delays).toEqual([1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000, 30_000])
    delays = []
  })

  it("stop() kills ssh, cancels the pending reconnect and ends in 'stopped'", async () => {
    const h = harness()
    const started = h.tunnel.start()
    h.probe.up = true
    await vi.advanceTimersByTimeAsync(150)
    await started
    await h.tunnel.stop()
    expect(h.children[0]!.signals).toEqual(["SIGTERM"])
    expect(h.tunnel.getState()).toEqual({ status: "stopped" })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(h.spawn).toHaveBeenCalledTimes(1)

    // Stopping while a reconnect is pending cancels it too.
    const again = h.tunnel.start()
    await vi.advanceTimersByTimeAsync(150)
    await again
    h.probe.up = false
    h.children[1]!.exit(255)
    expect(h.tunnel.getState()).toMatchObject({ status: "reconnecting" })
    await h.tunnel.stop()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(h.spawn).toHaveBeenCalledTimes(2)
    expect(h.tunnel.getState()).toEqual({ status: "stopped" })
  })

  it("rejects the first attempt when ssh never binds the forward (interactive connect)", async () => {
    const h = harness({ upTimeoutMs: 2_000 })
    const started = h.tunnel.start()
    const rejection = expect(started).rejects.toMatchObject({ reason: "timeout" })
    await vi.advanceTimersByTimeAsync(2_200)
    await rejection
    expect(h.children[0]!.signals).toContain("SIGTERM")
  })

  it("keeps retrying a transient first failure when retryFirstAttempt is on (startup)", async () => {
    const h = harness({ retryFirstAttempt: true })
    const started = h.tunnel.start()
    await vi.advanceTimersByTimeAsync(10)
    h.children[0]!.stderrLine("ssh: connect to host gora.example port 22: Connection refused")
    h.children[0]!.exit(255)
    await expect(started).resolves.toEqual({ localPort: 50123 })
    expect(h.tunnel.getState()).toMatchObject({ status: "reconnecting", attempt: 1, delayMs: 1_000 })
    await vi.advanceTimersByTimeAsync(1_000)
    expect(h.spawn).toHaveBeenCalledTimes(2)
    // A host-key problem still stops it for good.
    await vi.advanceTimersByTimeAsync(10)
    h.children[1]!.stderrLine("Host key verification failed.")
    h.children[1]!.exit(255)
    expect(h.tunnel.getState()).toMatchObject({ status: "failed", reason: "host-key-not-trusted" })
    await vi.advanceTimersByTimeAsync(120_000)
    expect(h.spawn).toHaveBeenCalledTimes(2)
  })

  it("reports a missing ssh binary", async () => {
    const h = harness()
    const started = h.tunnel.start()
    await vi.advanceTimersByTimeAsync(10)
    const error = Object.assign(new Error("spawn ssh ENOENT"), { code: "ENOENT" })
    h.children[0]!.emit("error", error)
    await expect(started).rejects.toMatchObject({ reason: "ssh-not-found" })
    expect(h.tunnel.getState()).toMatchObject({ status: "failed", reason: "ssh-not-found" })
  })

  it("schedules one retry after a timed-out child exits late", async () => {
    const h = harness({ retryFirstAttempt: true, upTimeoutMs: 200 })
    const started = h.tunnel.start()
    await vi.advanceTimersByTimeAsync(10)
    h.children[0]!.holdTerm = true
    await vi.advanceTimersByTimeAsync(710)
    expect(h.children).toHaveLength(1)
    h.children[0]!.exit(null, "SIGTERM")
    await started
    h.probe.up = true
    await vi.advanceTimersByTimeAsync(1_150)
    expect(h.children).toHaveLength(2)
    expect(h.tunnel.getState()).toMatchObject({ status: "up" })
    await vi.advanceTimersByTimeAsync(3_000)
    expect(h.children).toHaveLength(2)
    await h.tunnel.stop()
    expect(h.children[1]!.signalCode).toBe("SIGTERM")
  })

  it("keeps a timed-out child owned until SIGKILL confirms its exit", async () => {
    const h = harness({ retryFirstAttempt: true, upTimeoutMs: 200 })
    const started = h.tunnel.start()
    await vi.advanceTimersByTimeAsync(10)
    const child = h.children[0]!
    child.holdTerm = true
    await vi.advanceTimersByTimeAsync(1_500)
    expect(h.children).toHaveLength(1)
    expect(child.signals).toEqual(["SIGTERM"])
    await vi.advanceTimersByTimeAsync(700)
    await started
    expect(child.signals).toEqual(["SIGTERM", "SIGKILL"])
    expect(child.signalCode).toBe("SIGKILL")
    h.probe.up = true
    await vi.advanceTimersByTimeAsync(1_150)
    expect(h.children).toHaveLength(2)
    await h.tunnel.stop()
  })

  it("stop waits for a retiring child and cancels its only future retry", async () => {
    const h = harness({ retryFirstAttempt: true, upTimeoutMs: 200 })
    const started = h.tunnel.start().catch((error) => error)
    await vi.advanceTimersByTimeAsync(10)
    const child = h.children[0]!
    child.holdTerm = true
    await vi.advanceTimersByTimeAsync(220)
    let stopped = false
    const stop = h.tunnel.stop().then(() => { stopped = true })
    await vi.advanceTimersByTimeAsync(50)
    expect(stopped).toBe(false)
    expect(child.signals).toEqual(["SIGTERM"])
    child.exit(null, "SIGTERM")
    await stop
    await started
    await vi.advanceTimersByTimeAsync(60_000)
    expect(h.children).toHaveLength(1)
    expect(h.tunnel.getState()).toEqual({ status: "stopped" })
  })

  it("does not retry an interactive first timeout after the terminated child exits", async () => {
    const h = harness({ upTimeoutMs: 200 })
    const rejection = expect(h.tunnel.start()).rejects.toMatchObject({ reason: "timeout" })
    await vi.advanceTimersByTimeAsync(250)
    await rejection
    await vi.advanceTimersByTimeAsync(5_000)
    expect(h.children).toHaveLength(1)
  })

  it("does not spawn when stop wins a pending port allocation", async () => {
    let allocate!: (port: number) => void
    const h = harness({ allocatePort: () => new Promise((resolve) => { allocate = resolve }) })
    const started = h.tunnel.start().catch((error) => error)
    await h.tunnel.stop()
    allocate(50123)
    await vi.advanceTimersByTimeAsync(150)
    expect(h.children).toHaveLength(0)
    expect(await started).toMatchObject({ reason: "stopped" })
  })

  it("rejects an overlapping start before either call can allocate a child", async () => {
    let allocate!: (port: number) => void
    const port = new Promise<number>((resolve) => { allocate = resolve })
    const h = harness({ allocatePort: () => port })
    let secondError: unknown
    const first = h.tunnel.start().catch(() => {})
    const second = h.tunnel.start().catch((error) => { secondError = error })
    allocate(50123)
    h.probe.up = true
    await vi.advanceTimersByTimeAsync(150)
    expect(secondError).toBeInstanceOf(Error)
    expect(h.children).toHaveLength(1)
    await first
    await second
    await h.tunnel.stop()
  })

  it("settles a pending probe on stop and ignores its late positive answer", async () => {
    let finishProbe!: (up: boolean) => void
    const h = harness({ probeLocalPort: () => new Promise((resolve) => { finishProbe = resolve }) })
    const rejected = expect(h.tunnel.start()).rejects.toMatchObject({ reason: "stopped" })
    await vi.advanceTimersByTimeAsync(150)
    await h.tunnel.stop()
    await rejected
    finishProbe(true)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(h.children).toHaveLength(1)
    expect(h.tunnel.getState()).toEqual({ status: "stopped" })
  })

  it("finishes stop when a pending spawn fails without an OS process or exit event", async () => {
    const h = harness()
    const started = h.tunnel.start().catch((error) => error)
    await vi.advanceTimersByTimeAsync(10)
    const child = h.children[0]!
    child.pid = undefined
    child.holdTerm = true
    let finished = false
    const stopped = h.tunnel.stop().then(() => { finished = true })
    child.emit("error", Object.assign(new Error("spawn ssh ENOENT"), { code: "ENOENT" }))
    await vi.advanceTimersByTimeAsync(10)
    expect(finished).toBe(true)
    await stopped
    expect(await started).toMatchObject({ reason: "stopped" })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(h.children).toHaveLength(1)
    expect(h.tunnel.getState()).toEqual({ status: "stopped" })
  })

  it("does not spawn when a starting-state listener stops the tunnel synchronously", async () => {
    let stopped: Promise<void> | undefined
    const h = harness({ onStateChange: (state) => {
      if (state.status === "starting") stopped = h.tunnel.stop()
    } })
    const started = h.tunnel.start().catch((error) => error)
    await vi.advanceTimersByTimeAsync(150)
    expect(h.children).toHaveLength(0)
    await stopped
    expect(await started).toMatchObject({ reason: "stopped" })
    expect(h.tunnel.getState()).toEqual({ status: "stopped" })
  })
})

describe("expandHomePath", () => {
  it("expands a leading ~ to the given home and leaves other paths alone", async () => {
    const { expandHomePath } = await import("../tunnel")
    expect(expandHomePath("~/.ssh/key", "/Users/owner")).toBe("/Users/owner/.ssh/key")
    expect(expandHomePath("~", "/Users/owner")).toBe("/Users/owner")
    expect(expandHomePath("/abs/key", "/Users/owner")).toBe("/abs/key")
    expect(expandHomePath("~other/key", "/Users/owner")).toBe("~other/key")
    expect(expandHomePath(undefined, "/Users/owner")).toBeUndefined()
  })
})
