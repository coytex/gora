import { mkdtempSync, existsSync, readFileSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { DEFAULT_INSTALL_OPTIONS, type InstallOptions } from "../../../../shared/server-installer"
import type { InstallerAssets } from "../assets"
import { InstallerError, ServerInstallerEngine, planSteps, type ConnectInputForOwner, type EngineConfig } from "../engine"
import { FakeHost, GOOD_PROBE, OTHER_HOST_KEY_LINE } from "./fake-host"

const assets: InstallerAssets = { script: "#!/bin/bash\necho script\n", compose: "name: gora\n", host: { "install-pair-helper.sh": "#!/bin/bash\n", "gora-pair-helper.service": "[Unit]\n" } }
const config: EngineConfig = { image: { kind: "present", ref: "gora-server:test" }, enrollPublicKey: "ssh-ed25519 AAAAENROLL gora-enroll" }
const target = { host: "203.0.113.10", port: 2222, user: "root", mode: "rent" as const }

let dir: string
let host: FakeHost
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "gora-installer-"))
  host = new FakeHost()
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

function make(overrides: Partial<ConstructorParameters<typeof ServerInstallerEngine>[0]> = {}): ServerInstallerEngine {
  return new ServerInstallerEngine({ transport: host, dataDir: dir, assets, config, sleep: async () => undefined, pollMs: 0, authLockMs: 30_000, ...overrides })
}

async function readyEngine(engine = make(), mode: "password" | "key" = "password") {
  await engine.scanHostKey(target)
  await engine.confirmHostKey()
  await engine.authorize(mode === "password" ? { mode: "password", password: host.password } : { mode: "key", keyFile: join(dir, "user_key"), passphrase: undefined })
  return engine
}

describe("host key", () => {
  it("shows the fingerprint, writes Gora's own known_hosts only after confirmation", async () => {
    const engine = make()
    const scan = await engine.scanHostKey(target)
    expect(scan.fingerprints[0]).toMatch(/^ssh-ed25519 SHA256:/)
    expect(scan.changed).toBe(false)
    expect(existsSync(join(dir, "servers"))).toBe(false)
    await engine.confirmHostKey()
    const file = join(dir, "servers", "known_hosts", readdirSync(join(dir, "servers", "known_hosts"))[0])
    expect(readFileSync(file, "utf8")).toContain("ssh-ed25519")
    expect(engine.snapshot().phase).toBe("authorizing")
  })

  it("stops hard when the fingerprint changed and needs the owner's explicit reinstall note", async () => {
    await readyEngine()
    const second = make()
    host.hostKeyLines = [OTHER_HOST_KEY_LINE]
    const scan = await second.scanHostKey(target)
    expect(scan.changed).toBe(true)
    await expect(second.confirmHostKey()).rejects.toMatchObject({ code: "hostkey-changed" })
    await second.confirmHostKey({ reinstalled: true })
  })

  it("rejects an address that could be an ssh option or shell syntax", async () => {
    await expect(make().scanHostKey({ ...target, host: "-oProxyCommand=x" })).rejects.toMatchObject({ code: "invalid-input" })
    await expect(make().scanHostKey({ ...target, host: "a b;rm" })).rejects.toMatchObject({ code: "invalid-input" })
  })
})

