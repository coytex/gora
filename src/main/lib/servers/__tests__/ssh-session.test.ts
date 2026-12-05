import { EventEmitter } from "node:events"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { PassThrough } from "node:stream"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { identityPath } from "../ssh-args"
import { SshSession, SshSessionError } from "../ssh-session"
import type { ConnectionTarget } from "../types"

const KEY_LINE = "host ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIPlaceholderPlaceholderPlaceholder12345"
const SECRET = "-----BEGIN OPENSSH PRIVATE KEY-----\nSECRETBODY\n-----END OPENSSH PRIVATE KEY-----\n"

class Child extends EventEmitter {
  stdout = new PassThrough()
  stderr = new PassThrough()
  pid = 100
  exitCode: number | null = null
  signalCode: string | null = null
  kill = (sig?: string) => {
    this.signalCode = sig ?? "SIGTERM"
    queueMicrotask(() => { this.emit("exit", null, this.signalCode); this.emit("close", null, this.signalCode) })
    return true
  }
  exit(code: number, stderr = "") {
    if (stderr) this.stderr.write(stderr)
    this.exitCode = code
    setImmediate(() => { this.emit("exit", code, null); this.emit("close", code, null) })
  }
}

interface Harness {
  calls: Array<{ args: string[]; child: Child; env: any }>
  masters: Child[]
  checkOk: boolean
  masterBehavior: (child: Child) => void
  identitySeen: string | null
  spawn: (cmd: string, args: string[], opts: any) => Child
}

function harness(dataDir: string, serverId: string): Harness {
  const h: Harness = {
    calls: [], masters: [], checkOk: true, identitySeen: null,
    masterBehavior: () => {},
    spawn(cmd, args, opts) {
      const child = new Child()
      h.calls.push({ args, child, env: opts.env })
      if (args.includes("-M")) {
        h.masters.push(child)
        try { h.identitySeen = readFileSync(identityPath(dataDir, serverId), "utf8") } catch { h.identitySeen = null }
        h.masterBehavior(child)
      } else if (args.includes("-O")) {
        child.exit(h.checkOk ? 0 : 255)
      } else {
        child.exit(0)
      }
      return child
    },
  }
  return h
}

const target = (over: Partial<ConnectionTarget> = {}): ConnectionTarget => ({
  serverId: "s1", host: "10.0.0.5", sshPort: 22, username: "ops", hostKeys: KEY_LINE, via: null, ...over,
})

