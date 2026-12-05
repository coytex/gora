import { EventEmitter } from "node:events"
import { mkdtemp, mkdir, realpath, rm, symlink, unlink } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { PassThrough } from "node:stream"
import { afterEach, describe, expect, it, vi } from "vitest"
import { canonicalJson, RejectionCode, type CommandEnvelope, type Grant } from "../../../../shared/executor-protocol"
import { LocalExecutorAuditLog, type ExecutorAuditInput } from "../audit"
import type { EffectiveScope } from "../delegation"
import { GrantStore, type OwnedWorkStopReport } from "../grant-store"
import { TerminalCapability, type TerminalChild, type TerminalEvent, type TerminalProcessInfo, type TerminalSpawnOptions } from "../capabilities/terminal"

const token = (n = 1) => Buffer.alloc(16, n).toString("base64url")
const id = (prefix: string, n = 1) => `${prefix}-${token(n)}`
const scope: EffectiveScope = { scopes: ["terminal"] }
const resources: Array<() => Promise<unknown>> = []

function fixture(overrides: Partial<Grant> = {}) {
  let now = 1_000_000
  const reports: OwnedWorkStopReport[] = []
  const store = new GrantStore({
    autoStartTimers: false,
    clock: { wallNow: () => now, monotonicNow: () => BigInt(now) * 1_000_000n },
    onCleanup: (report) => { reports.push(report) },
  })
  const grant: Grant = {
    version: 1, kind: "grant", grantId: id("grt"), requestId: id("req"), requestHash: "1".repeat(64),
    serverId: "server", deviceId: "mac", profileId: "profile", ownerId: "owner", taskId: "task", runId: "run", chatId: "chat",
    lineageRoot: ["root"], scopes: ["terminal"], approvalId: id("apr"), approvalKind: "in-app+native",
    issuedAt: now, deadlineAt: now + 900_000, durationMs: 900_000, endsWithTask: true,
    nonce: token(), alg: "Ed25519", kid: "mac", signature: Buffer.alloc(64).toString("base64url"), ...overrides,
  }
  store.approve(grant, token())
  resources.push(async () => { store.close(); await store.whenIdle() })
  return {
    store, reports,
    expire() { now += 900_001; store.tick() },
    command(n = 1, override: Partial<CommandEnvelope> = {}): CommandEnvelope {
      return { version: 1, kind: "cmd", commandId: id("cmd", n), sessionId: token(), sequence: n,
        issuedAt: now, expiresAt: now + 60_000, grantId: grant.grantId, agentPath: ["root"],
        taskId: "task", runId: "run", scope: "terminal", op: "terminal.spawn", args: { argv: ["/bin/sh"] },
        ...override } as CommandEnvelope
    },
  }
}

class FakeChild extends EventEmitter {
  pid = 12345
  stdin = new PassThrough()
  stdout = new PassThrough()
  stderr = new PassThrough()
  exit(code = 0) { this.emit("exit", code, null); this.emit("close", code, null) }
}

async function temporaryDirectory() {
  const path = await realpath(await mkdtemp(join(tmpdir(), "gora-terminal-")))
  resources.push(() => rm(path, { recursive: true, force: true }))
  return path
}

async function fake(options: { survives?: boolean; escaped?: boolean } = {}) {
  const f = fixture()
  const cwd = await temporaryDirectory()
  const child = new FakeChild()
  const calls: Array<unknown> = []
  let table: TerminalProcessInfo[] = [{ pid: child.pid, ppid: process.pid, pgid: child.pid, name: "sh" }]
  const events: TerminalEvent[] = []
  const audit: ExecutorAuditInput[] = []
  const capability = new TerminalCapability({
    grantStore: f.store, homeDirectory: cwd, cwdRoots: [cwd], onEvent: (event) => { events.push(event) },
    audit: { record: async (input) => { audit.push(input); return {} as never } },
    spawn: (program, args, spawnOptions) => { calls.push({ program, args, options: spawnOptions }); return child as TerminalChild },
    listProcesses: async () => table,
    kill: (pid, signal) => {
      calls.push([pid, signal])
      if (signal === "SIGKILL" && !options.survives) { table = table.filter(p => p.pgid !== child.pid); child.exit(137) }
    },
    sleep: async (ms) => { calls.push(ms) },
  })
  resources.push(async () => { f.store.revoke(id("grt")); await f.store.whenIdle() })
  return { ...f, capability, child, calls, events, audit, cwd, setTable(value: TerminalProcessInfo[]) { table = value } }
}