describe("authorize", () => {
  it("uses the password once to install Gora's key; later calls use the key and never the password", async () => {
    const engine = await readyEngine()
    const snapshot = engine.snapshot()
    expect(snapshot.phase).toBe("ready")
    expect(snapshot.evaluation?.canInstall).toBe(true)
    const withPassword = host.calls.filter((c) => c.auth.password !== undefined)
    expect(withPassword).toHaveLength(1)
    expect(host.calls.filter((c) => c.auth.identityFile).length).toBeGreaterThan(0)
    // The password appears nowhere: not in state.json, not in the snapshot, not in any command or stdin.
    expect(readFileSync(join(dir, "state.json"), "utf8")).not.toContain(host.password)
    expect(JSON.stringify(snapshot)).not.toContain(host.password)
    expect(host.calls.some((c) => c.command.includes(host.password) || (c.stdin ?? "").includes(host.password))).toBe(false)
    expect(host.authorized.size).toBe(1)
  })

  it("pauses for 30 seconds after three wrong passwords, and a right one afterwards works", async () => {
    let now = 1_000_000
    const engine = make({ now: () => now })
    await engine.scanHostKey(target)
    await engine.confirmHostKey()
    for (let i = 0; i < 3; i++) await expect(engine.authorize({ mode: "password", password: "nope" })).rejects.toMatchObject({ code: "auth" })
    await expect(engine.authorize({ mode: "password", password: host.password })).rejects.toMatchObject({ code: "throttled" })
    now += 31_000
    await engine.authorize({ mode: "password", password: host.password })
    expect(engine.snapshot().phase).toBe("ready")
  })

  it("explains a server that does not take passwords", async () => {
    host.passwordLogin = false
    const engine = make()
    await engine.scanHostKey(target)
    await engine.confirmHostKey()
    await expect(engine.authorize({ mode: "password", password: "x" })).rejects.toMatchObject({ code: "password-disabled" })
  })

  it("accepts the owner's own key file and still installs Gora's own key", async () => {
    const { writeFileSync } = await import("node:fs")
    writeFileSync(join(dir, "user_key"), "KEY")
    host.userKeyFile = join(dir, "user_key")
    const engine = await readyEngine(make(), "key")
    expect(engine.snapshot().phase).toBe("ready")
    expect(host.authorized.size).toBe(1)
  })

  it("says so when a macOS host answers, and refuses to install", async () => {
    host.uname = "Darwin"
    const engine = await readyEngine()
    const snap = engine.snapshot()
    expect(snap.evaluation?.checks.map((c) => c.id)).toContain("hostMac")
    expect(snap.evaluation?.canInstall).toBe(false)
    expect(host.authorized.size).toBe(0)
    await expect(engine.start(DEFAULT_INSTALL_OPTIONS)).rejects.toMatchObject({ code: "unsupported-host" })
  })

  it("detects Windows through `ver` when sh does not exist", async () => {
    const base = host.exec.bind(host)
    host.exec = async (e, a, c, o) => {
      if (c === "ver") return { code: 0, stdout: "Microsoft Windows [Version 10.0.22631.1]\n", stderr: "", timedOut: false }
      if (c.startsWith("sh -c")) return { code: 1, stdout: "", stderr: "'sh' is not recognized as an internal or external command", timedOut: false }
      return base(e, a, c, o)
    }
    const engine = await readyEngine()
    expect(engine.snapshot().evaluation?.checks.map((c) => c.id)).toContain("hostWindows")
  })
})