describe("SshSession", () => {
  let dataDir: string
  beforeEach(() => { dataDir = mkdtempSync(join(tmpdir(), "gora-ssh-")) })
  afterEach(() => { rmSync(dataDir, { recursive: true, force: true }) })

  const make = (h: Harness, over: Record<string, unknown> = {}, t = target()) =>
    new SshSession({
      target: t, dataDir, readPrivateKey: async () => SECRET, spawn: h.spawn as never,
      checkIntervalMs: 5, upTimeoutMs: 500, initialBackoffMs: 10, maxBackoffMs: 20, ...over,
    })

  it("comes up, writes a 0600 identity only for the auth window, never puts the key in argv", async () => {
    const h = harness(dataDir, "s1")
    const s = make(h)
    await s.ensureUp()
    expect(s.currentState.status).toBe("up")
    expect(h.identitySeen).toBe(SECRET)
    await new Promise((r) => setTimeout(r, 20))
    expect(existsSync(identityPath(dataDir, "s1"))).toBe(false)
    expect(JSON.stringify(h.calls.map((c) => c.args))).not.toContain("SECRETBODY")
    expect(h.calls[0].args).toContain("StrictHostKeyChecking=yes")
    expect(Object.keys(h.calls[0].env).sort()).toEqual(expect.arrayContaining(["HOME", "PATH", "LANG"]))
    await s.stop()
  })

  it("refuses to connect while the host key is unpinned (no spawn)", async () => {
    const h = harness(dataDir, "s1")
    const s = make(h, {}, target({ hostKeys: null }))
    await expect(s.ensureUp()).rejects.toMatchObject({ reason: "host-key-unpinned", serverStatus: "host-key-unpinned" })
    expect(h.calls).toHaveLength(0)
  })

  it("reports secret-unavailable when the vault has no key", async () => {
    const h = harness(dataDir, "s1")
    const s = make(h, { readPrivateKey: async () => null })
    await expect(s.ensureUp()).rejects.toMatchObject({ serverStatus: "secret-unavailable" })
    expect(h.calls).toHaveLength(0)
  })

  it("maps auth failure and removes the identity file", async () => {
    const h = harness(dataDir, "s1")
    h.checkOk = false
    h.masterBehavior = (c) => c.exit(255, "ops@10.0.0.5: Permission denied (publickey).\n")
    const s = make(h)
    const err = await s.ensureUp().catch((e) => e)
    expect(err).toBeInstanceOf(SshSessionError)
    expect(err.serverStatus).toBe("auth-failed")
    expect(s.currentState).toMatchObject({ status: "failed", reason: "auth-failed" })
    expect(existsSync(identityPath(dataDir, "s1"))).toBe(false)
  })

  it("maps a changed host key to host-key-changed", async () => {
    const h = harness(dataDir, "s1")
    h.checkOk = false
    h.masterBehavior = (c) => c.exit(255, "WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!\nHost key verification failed.\n")
    const err = await make(h).ensureUp().catch((e) => e)
    expect(err.serverStatus).toBe("host-key-changed")
  })

  it("times out when the master never answers", async () => {
    const h = harness(dataDir, "s1")
    h.checkOk = false
    const s = make(h, { upTimeoutMs: 30 })
    const err = await s.ensureUp().catch((e) => e)
    expect(err.reason).toBe("timeout")
    expect(err.serverStatus).toBe("unreachable")
    await s.stop()
  })

  it("reconnects with backoff after a transient drop while there is demand", async () => {
    const h = harness(dataDir, "s1")
    const s = make(h)
    let release!: () => void
    const held = s.use(() => new Promise<void>((r) => { release = r }))
    await new Promise((r) => setTimeout(r, 30))
    expect(s.currentState.status).toBe("up")
    h.masters[0].exit(255, "Connection reset by peer\n")
    await new Promise((r) => setTimeout(r, 80))
    expect(h.masters.length).toBeGreaterThanOrEqual(2)
    expect(s.currentState.status).toBe("up")
    release()
    await held
    await s.stop()
  })

  it("goes stopped (no reconnect) when the master drops with no demand", async () => {
    const h = harness(dataDir, "s1")
    const s = make(h)
    await s.ensureUp()
    h.masters[0].exit(255, "Connection reset by peer\n")
    await new Promise((r) => setTimeout(r, 40))
    expect(s.currentState.status).toBe("stopped")
    expect(h.masters).toHaveLength(1)
    await s.ensureUp()
    expect(h.masters).toHaveLength(2)
    await s.stop()
  })

  it("closes an idle master", async () => {
    const h = harness(dataDir, "s1")
    const s = make(h, { idleMs: 20 })
    await s.use(async () => undefined)
    await new Promise((r) => setTimeout(r, 60))
    expect(s.currentState.status).toBe("idle")
  })

  it("opens and cancels forwards via -O", async () => {
    const h = harness(dataDir, "s1")
    const s = make(h, { allocatePort: async () => 5911, idleMs: 20 })
    const fwd = await s.forward({ host: "127.0.0.1", port: 5900 })
    expect(fwd.localPort).toBe(5911)
    expect(h.calls.some((c) => c.args.includes("forward") && c.args.includes("127.0.0.1:5911:127.0.0.1:5900"))).toBe(true)
    await new Promise((r) => setTimeout(r, 50))
    expect(s.currentState.status).toBe("up") // forward keeps the master alive past idleMs
    await fwd.release()
    expect(h.calls.some((c) => c.args.includes("cancel"))).toBe(true)
    await s.stop()
  })

  it("routes a via session through the jump host master and holds it", async () => {
    const h = harness(dataDir, "via1")
    const viaT = target({ serverId: "via1", host: "1.2.3.4", username: "gora-ops" })
    const via = make(h, { idleMs: 10 }, viaT)
    const child = make(h, { via }, target({ serverId: "vm1", host: "192.168.122.9", via: viaT }))
    await child.ensureUp()
    const master = h.calls.filter((c) => c.args.includes("-M"))
    expect(master).toHaveLength(2)
    expect(master[1].args.some((a) => a.startsWith("ProxyCommand=ssh -S "))).toBe(true)
    await new Promise((r) => setTimeout(r, 40))
    expect(via.currentState.status).toBe("up") // held while the child lives
    await child.stop()
    await via.stop()
  })
})
