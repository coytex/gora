/**
 * Wake from sleep: ssh notices a session that died while the Mac slept only
 * through its keep-alives (10 s x 3), so every wake cost ~30 s offline. On
 * wake the connection asks the server through the forward at once and
 * replaces a silent ssh immediately; while asleep a dropped forward does not
 * respawn ssh every backoff step. ssh is an injected `spawn`, the server a
 * fake `fetch`; nothing real is started.
 */
import { EventEmitter } from "node:events"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import { SERVER_PROTOCOL_VERSION } from "../../../shared/server-protocol"
import { createTestRuntime } from "../../runtime/testing"
import { ServerConnection } from "../connection"
import { SshTunnel, TUNNEL_SLEEP_RETRY_MS, TUNNEL_VISIBLE_MAX_BACKOFF_MS, type SpawnLike, type SshTunnelOptions } from "../tunnel"
import { answerTrpc } from "./trpc-fake-fetch"

class FakeChild extends EventEmitter {
  stderr = new EventEmitter()
  pid: number | undefined = 4242
  exitCode: number | null = null
  signalCode: string | null = null
  signals: string[] = []
  kill(signal: string = "SIGTERM"): boolean {
    this.signals.push(signal)
    this.exit(null, signal)
    return true
  }
  exit(code: number | null, signal: string | null = null): void {
    if (this.exitCode !== null || this.signalCode !== null) return
    this.exitCode = code
    this.signalCode = signal
    this.emit("exit", code, signal)
  }
}

function fakeSsh() {
  const children: FakeChild[] = []
  const spawn = vi.fn(() => {
    const child = new FakeChild()
    children.push(child)
    return child as unknown as ReturnType<SpawnLike>
  }) as unknown as SpawnLike & ReturnType<typeof vi.fn>
  return { children, spawn }
}

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  vi.useRealTimers()
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

describe("ssh tunnel: sleep, wake and replace", () => {
  function upTunnel() {
    vi.useFakeTimers()
    const ssh = fakeSsh()
    const tunnel = new SshTunnel({
      host: "gora.example", home: "/Users/owner", spawn: ssh.spawn,
      allocatePort: async () => 50123, probeLocalPort: async () => true, log: () => {},
    })
    return { ...ssh, tunnel }
  }

  it("replace() kills an up ssh and spawns the next one at once, without the backoff", async () => {
    const h = upTunnel()
    const started = h.tunnel.start()
    await vi.advanceTimersByTimeAsync(150)
    await started
    expect(h.tunnel.getState().status).toBe("up")

    h.tunnel.replace("no answer through the forward after wake")
    expect(h.children[0]!.signals).toEqual(["SIGTERM"])
    expect(h.tunnel.getState()).toMatchObject({ status: "reconnecting", delayMs: 0 })
    await vi.advanceTimersByTimeAsync(0)
    expect(h.spawn).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(150)
    expect(h.tunnel.getState().status).toBe("up")

    // An ordinary drop afterwards still backs off.
    h.children[1]!.exit(255)
    expect(h.tunnel.getState()).toMatchObject({ status: "reconnecting", delayMs: 1_000 })
  })

  it("caps the reconnect backoff at 10 s while a window is visible, and 30 s otherwise", async () => {
    for (const [visible, expected] of [
      [true, [1_000, 2_000, 4_000, 8_000, 10_000, 10_000]],
      [false, [1_000, 2_000, 4_000, 8_000, 16_000, 30_000]],
    ] as const) {
      const h = upTunnel()
      h.tunnel.setVisible(visible)
      const started = h.tunnel.start()
      await vi.advanceTimersByTimeAsync(150)
      await started
      const delays: number[] = []
      for (let i = 0; i < expected.length; i += 1) {
        h.children[i]!.exit(255)
        const state = h.tunnel.getState()
        if (state.status !== "reconnecting") throw new Error("expected reconnecting")
        delays.push(state.delayMs)
        await vi.advanceTimersByTimeAsync(state.delayMs + 150)
      }
      expect(delays).toEqual(expected)
      await h.tunnel.stop()
      vi.useRealTimers()
    }
  })

  it("setVisible(true) shortens a long reconnect wait that is already running", async () => {
    vi.useFakeTimers()
    const ssh = fakeSsh()
    const tunnel = new SshTunnel({
      host: "gora.example", home: "/Users/owner", spawn: ssh.spawn, initialBackoffMs: 30_000, maxBackoffMs: 30_000,
      allocatePort: async () => 50123, probeLocalPort: async () => true, log: () => {},
    })
    const started = tunnel.start()
    await vi.advanceTimersByTimeAsync(150)
    await started
    ssh.children[0]!.exit(255)
    expect(tunnel.getState()).toMatchObject({ status: "reconnecting", delayMs: 30_000 })
    await vi.advanceTimersByTimeAsync(5_000)
    tunnel.setVisible(true)
    await vi.advanceTimersByTimeAsync(TUNNEL_VISIBLE_MAX_BACKOFF_MS - 1)
    expect(ssh.spawn).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(2)
    expect(ssh.spawn).toHaveBeenCalledTimes(2)
    await tunnel.stop()
  })

  it("replace() leaves a tunnel alone that is not up", async () => {
    const h = upTunnel()
    const started = h.tunnel.start()
    await vi.advanceTimersByTimeAsync(150)
    await started
    h.children[0]!.exit(255)
    expect(h.tunnel.getState().status).toBe("reconnecting")
    h.tunnel.replace("anything")
    await vi.advanceTimersByTimeAsync(999)
    expect(h.spawn).toHaveBeenCalledTimes(1)
  })

  it("does not respawn ssh every backoff step while the Mac sleeps; wake() reconnects at once", async () => {
    const h = upTunnel()
    const started = h.tunnel.start()
    await vi.advanceTimersByTimeAsync(150)
    await started

    h.tunnel.sleep()
    h.children[0]!.exit(255) // keep-alives gave up during a dark wake
    expect(h.tunnel.getState()).toMatchObject({ status: "reconnecting", delayMs: TUNNEL_SLEEP_RETRY_MS })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(h.spawn).toHaveBeenCalledTimes(1)

    h.tunnel.wake()
    expect(h.spawn).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(150)
    expect(h.tunnel.getState().status).toBe("up")
    // Awake again: an ordinary drop is back on the 1 s backoff.
    h.children[1]!.exit(255)
    expect(h.tunnel.getState()).toMatchObject({ status: "reconnecting", delayMs: 1_000 })
  })
})