describe("provisioning", () => {
  it("runs every step in order, writes env/scripts to the host and keeps the bootstrap code out of the snapshot", async () => {
    const engine = await readyEngine()
    await engine.start(DEFAULT_INSTALL_OPTIONS)
    await engine.whenSettled()
    const snap = engine.snapshot()
    expect(snap.phase).toBe("done")
    expect(snap.steps.map((s) => s.id)).toEqual(["apt", "base", "docker", "user", "image", "pair", "tunnel", "compose", "finish"])
    expect(snap.steps.every((s) => s.status === "done")).toBe(true)
    expect(host.launches).toEqual(["apt", "base", "docker", "user", "image", "pair", "tunnel", "compose"])
    expect(host.files.get("/var/lib/gora-installer/gora-install.sh")).toBe(assets.script)
    const env = host.files.get("/var/lib/gora-installer/env") ?? ""
    expect(env).toContain("GORA_IMAGE_MODE='present'")
    expect(env).toContain("GORA_UPGRADE='1'")
    expect(env).toContain("GORA_ENROLL_PUBKEY='ssh-ed25519 AAAAENROLL gora-enroll'")
    expect(env).toContain("GORA_DEVICE_PUBKEY='ssh-ed25519 ")
    expect(JSON.stringify(snap)).not.toContain(host.bootstrapCode)
    expect(readFileSync(join(dir, "state.json"), "utf8")).not.toContain(host.bootstrapCode)
  })

  it("optional steps follow the options", () => {
    const opts: InstallOptions = { upgradePackages: true, firewall: true, disablePasswordLogin: true, keepAwake: true, remoteAccess: "tailscale" }
    expect(planSteps(opts, true)).toEqual(["apt", "base", "docker", "user", "image", "pair", "tunnel", "compose", "firewall", "keepawake", "tailscale", "harden", "finish"])
    expect(planSteps(opts, false)).not.toContain("keepawake")
    expect(planSteps({ ...opts, firewall: false, disablePasswordLogin: false, remoteAccess: "none" }, false)).not.toContain("harden")
  })

  it("password login can be switched off, only after a key login still works, and the tailnet name becomes a way in", async () => {
    const engine = await readyEngine()
    await engine.start({ ...DEFAULT_INSTALL_OPTIONS, disablePasswordLogin: true, remoteAccess: "tailscale", firewall: true })
    await engine.whenSettled()
    const snap = engine.snapshot()
    expect(snap.phase).toBe("done")
    expect(snap.steps.map((s) => s.id).slice(-4)).toEqual(["firewall", "tailscale", "harden", "finish"])
    expect(snap.connectHosts.map((h) => h.host)).toContain("gora.tail1234.ts.net")
    expect(readFileSync(join(dir, "servers", "known_hosts", readdirSync(join(dir, "servers", "known_hosts"))[0]), "utf8")).toContain("[gora.tail1234.ts.net]:2222")
  })

  it("maps failures to the table of screen 4e and resumes from the failed step on retry", async () => {
    host.stepScripts.image = { failRc: 41, failLog: "digest mismatch" }
    const engine = await readyEngine()
    await engine.start(DEFAULT_INSTALL_OPTIONS)
    await engine.whenSettled()
    let snap = engine.snapshot()
    expect(snap.phase).toBe("failed")
    expect(snap.steps.find((s) => s.id === "image")).toMatchObject({ status: "failed", code: "image-verify" })
    expect(host.launches).toEqual(["apt", "base", "docker", "user", "image"])
    host.stepScripts.image = {}
    await engine.retry()
    await engine.whenSettled()
    snap = engine.snapshot()
    expect(snap.phase).toBe("done")
    expect(host.launches.filter((id) => id === "apt")).toHaveLength(1)
    expect(host.launches.filter((id) => id === "image")).toHaveLength(2)
  })

  it("a busy package manager and no space are told apart; the upgrade can be skipped", async () => {
    host.stepScripts.apt = { failRc: 21, failLog: "E: Could not get lock /var/lib/dpkg/lock-frontend" }
    const engine = await readyEngine()
    await engine.start(DEFAULT_INSTALL_OPTIONS)
    await engine.whenSettled()
    expect(engine.snapshot().steps[0]).toMatchObject({ code: "busy-updates" })
    host.stepScripts.apt = {}
    await engine.skip("apt")
    await engine.whenSettled()
    expect(engine.snapshot().steps[0].status).toBe("skipped")
    expect(engine.snapshot().phase).toBe("done")
  })

  it("redacts secrets from the log tail", async () => {
    host.stepScripts.docker = { failRc: 26, failLog: "curl failed password=hunter2hunter2 token=abcdefghijklmnop" }
    const engine = await readyEngine()
    await engine.start(DEFAULT_INSTALL_OPTIONS)
    await engine.whenSettled()
    const text = JSON.stringify(engine.snapshot())
    expect(text).not.toContain("hunter2hunter2")
    expect(text).not.toContain("abcdefghijklmnop")
  })

  it("a lost connection pauses the run, and the step that kept running on the host is not started twice", async () => {
    host.stepScripts.docker = { polls: 3 }
    const engine = await readyEngine(make({ maxLostPolls: 2 }))
    await engine.start(DEFAULT_INSTALL_OPTIONS)
    // let apt and base finish, then cut the line during docker
    const original = host.exec.bind(host)
    let docker = false
    let cut = false
    host.exec = async (e, a, c, o) => {
      if (c.includes("--unit=gora-install-docker")) docker = true
      if (docker && !cut && c.includes("status; echo")) { cut = true; host.statusLost = 5 }
      return original(e, a, c, o)
    }
    await engine.whenSettled()
    expect(engine.snapshot().phase).toBe("paused")
    expect(engine.snapshot().error?.code).toBe("connection-lost")
    host.statusLost = 0
    await engine.retry()
    await engine.whenSettled()
    expect(engine.snapshot().phase).toBe("done")
    expect(host.launches.filter((id) => id === "docker")).toHaveLength(1)
  })

  it("refuses to install over an existing Gora and when no image is configured", async () => {
    host.probe = GOOD_PROBE.replace("gora_installed=0", "gora_installed=1")
    const engine = await readyEngine()
    expect(engine.snapshot().evaluation?.alreadyInstalled).toBe(true)
    await expect(engine.start(DEFAULT_INSTALL_OPTIONS)).rejects.toMatchObject({ code: "already-installed" })
    host.probe = GOOD_PROBE
    const other = await readyEngine(make({ dataDir: mkdtempSync(join(tmpdir(), "gora-installer-b-")), config: { ...config, image: { kind: "registry", ref: "registry.invalid/gora/gora-server:unset" } } }))
    await expect(other.start(DEFAULT_INSTALL_OPTIONS)).rejects.toMatchObject({ code: "image-unset" })
  })

  it("streams a local image tar before the image step when the source is a tar", async () => {
    const { writeFileSync } = await import("node:fs")
    writeFileSync(join(dir, "image.tar"), "tar")
    const engine = await readyEngine(make({ config: { ...config, image: { kind: "local-tar", ref: "gora-server:test", tarPath: join(dir, "image.tar") } } }))
    await engine.start(DEFAULT_INSTALL_OPTIONS)
    await engine.whenSettled()
    expect(host.events).toContain("image-upload")
    expect(host.files.get("/var/lib/gora-installer/env")).toContain("GORA_IMAGE_MODE='load'")
  })
})