afterEach(async () => {
  for (const cleanup of resources.splice(0).reverse()) await cleanup()
  vi.useRealTimers()
})

// sudo at /usr/bin/sudo and real process groups: the executor only runs on the Mac.
const onMac = process.platform === "darwin"

describe("Mac executor terminal", () => {
  it("streams JSON-safe output to the channel while preserving raw constructor events", async () => {
    const f = await fake()
    const emitted: unknown[] = []
    const controller = new AbortController()
    await f.capability.execute(f.command(), scope, { signal: controller.signal, emit: data => { emitted.push(data) } })
    const bytes = Buffer.concat([Buffer.from([0, 255, 128]), Buffer.from("PRIVATE_STREAM_BYTES")])
    f.child.stdout.write(bytes)
    expect(emitted).toEqual([{
      type: "output", stream: "stdout", data: bytes.toString("base64url"), encoding: "base64url",
      commandId: id("cmd"), grantId: id("grt"),
    }])
    expect(() => canonicalJson(emitted[0])).not.toThrow()
    const raw = f.events.find(event => event.type === "output")
    expect(raw).toMatchObject({ type: "output", stream: "stdout", data: bytes })
    if (raw?.type === "output") expect(raw.data).toBeInstanceOf(Uint8Array)
    expect(JSON.stringify(f.audit)).not.toContain("PRIVATE_STREAM_BYTES")
    expect(JSON.stringify(f.audit)).not.toContain(bytes.toString("base64url"))
  })

  it("isolates channel output observer errors from process ownership and raw events", async () => {
    const f = await fake()
    const emit = vi.fn(() => { throw new Error("channel observer failed") })
    await f.capability.execute(f.command(), scope, { signal: new AbortController().signal, emit })
    expect(() => f.child.stdout.write("hello")).not.toThrow()
    expect(emit).toHaveBeenCalledTimes(1)
    expect(f.events).toContainEqual(expect.objectContaining({ type: "output", data: Buffer.from("hello") }))
    expect(f.calls).toHaveLength(1)
    expect(f.store.getStatus(id("grt")).ok).toBe(true)
  })

  it("refuses an already cancelled channel command before spawning", async () => {
    const f = await fake()
    const controller = new AbortController()
    controller.abort()
    expect(await f.capability.execute(f.command(), scope, { signal: controller.signal })).toMatchObject({ ok: false, code: "GRANT_REVOKED" })
    expect(f.calls).toEqual([])
    expect(f.store.getStatus(id("grt")).ok).toBe(true)
  })

  it("cancels only the running command's process group on channel abort and removes its listener", async () => {
    const f = await fake()
    const controller = new AbortController()
    const remove = vi.spyOn(controller.signal, "removeEventListener")
    const started = await f.capability.execute(f.command(), scope, { signal: controller.signal })
    if (!started.ok || !started.completion) throw new Error("Missing terminal completion")
    controller.abort()
    await new Promise(resolve => setImmediate(resolve))
    expect(f.calls).toContainEqual([-12345, "SIGTERM"])
    expect(await started.completion).toMatchObject({ outcome: "cancelled" })
    expect(f.calls).toContainEqual([-12345, "SIGKILL"])
    expect(f.store.getStatus(id("grt")).ok).toBe(true)
    expect(f.store.get(id("grt"))?.ownedWorkCount).toBe(0)
    expect(remove).toHaveBeenCalledWith("abort", expect.any(Function))
  })

  it("does not spawn when channel cancellation occurs during async preflight", async () => {
    const f = fixture()
    const cwd = await temporaryDirectory()
    let release!: (path: string) => void
    const gate = new Promise<string>(resolve => { release = resolve })
    const spawn = vi.fn(() => new FakeChild() as TerminalChild)
    const capability = new TerminalCapability({ grantStore: f.store, homeDirectory: cwd, audit: { record: async () => ({} as never) }, spawn, realpath: async () => gate,
      kill: () => undefined, listProcesses: async () => [], sleep: async () => undefined })
    const controller = new AbortController()
    const pending = capability.execute(f.command(), scope, { signal: controller.signal })
    controller.abort()
    release(cwd)
    expect(await pending).toMatchObject({ ok: false, code: "GRANT_REVOKED" })
    expect(spawn).not.toHaveBeenCalled()
    expect(f.store.getStatus(id("grt")).ok).toBe(true)
  })

  it("cancels queued stdin without stopping the referenced running command", async () => {
    const f = await fake()
    await f.capability.execute(f.command(), scope)
    const input: string[] = []
    f.child.stdin.on("data", chunk => { input.push(String(chunk)) })
    const controller = new AbortController()
    const pending = f.capability.execute(f.command(2, { op: "terminal.stdin", args: { commandId: id("cmd"), data: "echo safe\n" } }), scope, { signal: controller.signal })
    controller.abort()
    expect(await pending).toMatchObject({ ok: false, code: "GRANT_REVOKED" })
    expect(input).toEqual([])
    expect(f.calls).toHaveLength(1)
    expect(f.store.get(id("grt"))?.ownedWorkCount).toBe(1)
  })

  it("runs a locally fixed install command under install authority with closed stdin and private output", async () => {
    const install = { kind: "brew-cask" as const, identifier: "reviewed", displayName: "Reviewed", source: "homebrew/cask", expectedTeamId: "REVIEWED123", expectedSha256: "1".repeat(64) }
    const f = fixture({ scopes: ["install.typed"], install, approvalKind: "in-app" })
    const child = new FakeChild()
    const spawn = vi.fn(() => child as TerminalChild)
    const output: unknown[] = []
    const events: TerminalEvent[] = []
    const audit: ExecutorAuditInput[] = []
    const capability = new TerminalCapability({ grantStore: f.store, homeDirectory: "/virtual", cwdRoots: ["/virtual"], path: ["/virtual/bin"],
      realpath: async path => path, access: async () => undefined, spawn, onEvent: event => { events.push(event) },
      audit: { record: async record => { audit.push(record); return {} as never } }, listProcesses: async () => [], kill: () => undefined, sleep: async () => undefined })
    const command = f.command(1, { scope: "install.typed", op: "install.run", args: {} })
    const started = await capability.runFixedInstall(command, { scopes: ["install.typed"], install }, {
      argv: ["/virtual/bin/brew", "install", "--cask", "/virtual/reviewed.rb"], cwd: "/virtual", env: { HOMEBREW_NO_AUTO_UPDATE: "1" },
      onOutput: (stream, data) => { output.push([stream, Buffer.from(data).toString()]) },
    })
    expect(started).toMatchObject({ ok: true, pgid: child.pid })
    expect(child.stdin.writableEnded).toBe(true)
    expect(spawn.mock.calls[0]).toMatchObject(["/virtual/bin/brew", ["install", "--cask", "/virtual/reviewed.rb"], { shell: false, detached: true, env: { HOMEBREW_NO_AUTO_UPDATE: "1", SUDO_ASKPASS: "/usr/bin/false" } }])
    child.stdout.write("private manifest bytes")
    child.exit()
    if (started.ok) expect(await started.completion).toMatchObject({ outcome: "success" })
    expect(output).toEqual([["stdout", "private manifest bytes"]])
    expect(events).toEqual([])
    expect(audit.some(record => record.event === "cmd.completed")).toBe(false)
    expect(JSON.stringify(audit)).not.toContain("private manifest bytes")
  })

  it("rejects fixed installs with wire arguments, mismatched reviewed identity, unsafe environment, or relative executable", async () => {
    const install = { kind: "pkg" as const, identifier: "reviewed", displayName: "Reviewed", source: "https://example.test/reviewed.pkg", expectedTeamId: "REVIEWED123", expectedSha256: "1".repeat(64) }
    const f = fixture({ scopes: ["install.typed"], install, approvalKind: "in-app" })
    const spawn = vi.fn()
    const capability = new TerminalCapability({ grantStore: f.store, homeDirectory: "/virtual", realpath: async path => path, access: async () => undefined, spawn, audit: { record: async () => ({} as never) } })
    const command = f.command(1, { scope: "install.typed", op: "install.run", args: {} })
    const fixed = { argv: ["/usr/sbin/installer", "-pkg", "/virtual/reviewed.pkg", "-target", "/"], cwd: "/virtual" }
    for (const [candidate, effective, local] of [
      [{ ...command, args: { argv: ["/bin/sh"] } }, { scopes: ["install.typed"], install }, fixed],
      [command, { scopes: ["install.typed"], install: { ...install, source: "https://evil.test/unreviewed.pkg" } }, fixed],
      [command, { scopes: ["install.typed"], install }, { ...fixed, env: { BASH_ENV: "/virtual/startup" } }],
      [command, { scopes: ["install.typed"], install }, { ...fixed, argv: ["installer"] }],
    ] as const) {
      expect(await capability.runFixedInstall(candidate as CommandEnvelope, effective as EffectiveScope, local)).toMatchObject({ ok: false })
    }
    expect(spawn).not.toHaveBeenCalled()
  })

  it("never starts a fixed install sudo command or its resolved alias", async () => {
    const install = { kind: "pkg" as const, identifier: "reviewed", displayName: "Reviewed", source: "https://example.test/reviewed.pkg" }
    const f = fixture({ scopes: ["install.typed"], install, approvalKind: "in-app" })
    const spawn = vi.fn()
    const capability = new TerminalCapability({ grantStore: f.store, homeDirectory: "/virtual", realpath: async path => path === "/virtual/admin" ? "/usr/bin/sudo" : path,
      access: async () => undefined, spawn, audit: { record: async () => ({} as never) } })
    for (const program of ["/usr/bin/sudo", "/virtual/admin"]) {
      expect(await capability.runFixedInstall(f.command(1, { scope: "install.typed", op: "install.run", args: {} }), { scopes: ["install.typed"], install }, { argv: [program, "-n", "true"], cwd: "/virtual" }))
        .toMatchObject({ ok: false, code: "ADMIN_REQUIRED" })
    }
    expect(spawn).not.toHaveBeenCalled()
  })

  it("owns fixed install preflight and refuses spawn after owner revocation", async () => {
    const install = { kind: "pkg" as const, identifier: "reviewed", displayName: "Reviewed", source: "https://example.test/reviewed.pkg" }
    const f = fixture({ scopes: ["install.typed"], install, approvalKind: "in-app" })
    let release!: (path: string) => void
    const gate = new Promise<string>(resolve => { release = resolve })
    const spawn = vi.fn()
    const capability = new TerminalCapability({ grantStore: f.store, homeDirectory: "/virtual", realpath: async () => gate, access: async () => undefined, spawn,
      audit: { record: async () => ({} as never) } })
    const running = capability.runFixedInstall(f.command(1, { scope: "install.typed", op: "install.run", args: {} }), { scopes: ["install.typed"], install }, { argv: ["/usr/sbin/installer"], cwd: "/virtual" })
    expect(f.store.peek(id("grt"))?.ownedWorkCount).toBe(1)
    f.store.revoke(id("grt"))
    release("/virtual")
    expect(await running).toMatchObject({ ok: false, code: "GRANT_REVOKED" })
    await f.store.whenIdle()
    expect(spawn).not.toHaveBeenCalled()
  })

  it("starts a detached group with a clean environment and refuses interactive execution", async () => {
    const f = await fake()
    const interactive = await f.capability.execute(f.command(1, { args: { argv: ["/bin/sh"], interactive: true } }), scope)
    expect(interactive).toMatchObject({ ok: false, code: "SCOPE_DENIED", unavailable: "interactive" })
    process.env.GORA_TEST_TOKEN = "private-env"
    process.env.BASH_ENV = "private-shell-rc"
    process.env.SSH_AUTH_SOCK = "private-agent"
    try {
      const started = await f.capability.execute(f.command(2), scope)
      expect(started).toMatchObject({ ok: true, pid: 12345, pgid: 12345 })
      const spawned = f.calls[0] as { options: TerminalSpawnOptions }
      expect(spawned.options).toMatchObject({ detached: true, stdio: ["pipe", "pipe", "pipe"], cwd: f.cwd })
      expect(spawned.options.env).toEqual({ HOME: f.cwd, PATH: `/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:/usr/local/sbin:/usr/bin:/bin:/usr/sbin:/sbin:/opt/local/bin:/opt/local/sbin:${f.cwd}/.local/bin:${f.cwd}/Library/Application Support/Gora/agent-tools/venv/bin`, LANG: "C", LC_ALL: "C", SUDO_ASKPASS: "/usr/bin/false", SSH_ASKPASS: "/usr/bin/false", GIT_TERMINAL_PROMPT: "0" })
    } finally { delete process.env.GORA_TEST_TOKEN; delete process.env.BASH_ENV; delete process.env.SSH_AUTH_SOCK }
  })

  it("uses exact group escalation and reports surviving escaped observed descendants", async () => {
    const f = await fake({ escaped: true })
    await f.capability.execute(f.command(), scope)
    f.setTable([{ pid: 12345, ppid: process.pid, pgid: 12345, name: "sh" }, { pid: 12346, ppid: 12345, pgid: 12346, name: "escaped-child" }])
    f.store.revoke(id("grt"))
    await f.store.whenIdle()
    expect(f.calls.slice(1)).toEqual([[-12345, "SIGTERM"], 2000, [-12345, "SIGKILL"], 500])
    expect(f.reports).toContainEqual(expect.objectContaining({ outcome: "UNCANCELLABLE", identity: "12346:escaped-child" }))
    expect(f.events).toContainEqual(expect.objectContaining({ type: "uncancellable", survivors: [{ pid: 12346, name: "escaped-child" }] }))
  })

  it("reports group members that survive SIGKILL", async () => {
    const f = await fake({ survives: true })
    await f.capability.execute(f.command(), scope)
    f.store.revoke(id("grt"))
    await f.store.whenIdle()
    expect(f.reports).toContainEqual(expect.objectContaining({ outcome: "UNCANCELLABLE", identity: "12345:sh" }))
  })

  it("keeps process-group ownership after the parent exits", async () => {
    const f = await fake()
    await f.capability.execute(f.command(), scope)
    f.setTable([{ pid: 12346, ppid: 1, pgid: 12345, name: "sleep" }])
    f.child.exit()
    await new Promise(resolve => setImmediate(resolve))
    expect(f.store.get(id("grt"))?.ownedWorkCount).toBe(1)
    f.store.revoke(id("grt"))
    await f.store.whenIdle()
    expect(f.calls).toContainEqual([-12345, "SIGKILL"])
  })

  it("registers ownership before async preflight and never spawns after revocation", async () => {
    const f = fixture()
    const cwd = await temporaryDirectory()
    let release!: (path: string) => void
    const gate = new Promise<string>(resolve => { release = resolve })
    const spawn = vi.fn()
    const capability = new TerminalCapability({ grantStore: f.store, homeDirectory: cwd, audit: { record: async () => ({} as never) }, spawn,
      realpath: async () => gate })
    const started = capability.execute(f.command(), scope)
    expect(f.store.peek(id("grt"))?.ownedWorkCount).toBe(1)
    f.store.revoke(id("grt"))
    release(cwd)
    expect(await started).toMatchObject({ ok: false, code: "GRANT_REVOKED" })
    await f.store.whenIdle()
    expect(spawn).not.toHaveBeenCalled()
  })

  it("cleans the group if a synchronous spawn hook revokes during spawn", async () => {
    const f = await fake()
    const child = new FakeChild()
    const signals: unknown[] = []
    const capability = new TerminalCapability({ grantStore: f.store, homeDirectory: f.cwd, audit: { record: async () => ({} as never) },
      spawn: () => { f.store.revoke(id("grt")); return child as TerminalChild },
      listProcesses: async () => [], kill: (pid, signal) => { signals.push([pid, signal]) }, sleep: async () => undefined })
    await capability.execute(f.command(), scope)
    await f.store.whenIdle()
    expect(signals).toEqual([[-12345, "SIGTERM"], [-12345, "SIGKILL"]])
  })

  it("refuses constrained scopes and cwd escapes through symlinks", async () => {
    const f = await fake()
    expect(await f.capability.execute(f.command(), { scopes: ["files.rw"] })).toMatchObject({ ok: false, code: "SCOPE_DENIED" })
    const outside = await temporaryDirectory()
    await symlink(outside, join(f.cwd, "escape"))
    expect(await f.capability.execute(f.command(2, { args: { argv: ["/bin/sh"], cwd: join(f.cwd, "escape") } }), scope)).toMatchObject({ ok: false, code: "PATH_OUTSIDE_ROOTS" })
    const narrow = join(f.cwd, "narrow")
    await mkdir(narrow)
    expect(await f.capability.execute(f.command(3), { scopes: ["terminal"], fileRoots: [{ path: narrow, mode: "rw" }] })).toMatchObject({ ok: false, code: "PATH_OUTSIDE_ROOTS" })
    expect(f.calls).toEqual([])
  })

  it.each([["/usr/bin/nohup", "true"], ["/bin/sh", "-c", "crontab -l"], ["/usr/bin/at", "now"], ["/usr/bin/batch"]])("rejects persistence argv %j before spawning", async (...argv) => {
    const f = await fake()
    expect(await f.capability.execute(f.command(1, { args: { argv } }), scope)).toMatchObject({ ok: false, code: "PERSISTENCE_REJECTED" })
    expect(f.calls).toEqual([])
    expect(f.audit.some(record => record.event === "policy.hit")).toBe(true)
    expect(JSON.stringify(f.audit)).not.toContain(argv.join(" "))
  })

  it("rejects a symlink alias to a persistence program after executable resolution", async () => {
    const f = await fake()
    await symlink("/usr/bin/nohup", join(f.cwd, "innocent"))
    expect(await f.capability.execute(f.command(1, { args: { argv: [join(f.cwd, "innocent"), "true"] } }), scope)).toMatchObject({ ok: false, code: "PERSISTENCE_REJECTED" })
    expect(f.calls).toEqual([])
  })

  it.runIf(onMac)("requests owner admin handoff for sudo and its executable aliases", async () => {
    const f = await fake()
    await symlink("/usr/bin/sudo", join(f.cwd, "admin-alias"))
    for (const program of ["/usr/bin/sudo", join(f.cwd, "admin-alias")]) {
      expect(await f.capability.execute(f.command(1, { args: { argv: [program, "-n", "true"] } }), scope)).toMatchObject({ ok: false, code: "ADMIN_REQUIRED" })
    }
    expect(f.calls).toEqual([])
  })

  it("re-resolves cwd before spawn and refuses a symlink rebound during executable lookup", async () => {
    const f = await fake()
    const outside = await temporaryDirectory()
    const alias = join(f.cwd, "cwd-alias")
    await symlink(f.cwd, alias)
    const spawn = vi.fn()
    const capability = new TerminalCapability({ grantStore: f.store, homeDirectory: f.cwd, audit: { record: async () => ({} as never) }, spawn,
      realpath: async path => {
        if (path === "/bin/sh") { await unlink(alias); await symlink(outside, alias) }
        return realpath(path)
      } })
    expect(await capability.execute(f.command(1, { args: { argv: ["/bin/sh"], cwd: alias } }), scope)).toMatchObject({ ok: false, code: "PATH_OUTSIDE_ROOTS" })
    expect(spawn).not.toHaveBeenCalled()
  })

  it("admits computer.full shell authority and still applies effective cwd roots", async () => {
    const f = fixture({ scopes: ["computer.full"] })
    const cwd = await temporaryDirectory()
    const child = new FakeChild()
    const capability = new TerminalCapability({ grantStore: f.store, homeDirectory: cwd, audit: { record: async () => ({} as never) },
      spawn: () => child as TerminalChild, listProcesses: async () => [], kill: () => undefined, sleep: async () => undefined })
    expect(await capability.execute(f.command(1, { scope: "computer.full" }), { scopes: ["computer.full"], fileRoots: [{ path: cwd, mode: "rw" }] })).toMatchObject({ ok: true, pgid: 12345 })
  })

  it("does not leak ownership when registration or spawn throws", async () => {
    const f = await fake()
    const spawn = vi.fn(() => { throw new Error("private-spawn-error") })
    const capability = new TerminalCapability({ grantStore: f.store, homeDirectory: f.cwd, audit: { record: async () => ({} as never) }, spawn })
    expect(await capability.execute(f.command(), scope)).toMatchObject({ ok: false, code: "SCOPE_DENIED" })
    expect(f.store.get(id("grt"))?.ownedWorkCount).toBe(0)
    const register = vi.spyOn(f.store, "registerOwnedWork").mockImplementation(() => { throw new Error("registration-failed") })
    try {
      expect(await capability.execute(f.command(2), scope)).toMatchObject({ ok: false, code: "SCOPE_DENIED" })
      expect(spawn).toHaveBeenCalledTimes(1)
    } finally { register.mockRestore() }
  })

  it("buffers shell stdin across chunks and checks policy before any partial line is delivered", async () => {
    const f = await fake()
    await f.capability.execute(f.command(), scope)
    const input = (n: number, data: string) => f.command(n, { op: "terminal.stdin", args: { commandId: id("cmd"), data } })
    expect(await f.capability.execute(input(2, "launch"), scope)).toMatchObject({ ok: true })
    expect(f.child.stdin.read()).toBeNull()
    expect(await f.capability.execute(input(3, "ctl bootstrap gui/501\n"), scope)).toMatchObject({ ok: false, code: "PERSISTENCE_REJECTED" })
    expect(f.child.stdin.read()).toBeNull()
  })

  it("also buffers shell input through env wrappers", async () => {
    const f = await fake()
    await f.capability.execute(f.command(1, { args: { argv: ["/usr/bin/env", "/bin/sh"] } }), scope)
    const input = (n: number, data: string) => f.command(n, { op: "terminal.stdin", args: { commandId: id("cmd"), data } })
    expect(await f.capability.execute(input(2, "launch"), scope)).toMatchObject({ ok: true, bytesIn: 0 })
    expect(f.child.stdin.read()).toBeNull()
    expect(await f.capability.execute(input(3, "ctl bootstrap gui/501\n"), scope)).toMatchObject({ ok: false, code: "PERSISTENCE_REJECTED" })
    expect(f.child.stdin.read()).toBeNull()
  })

  it("waits for stdio close so output arriving after parent exit is delivered", async () => {
    const f = await fake()
    const result = await f.capability.execute(f.command(), scope)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    let complete = false
    void result.completion?.then(() => { complete = true })
    f.setTable([])
    f.child.emit("exit", 0, null)
    await new Promise(resolve => setImmediate(resolve))
    expect(complete).toBe(false)
    f.child.stdout.write("final bytes")
    f.child.emit("close", 0, null)
    expect(await result.completion).toMatchObject({ outcome: "success" })
    expect(f.events).toContainEqual(expect.objectContaining({ type: "output", data: Buffer.from("final bytes") }))
  })

  it("stops and escalates even when process observation never resolves", async () => {
    const f = await fake()
    const signals: unknown[] = []
    const sleeps: number[] = []
    const capability = new TerminalCapability({ grantStore: f.store, homeDirectory: f.cwd, audit: { record: async () => ({} as never) },
      spawn: () => new FakeChild() as TerminalChild, listProcesses: () => new Promise(() => undefined),
      kill: (pid, signal) => { signals.push([pid, signal]) }, sleep: async (ms) => { sleeps.push(ms) } })
    await capability.execute(f.command(), scope)
    f.store.revoke(id("grt"))
    await Promise.resolve()
    expect(signals[0]).toEqual([-12345, "SIGTERM"])
    await f.store.whenIdle()
    expect(signals).toContainEqual([-12345, "SIGKILL"])
    expect(sleeps).toEqual([2000, 500])
    expect(f.reports).toContainEqual(expect.objectContaining({ outcome: "UNCANCELLABLE" }))
  })

  it("stops emitting a large output frame immediately when the callback revokes", async () => {
    const f = await fake()
    const child = new FakeChild()
    const events: TerminalEvent[] = []
    const capability = new TerminalCapability({ grantStore: f.store, homeDirectory: f.cwd, audit: { record: async () => ({} as never) },
      spawn: () => child as TerminalChild, listProcesses: async () => [], kill: () => undefined, sleep: async () => undefined,
      onEvent(event) { events.push(event); if (event.type === "output") f.store.revoke(id("grt")) } })
    await capability.execute(f.command(), scope)
    child.stdout.write(Buffer.alloc(200_000, 65))
    await f.store.whenIdle()
    expect(events.filter(event => event.type === "output")).toHaveLength(1)
  })

  it.each(["launchctl boot\\\nstrap gui/501\n", "echo x\rcrontab -e\n", "echo x\b\n"])("fails closed on shell control input %j", async (data) => {
    const f = await fake()
    await f.capability.execute(f.command(), scope)
    expect(await f.capability.execute(f.command(2, { op: "terminal.stdin", args: { commandId: id("cmd"), data } }), scope)).toMatchObject({ ok: false, code: "PERSISTENCE_REJECTED" })
    expect(f.child.stdin.read()).toBeNull()
  })

  it("blocks stdin from a different task, agent or delegation", async () => {
    const f = await fake()
    await f.capability.execute(f.command(), scope)
    for (const override of [{ taskId: "foreign" }, { agentPath: ["root", "child"] }, { delegationId: "foreign" }]) {
      const result = await f.capability.execute(f.command(2, { op: "terminal.stdin", args: { commandId: id("cmd"), data: "echo secret\n" }, ...override }), scope)
      expect(result.ok).toBe(false)
    }
    expect(f.child.stdin.read()).toBeNull()
  })

  it("bounds combined output to 32 MiB in <=64 KiB events and emits one truncation notice", async () => {
    const f = await fake()
    await f.capability.execute(f.command(), scope)
    f.child.stdout.write(Buffer.alloc(32 * 1024 * 1024 - 3, 65))
    f.child.stderr.write(Buffer.alloc(500_000, 66))
    f.child.stdout.write("ignored")
    const chunks = f.events.filter(event => event.type === "output")
    expect(chunks.every(event => event.type === "output" && event.data.byteLength <= 65_536)).toBe(true)
    expect(chunks.reduce((sum, event) => sum + (event.type === "output" ? event.data.byteLength : 0), 0)).toBe(33_554_432)
    expect(f.events.filter(event => event.type === "truncated")).toHaveLength(1)
  })

  it("contains spawn and stdin errors without leaks or unhandled error events", async () => {
    const f = await fake()
    const result = await f.capability.execute(f.command(), scope)
    expect(result.ok).toBe(true)
    f.child.stdin.emit("error", new Error("private-error"))
    f.child.emit("error", new Error("private-spawn-error"))
    await f.store.whenIdle()
    expect(JSON.stringify(f.audit)).not.toContain("private-")
  })

  ;(onMac ? it : it.skip).each(["revoke", "expire"] as const)("%s kills a real child and grandchild in the owned group", async (action) => {
    const f = fixture()
    const cwd = await temporaryDirectory()
    const events: TerminalEvent[] = []
    const capability = new TerminalCapability({ grantStore: f.store, homeDirectory: cwd, audit: { record: async () => ({} as never) }, onEvent: event => { events.push(event) } })
    let group: number | undefined
    try {
      const started = await capability.execute(f.command(1, { args: { argv: ["/bin/sh", "-c", "sleep 30 & wait"] } }), scope)
      expect(started.ok).toBe(true)
      if (!started.ok) return
      group = started.pgid
      await new Promise(resolve => setTimeout(resolve, 100))
      if (action === "revoke") f.store.revoke(id("grt")); else f.expire()
      await f.store.whenIdle()
      expect(f.reports).toContainEqual(expect.objectContaining({ outcome: "ABORTED" }))
      expect(events.some(event => event.type === "uncancellable")).toBe(false)
      expect(() => process.kill(-group!, 0)).toThrow()
    } finally {
      if (group) { try { process.kill(-group, "SIGKILL") } catch { /* Already gone. */ } }
      f.store.revoke(id("grt")); await f.store.whenIdle()
    }
  }, 10_000)

  it("redacts argv, stdin, env and output in actual JSONL audit", async () => {
    const f = fixture()
    const cwd = await temporaryDirectory()
    const audit = new LocalExecutorAuditLog({ filePath: join(cwd, "audit.jsonl") })
    const capability = new TerminalCapability({ grantStore: f.store, homeDirectory: cwd, audit })
    let group: number | undefined
    try {
      const result = await capability.execute(f.command(1, { args: { argv: ["/bin/sh", "-c", "printf private-output; : private-arg"] } }), scope)
      expect(result.ok).toBe(true)
      if (!result.ok) return
      group = result.pgid
      expect(await result.completion).toMatchObject({ outcome: "success", exitCode: 0 })
      const records = JSON.stringify(await audit.list())
      expect(records).toContain("cmd.completed")
      expect(records).not.toContain("private-output")
      expect(records).not.toContain("private-arg")
      expect(records).not.toContain(cwd)
    } finally { if (group) { try { process.kill(-group, "SIGKILL") } catch { /* Already gone. */ } } }
  }, 10_000)
})