describe("server connection: wake()", () => {
  const TOKEN = "device-token-wake-SECRET"
  const SERVER = { serverId: "srv-fake", profileId: "prof-fake", protocolVersion: SERVER_PROTOCOL_VERSION, leaseEpoch: 3 }

  function fakeServer() {
    let mode: "up" | "silent" | "refused" = "up"
    const json = (status: number, body: unknown) =>
      new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url)
      if (mode === "silent") {
        // A dead ssh session: the local forward accepts, nothing ever comes back.
        return new Promise<Response>((_resolve, reject) => {
          const signal = init?.signal
          if (!signal) return
          if (signal.aborted) reject(signal.reason)
          else signal.addEventListener("abort", () => reject(signal.reason), { once: true })
        })
      }
      if (mode === "refused") throw new TypeError("fetch failed", { cause: Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }) })
      if (url.pathname === "/bootstrap" && init?.method === "POST") return json(201, { deviceId: "dev-fake", token: TOKEN, ...SERVER })
      if (url.pathname === "/health") return json(200, SERVER)
      if (url.pathname.startsWith("/trpc/")) {
        // The tunnel's "up" probe and the start-up probe may share one (streamed jsonl) batch.
        return answerTrpc(input, init, { "runtime.whoami": () => ({ identity: { kind: "device", deviceId: "dev-fake" }, ...SERVER, transferId: null }) })
      }
      return json(404, { error: "not_found" })
    }
    return { fetchImpl, set: (value: typeof mode) => { mode = value } }
  }

  async function until(condition: () => boolean, timeoutMs = 3_000): Promise<void> {
    const deadline = Date.now() + timeoutMs
    while (!condition()) {
      if (Date.now() > deadline) throw new Error("condition not reached in time")
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
  }

  async function connectedThroughTunnel() {
    const profileRoot = mkdtempSync(join(tmpdir(), "gora-wake-"))
    cleanups.push(() => rmSync(profileRoot, { recursive: true, force: true }))
    const runtime = createTestRuntime({ profileRoot })
    const server = fakeServer()
    const ssh = fakeSsh()
    const createTunnel = (options: SshTunnelOptions) =>
      new SshTunnel({ ...options, spawn: ssh.spawn, allocatePort: async () => 50123, probeLocalPort: async () => true, log: () => {} })
    await new ServerConnection({ runtime, fetch: server.fetchImpl, createTunnel, log: () => {}, endpointFile: null })
      .connect({ sshHost: "gora.example", bootstrapCode: "CODE-1234", deviceLabel: "Test Mac" })
    const connection = new ServerConnection({
      runtime, fetch: server.fetchImpl, createTunnel, log: () => {}, endpointFile: null,
      wakeProbeTimeoutMs: 40, reconnectDelayMs: () => 20,
    })
    cleanups.push(() => connection.shutdown())
    await connection.start()
    await connection.whenStarted()
    expect(connection.getStatus()).toMatchObject({ kind: "server", status: "connected", tunnel: { status: "up" } })
    // The interactive connect used (and stopped) its own ssh; count from here.
    const before = ssh.children.length
    return { connection, server, ssh, spawnedSince: () => ssh.children.length - before, current: () => ssh.children[ssh.children.length - 1]! }
  }

  it("replaces a silent ssh right after wake instead of waiting for its keep-alives", async () => {
    const h = await connectedThroughTunnel()
    const asleepChild = h.current()
    h.connection.sleep()
    h.server.set("silent")

    const wokeAt = Date.now()
    await h.connection.wake()
    expect(asleepChild.signals).toEqual(["SIGTERM"])
    h.server.set("up")
    await until(() => h.spawnedSince() === 1 && h.connection.getStatus().status === "connected")
    expect(h.connection.getStatus().tunnel).toMatchObject({ status: "up" })
    // Probe timeout (40 ms) + respawn + up-probe (100 ms), nowhere near ssh's 30 s.
    expect(Date.now() - wokeAt).toBeLessThan(2_000)
  })

  it("keeps ssh when the server answers through the forward", async () => {
    const h = await connectedThroughTunnel()
    const child = h.current()
    h.connection.sleep()
    await h.connection.wake()
    expect(child.signals).toEqual([])
    expect(h.spawnedSince()).toBe(0)
    expect(h.connection.getStatus().status).toBe("connected")
  })

  it("keeps ssh when the forward works and only the server refuses", async () => {
    const h = await connectedThroughTunnel()
    const child = h.current()
    h.server.set("refused")
    await h.connection.wake()
    expect(child.signals).toEqual([])
    expect(h.connection.getStatus().status).toBe("offline")
    h.server.set("up")
    await until(() => h.connection.getStatus().status === "connected")
    expect(h.spawnedSince()).toBe(0)
  })

  it("answers resume and unlock-screen arriving together with one probe", async () => {
    const h = await connectedThroughTunnel()
    h.server.set("silent")
    const first = h.connection.wake()
    const second = h.connection.wake()
    expect(second).toBe(first)
    await first
    h.server.set("up")
    await until(() => h.connection.getStatus().status === "connected")
    expect(h.spawnedSince()).toBe(1)
  })
})