describe("image from the connected server and from a picked file", () => {
  it("downloads the connected server's image, uploads it, loads it on the host and deletes the download", async () => {
    const { writeFileSync, existsSync: exists } = await import("node:fs")
    let downloaded = ""
    const engine = await readyEngine(make({
      fetchServerImage: async (ref, dest) => { downloaded = dest; writeFileSync(dest, `image of ${ref}`) },
    }))
    engine.setImage({ kind: "connected-server", ref: "gora-server:1.2" })
    await engine.start(DEFAULT_INSTALL_OPTIONS)
    await engine.whenSettled()
    expect(downloaded).toContain("server-image")
    expect(exists(downloaded)).toBe(false)
    expect(host.events).toContain("image-upload")
    const env = host.files.get("/var/lib/gora-installer/env")
    expect(env).toContain("GORA_IMAGE_MODE='load'")
    expect(env).toContain("GORA_IMAGE_REF='gora-server:1.2'")
  })

  it("fails the image step with a download error when the connected server cannot provide it", async () => {
    const engine = await readyEngine(make({ fetchServerImage: async () => { throw new Error("The connected Gora server could not provide its image (HTTP 409)") } }))
    engine.setImage({ kind: "connected-server", ref: "gora-server:1.2" })
    await engine.start(DEFAULT_INSTALL_OPTIONS)
    await engine.whenSettled()
    const snapshot = engine.snapshot()
    expect(snapshot.error?.code).toBe("image-download")
    expect(snapshot.steps.find((step) => step.id === "image")?.status).toBe("failed")
  })

  it("refuses the connected-server source in a build that cannot fetch it", async () => {
    const engine = await readyEngine()
    engine.setImage({ kind: "connected-server", ref: "gora-server:1.2" })
    await expect(engine.start(DEFAULT_INSTALL_OPTIONS)).rejects.toMatchObject({ code: "image-unset" })
  })

  it("remembers the source it started with, so a resumed run keeps it", async () => {
    const { writeFileSync } = await import("node:fs")
    writeFileSync(join(dir, "picked.tar"), "tar")
    const engine = await readyEngine()
    engine.setImage({ kind: "local-tar", ref: "gora-server:imported", tarPath: join(dir, "picked.tar") })
    await engine.start(DEFAULT_INSTALL_OPTIONS)
    expect(JSON.parse(readFileSync(join(dir, "state.json"), "utf8")).image).toMatchObject({ kind: "local-tar", tarPath: join(dir, "picked.tar") })
  })
})

describe("finish", () => {
  async function done() {
    const engine = await readyEngine()
    await engine.start(DEFAULT_INSTALL_OPTIONS)
    await engine.whenSettled()
    return engine
  }

  it("connects this desktop as owner through the restricted tunnel key, then withdraws admin access", async () => {
    const engine = await done()
    let received: ConnectInputForOwner | null = null
    const adminFile = join(dir, "keys", readdirSync(join(dir, "keys")).find((f) => f.includes("-admin_ed25519") && !f.endsWith(".pub"))!)
    const result = await engine.connectOwner(async (input) => {
      received = input
      return { restartRequired: true }
    })
    expect(result).toEqual({ restartRequired: true })
    expect(received).toMatchObject({ sshHost: "203.0.113.10", sshUser: "gora-tunnel", sshPort: 2222, bootstrapCode: host.bootstrapCode })
    expect(received!.identityFile).toContain("-tunnel_ed25519")
    expect(received!.knownHostsFile).toContain("known_hosts")
    expect(host.events).toEqual(expect.arrayContaining(["complete", "cleanup", "revoke-admin-key"]))
    expect(host.authorized.size).toBe(0)
    expect(existsSync(adminFile)).toBe(false)
    expect(existsSync(join(dir, "state.json"))).toBe(false)
    expect(engine.snapshot().phase).toBe("idle")
    await expect(engine.connectOwner(async () => 1)).rejects.toBeInstanceOf(InstallerError)
  })

  it("keeps the code and the access when connecting fails, so the owner can retry", async () => {
    const engine = await done()
    await expect(engine.connectOwner(async () => { throw new Error("tunnel failed") })).rejects.toThrow("tunnel failed")
    expect(host.authorized.size).toBe(1)
    expect(engine.snapshot().phase).toBe("done")
    await expect(engine.connectOwner(async () => "ok")).resolves.toBe("ok")
  })

  it("a code that arrives late is waited for, and a missing one restarts the server once", async () => {
    host.codeAfterReads = 3
    const engine = await done()
    expect(engine.snapshot().phase).toBe("done")
    host.codeAfterReads = 100
    host.events.length = 0
    host.bootstrapCode = "X-LATE-CODE-1234567890"
    const stuck = make({ dataDir: mkdtempSync(join(tmpdir(), "gora-installer-c-")) })
    await readyEngine(stuck)
    await stuck.start(DEFAULT_INSTALL_OPTIONS)
    await stuck.whenSettled()
    expect(stuck.snapshot().steps.at(-1)).toMatchObject({ id: "finish", status: "failed" })
    expect(host.events).toContain("docker restart")
  })

  it("after a restart of the app the code is read from the server again, so «Продолжить» still connects", async () => {
    await done()
    const reopened = make()
    await reopened.resume()
    expect(reopened.snapshot().phase).toBe("done")
    let received = ""
    await reopened.connectOwner(async (input) => { received = input.bootstrapCode; return "ok" })
    expect(received).toBe(host.bootstrapCode)
  })

  it("a finished run whose owner was not connected is offered after a restart, marked finished", async () => {
    await done()
    const info = await make().resumeInfo()
    expect(info).toMatchObject({ host: "203.0.113.10", finished: true })
  })

  it("an expired code is replaced: the server is restarted for a new one and the connection is tried once more", async () => {
    const engine = await done()
    host.rotateCodeOnRestart = true
    const old = host.bootstrapCode
    const seen: string[] = []
    const result = await engine.connectOwner(async (input) => {
      seen.push(input.bootstrapCode)
      if (input.bootstrapCode === old) throw new Error("The bootstrap code is wrong.")
      return "ok"
    })
    expect(result).toBe("ok")
    expect(seen).toEqual([old, `${old}-NEW`])
    expect(host.events).toContain("docker restart")
  })

  it("any other connection error is not retried with a new code", async () => {
    const engine = await done()
    let calls = 0
    await expect(engine.connectOwner(async () => { calls += 1; throw new Error("tunnel failed") })).rejects.toThrow("tunnel failed")
    expect(calls).toBe(1)
  })

  it("rollback runs the host rollback, then withdraws access", async () => {
    const engine = await done()
    await engine.rollback()
    expect(host.events).toContain("rollback")
    expect(engine.snapshot().phase).toBe("rolled-back")
    expect(host.authorized.size).toBe(0)
  })

  it("asks for the administrator again when the installer key is gone", async () => {
    const engine = await done()
    host.authorized.clear()
    await expect(engine.rollback()).rejects.toMatchObject({ code: "auth" })
  })
})

describe("resume after a restart of the app", () => {
  it("finds the unfinished run on disk, signs in with the saved key (no password) and continues", async () => {
    host.stepScripts.image = { failRc: 40, failLog: "pull failed" }
    const first = await readyEngine()
    await first.start(DEFAULT_INSTALL_OPTIONS)
    await first.whenSettled()
    host.stepScripts.image = {}
    const second = make()
    const info = await second.resumeInfo()
    expect(info).toMatchObject({ host: "203.0.113.10", port: 2222, mode: "rent" })
    expect(info!.done).toBe(4)
    const before = host.calls.filter((c) => c.auth.password !== undefined).length
    await second.resume()
    await second.retry()
    await second.whenSettled()
    expect(second.snapshot().phase).toBe("done")
    expect(host.calls.filter((c) => c.auth.password !== undefined).length).toBe(before)
  })

  it("discarding forgets the run", async () => {
    const engine = await readyEngine()
    await engine.start(DEFAULT_INSTALL_OPTIONS)
    await engine.whenSettled()
    await engine.discardResume()
    expect(await make().resumeInfo()).toBeNull()
  })
})