describe("server connection: network change, focus and stalled calls", () => {
  // Reuses the harness of the wake() suite above through a second describe with its own copy of the fakes.
  const TOKEN = "device-token-refresh-SECRET"
  const SERVER = { serverId: "srv-fake", profileId: "prof-fake", protocolVersion: SERVER_PROTOCOL_VERSION, leaseEpoch: 3 }

  function fakeServer() {
    let silent = false
    const json = (status: number, body: unknown) =>
      new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url)
      if (silent) {
        return new Promise<Response>((_resolve, reject) => {
          const signal = init?.signal
          if (!signal) return
          if (signal.aborted) reject(signal.reason)
          else signal.addEventListener("abort", () => reject(signal.reason), { once: true })
        })
      }
      if (url.pathname === "/bootstrap" && init?.method === "POST") return json(201, { deviceId: "dev-fake", token: TOKEN, ...SERVER })
      if (url.pathname === "/health") return json(200, SERVER)
      if (url.pathname.startsWith("/trpc/")) {
        return answerTrpc(input, init, { "runtime.whoami": () => ({ identity: { kind: "device", deviceId: "dev-fake" }, ...SERVER, transferId: null }) })
      }
      return json(404, { error: "not_found" })
    }
    return { fetchImpl, setSilent: (value: boolean) => { silent = value } }
  }

  async function until(condition: () => boolean, timeoutMs = 3_000): Promise<void> {
    const deadline = Date.now() + timeoutMs
    while (!condition()) {
      if (Date.now() > deadline) throw new Error("condition not reached in time")
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
  }

  async function connected() {
    const profileRoot = mkdtempSync(join(tmpdir(), "gora-refresh-"))
    cleanups.push(() => rmSync(profileRoot, { recursive: true, force: true }))
    const runtime = createTestRuntime({ profileRoot })
    const server = fakeServer()
    const ssh = fakeSsh()
    const createTunnel = (options: SshTunnelOptions) =>
      new SshTunnel({ ...options, spawn: ssh.spawn, allocatePort: async () => 50123, probeLocalPort: async () => true, log: () => {} })
    await new ServerConnection({ runtime, fetch: server.fetchImpl, createTunnel, log: () => {}, endpointFile: null })
      .connect({ sshHost: "gora.example", bootstrapCode: "CODE-1234", deviceLabel: "Test Mac" })
    const connection = new ServerConnection({
      runtime, fetch: server.fetchImpl, createTunnel, log: () => {}, endpointFile: null,
      wakeProbeTimeoutMs: 40, reconnectDelayMs: () => 20, callStallMs: 30,
    })
    cleanups.push(() => connection.shutdown())
    await connection.start()
    await connection.whenStarted()
    expect(connection.getStatus()).toMatchObject({ status: "connected", tunnel: { status: "up" } })
    const before = ssh.children.length
    return { connection, server, ssh, spawnedSince: () => ssh.children.length - before, current: () => ssh.children[ssh.children.length - 1]! }
  }

  it("a network change replaces a silent ssh at once", async () => {
    const h = await connected()
    const dead = h.current()
    h.server.setSilent(true)
    await h.connection.refresh("network")
    expect(dead.signals).toEqual(["SIGTERM"])
    h.server.setSilent(false)
    await until(() => h.spawnedSince() === 1 && h.connection.getStatus().status === "connected")
  })

  it("focus re-checks a healthy link at most once per interval, a network change always", async () => {
    const h = await connected()
    const child = h.current()
    await h.connection.refresh("focus") // first check: link is fine
    h.server.setSilent(true)
    await h.connection.refresh("focus") // throttled: no probe, ssh untouched
    expect(child.signals).toEqual([])
    await h.connection.refresh("network") // not throttled
    expect(child.signals).toEqual(["SIGTERM"])
    h.server.setSilent(false)
    await until(() => h.connection.getStatus().status === "connected")
  })

  it("a light call that stalls makes the connection check the forward and replace a dead ssh", async () => {
    const h = await connected()
    const dead = h.current()
    h.server.setSilent(true)
    const pending = h.connection.getClient()!.query("projects.list").catch(() => undefined)
    await until(() => dead.signals.length === 1)
    h.server.setSilent(false)
    await until(() => h.spawnedSince() === 1 && h.connection.getStatus().status === "connected")
    void pending
  })

  it("does not replace ssh while a heavy call is in flight, even when /health is silent", async () => {
    const h = await connected()
    const child = h.current()
    h.server.setSilent(true)
    const client = h.connection.getClient()!
    const heavy = client.query("chats.getSubChat", { id: "big" }).catch(() => undefined)
    const light = client.query("projects.list").catch(() => undefined)
    expect(client.activeLongCalls?.()).toBe(1)
    await new Promise((resolve) => setTimeout(resolve, 400)) // stall (30 ms) + several probe windows (80 ms)
    expect(child.signals).toEqual([])
    expect(h.spawnedSince()).toBe(0)
    void heavy
    void light
  })

  it("a single slow /health answer is not a dead forward: ssh is replaced only when every probe stays silent", async () => {
    const h = await connected()
    const child = h.current()
    h.server.setSilent(true)
    setTimeout(() => h.server.setSilent(false), 60) // the first probe (80 ms) hangs, the second one is answered
    const pending = h.connection.getClient()!.query("projects.list").catch(() => undefined)
    await new Promise((resolve) => setTimeout(resolve, 400))
    expect(child.signals).toEqual([])
    expect(h.spawnedSince()).toBe(0)
    void pending
  })

  it("counts heavy calls only while they run", async () => {
    const h = await connected()
    const client = h.connection.getClient()!
    expect(client.activeLongCalls?.()).toBe(0)
    h.server.setSilent(true)
    const heavy = client.query("chats.getSubChat", { id: "big" }).catch(() => undefined)
    expect(client.activeLongCalls?.()).toBe(1)
    h.server.setSilent(false)
    await heavy
    expect(client.activeLongCalls?.()).toBe(0)
  })
})
