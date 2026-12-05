/**
 * The installer engine against a REAL machine: a disposable Debian container with sshd, started by
 * deploy/installer/test/run-real.sh (password login, sudo user, key login, real apt and useradd). `docker` and
 * `systemctl` are shims there; see the Dockerfile. Skipped unless GORA_REAL_HOST is set.
 */
import { spawn, spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, describe, expect, it } from "vitest"
import type { InstallOptions } from "../../../../shared/server-installer"
import { buildSshArgs } from "../../../server-connection/tunnel"
import { bundledAssets } from "../assets"
import { ServerInstallerEngine, type ConnectInputForOwner } from "../engine"
import { OpenSshTransport } from "../ssh-transport"

const HOST = process.env.GORA_REAL_HOST
const PORT = Number(process.env.GORA_REAL_PORT ?? 2222)
const ROOT_PW = process.env.GORA_REAL_ROOT_PASSWORD ?? ""
const USER_PW = process.env.GORA_REAL_USER_PASSWORD ?? ""
const HARNESS_KEY = process.env.GORA_REAL_HARNESS_KEY ?? ""
const work = mkdtempSync(join(tmpdir(), "gora-real-"))
afterAll(() => rmSync(work, { recursive: true, force: true }))

/** Look at the container as root through the harness key (never the product's own path). */
function inspect(command: string): string {
  const out = spawnSync("ssh", ["-o", "StrictHostKeyChecking=no", "-o", "UserKnownHostsFile=/dev/null", "-o", "LogLevel=ERROR", "-o", "BatchMode=yes", "-i", HARNESS_KEY, "-p", String(PORT), `root@${HOST}`, command], { encoding: "utf8" })
  return `${out.stdout}${out.stderr}`.trim()
}

function keygen(name: string): { file: string; pub: string } {
  const file = join(work, name)
  spawnSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", file, "-C", name])
  return { file, pub: readFileSync(`${file}.pub`, "utf8").trim() }
}

function engineFor(name: string, image = true): { engine: ServerInstallerEngine; dataDir: string; progress: string[] } {
  const dataDir = join(work, name)
  const tar = join(work, "image.tar")
  writeFileSync(tar, "not a real image: the docker shim only records the load\n")
  const progress: string[] = []
  const engine = new ServerInstallerEngine({
    transport: new OpenSshTransport({ tmpDir: join(dataDir, "tmp") }),
    dataDir,
    assets: bundledAssets(),
    config: { image: image ? { kind: "local-tar", ref: "gora-server:real-test", tarPath: tar } : { kind: "present", ref: "gora-server:real-test" }, enrollPublicKey: keygen(`${name}-enroll`).pub },
    pollMs: 1000,
    log: () => undefined,
  })
  let last = ""
  engine.onChange((s) => {
    const line = `${s.phase} ${s.steps.map((x) => `${x.id}:${x.status}`).join(" ")}`
    if (line !== last) { last = line; progress.push(line) }
  })
  return { engine, dataDir, progress }
}

const baseOptions: InstallOptions = { upgradePackages: true, firewall: false, disablePasswordLogin: true, keepAwake: false, remoteAccess: "none" }

async function freePort(): Promise<number> {
  const { createServer } = await import("node:net")
  return new Promise((resolve) => { const s = createServer().listen(0, "127.0.0.1", () => { const p = (s.address() as { port: number }).port; s.close(() => resolve(p)) }) })
}

/** Open the product's own managed-tunnel command line against the host and ask Gora's health port through it. */
async function throughTunnel(input: ConnectInputForOwner): Promise<{ health: number; shell: string }> {
  const localPort = await freePort()
  const args = buildSshArgs({ host: input.sshHost, user: input.sshUser, identityFile: input.identityFile, sshPort: input.sshPort, knownHostsFile: input.knownHostsFile, localPort })
  const child = spawn("ssh", args, { stdio: "ignore" })
  try {
    let health = 0
    for (let i = 0; i < 40 && !health; i++) {
      await new Promise((r) => setTimeout(r, 500))
      try { health = (await fetch(`http://127.0.0.1:${localPort}/health`)).status } catch { /* not up yet */ }
    }
    // The same key must not give a shell.
    const shell = spawnSync("ssh", ["-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes", "-o", `UserKnownHostsFile=${input.knownHostsFile}`, "-i", input.identityFile, "-p", String(input.sshPort), `${input.sshUser}@${input.sshHost}`, "id"], { encoding: "utf8" })
    return { health, shell: `${shell.status} ${shell.stdout}${shell.stderr}`.trim() }
  } finally {
    child.kill()
  }
}

describe.skipIf(!HOST)("installer against a real Debian host", () => {
  it("password path as root: fingerprint, key install, real probe, all steps, hardening, restricted tunnel, admin access withdrawn", async () => {
    const { engine, dataDir, progress } = engineFor("s1")
    const scan = await engine.scanHostKey({ host: HOST!, port: PORT, user: "root", mode: "rent" })
    // The fingerprint shown to the owner is the real one of the host key.
    const real = inspect("ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub")
    const shown = scan.fingerprints.find((f) => f.startsWith("ssh-ed25519"))!.split(" ")[1]
    expect(real).toContain(shown)
    await engine.confirmHostKey()

    await expect(engine.authorize({ mode: "password", password: "definitely-wrong" })).rejects.toMatchObject({ code: "auth" })
    const snap = await engine.authorize({ mode: "password", password: ROOT_PW })
    console.log("facts:", JSON.stringify({ ...snap.facts, lanIps: undefined, mac: undefined }))
    console.log("checks:", snap.evaluation?.checks.map((c) => `${c.id}:${c.level}`).join(" "))
    expect(snap.phase).toBe("ready")
    expect(snap.facts?.osId).toBe("debian")
    expect(snap.evaluation?.canInstall).toBe(true)
    expect(inspect("grep -c gora-install- /root/.ssh/authorized_keys")).toBe("1")

    await engine.start(baseOptions)
    await engine.whenSettled()
    console.log(progress.slice(-3).join("\n"))
    const done = engine.snapshot()
    expect(done.error).toBeUndefined()
    expect(done.phase).toBe("done")

    // What is really on the host.
    expect(inspect("id -un gora")).toBe("gora")
    expect(inspect("id -u gora")).toBe("999")
    expect(inspect("id -g gora")).toBe("995")
    expect(inspect("grep -E '^GORA_(UID|GID)=' /srv/gora/secrets/gora-server.env")).toBe("GORA_UID=999\nGORA_GID=995")
    expect(inspect("stat -c %u:%g /srv/gora/profile")).toBe("999:995")
    expect(inspect("stat -c %a /srv/gora/secrets/gora-server.env")).toBe("600")
    const env = inspect("cat /srv/gora/secrets/gora-server.env")
    expect(env).toContain("GORA_IMAGE=gora-server:real-test")
    expect(env).toMatch(/GORA_MEM_LIMIT=\d+m/)
    expect(env).toContain(`GORA_PAIR_HOST=${HOST}`)
    expect(env).toContain("GORA_PAIR_SSH_PORT=2222")
    expect(env).toMatch(/GORA_PAIR_HOST_FINGERPRINT=SHA256:/)
    expect(inspect("cat /etc/gora-pair-helper/secret")).toBe(env.split("\n").find((l) => l.startsWith("GORA_PAIR_INTERNAL_SECRET="))!.split("=")[1])
    expect(inspect("test -x /usr/local/bin/gora-enroll && echo yes")).toBe("yes")
    expect(inspect("grep -c 'restrict,port-forwarding,permitopen=\"127.0.0.1:4820\"' /home/gora-tunnel/.ssh/authorized_keys")).toBe("1")
    expect(inspect("grep -c 'forced\\|command=' /home/gora-enroll/.ssh/authorized_keys")).toBe("1")
    expect(inspect("sshd -T | grep -i ^passwordauthentication")).toBe("passwordauthentication no")
    expect(inspect("grep -c 'compose -p gora' /var/log/shim-docker.log")).not.toBe("0")
    expect(inspect("grep -c 'load -i' /var/log/shim-docker.log")).not.toBe("0")

    // Password login is really off now; key login is not.
    const again = engineFor("s1b").engine
    await again.scanHostKey({ host: HOST!, port: PORT, user: "root", mode: "rent" })
    await again.confirmHostKey()
    await expect(again.authorize({ mode: "password", password: ROOT_PW })).rejects.toMatchObject({ code: "password-disabled" })

    // Connect as the owner through the product's own tunnel arguments with Gora's known_hosts.
    let tunnel: { health: number; shell: string } | null = null
    await engine.connectOwner(async (input) => {
      expect(input.sshUser).toBe("gora-tunnel")
      expect(input.bootstrapCode.length).toBeGreaterThan(10)
      tunnel = await throughTunnel(input)
      return { ok: true }
    })
    expect(tunnel).not.toBeNull()
    expect(tunnel!.health).toBe(200)
    expect(tunnel!.shell).not.toMatch(/^0 /)
    console.log("restricted key, shell attempt:", tunnel!.shell.slice(0, 120))
    // Admin access was withdrawn and the scripts are gone.
    expect(inspect("grep -c gora-install- /root/.ssh/authorized_keys; true")).toContain("0")
    expect(inspect("ls /var/lib/gora-installer")).not.toContain("gora-install.sh")
    expect(inspect("ls /var/lib/gora-installer/state")).toContain("complete")
    expect(existsSync(join(dataDir, "state.json"))).toBe(false)
    expect(readFileSync(join(dataDir, "servers", "known_hosts", readdirOf(join(dataDir, "servers", "known_hosts"))[0]), "utf8")).toContain(`[${HOST}]:${PORT}`)
  }, 20 * 60_000)

  it("sudo user with an own key: refuses to install over Gora, then rolls back only what the installer made", async () => {
    const user = keygen("deploykey")
    inspect(`install -d -o deploy -g deploy -m 700 /home/deploy/.ssh && echo '${user.pub}' > /home/deploy/.ssh/authorized_keys && chown deploy:deploy /home/deploy/.ssh/authorized_keys && chmod 600 /home/deploy/.ssh/authorized_keys`)
    const { engine } = engineFor("s2")
    await engine.scanHostKey({ host: HOST!, port: PORT, user: "deploy", mode: "own" })
    await engine.confirmHostKey()
    const snap = await engine.authorize({ mode: "key", keyFile: user.file })
    expect(snap.facts?.isRoot).toBe(false)
    expect(snap.facts?.sudoOk).toBe(true)
    expect(snap.evaluation?.alreadyInstalled).toBe(true)
    await expect(engine.start(baseOptions)).rejects.toMatchObject({ code: "already-installed" })

    await engine.rollback()
    expect(engine.snapshot().phase).toBe("rolled-back")
    expect(inspect("id gora 2>&1; id gora-tunnel 2>&1; id gora-enroll 2>&1")).toMatch(/no such user/i)
    expect(inspect("ls /srv/gora 2>&1")).toMatch(/No such file/)
    expect(inspect("ls /etc/gora-pair-helper 2>&1")).toMatch(/No such file/)
    expect(inspect("ls /etc/ssh/sshd_config.d/00-gora-nopassword.conf 2>&1")).toMatch(/No such file/)
    expect(inspect("sshd -T | grep -i ^passwordauthentication")).toBe("passwordauthentication yes")
    expect(inspect("ls /var/lib/gora-installer/state 2>&1 | grep -c .")).toBe("0")
    // The unrelated user and the admin's own key survive.
    expect(inspect("id -un deploy")).toBe("deploy")
    expect(inspect("grep -c . /home/deploy/.ssh/authorized_keys")).toBe("1")
  }, 20 * 60_000)

  it("reinstall as the sudo user with its password, interrupted after the user step, resumed by a new engine without a password", async () => {
    const first = engineFor("s3", false)
    await first.engine.scanHostKey({ host: HOST!, port: PORT, user: "deploy", mode: "own" })
    await first.engine.confirmHostKey()
    // One password use: the sudo user's own, once, to put Gora's key in.
    await first.engine.authorize({ mode: "password", password: USER_PW })
    expect(first.engine.snapshot().evaluation?.canInstall).toBe(true)
    inspect("mkdir -p /var/lib/shim && echo present > /var/lib/shim/image")
    await first.engine.start({ ...baseOptions, upgradePackages: false, disablePasswordLogin: false })
    const stopAt = Date.now() + 10 * 60_000
    while (Date.now() < stopAt && first.engine.snapshot().steps.find((s) => s.id === "user")?.status !== "done") await new Promise((r) => setTimeout(r, 200))
    first.engine.cancel()
    await first.engine.whenSettled()
    expect(first.engine.snapshot().phase).toBe("paused")

    // A "restarted app": a new engine reads state.json and the saved key.
    const second = new ServerInstallerEngine({ transport: new OpenSshTransport({ tmpDir: join(first.dataDir, "tmp") }), dataDir: first.dataDir, assets: bundledAssets(), config: { image: { kind: "present", ref: "gora-server:real-test" }, enrollPublicKey: keygen("s3-enroll2").pub }, pollMs: 1000, log: () => undefined })
    const info = await second.resumeInfo()
    expect(info).toMatchObject({ host: HOST, user: "deploy", mode: "own" })
    expect(info!.done).toBeGreaterThanOrEqual(4)
    await second.resume()
    await second.retry()
    await second.whenSettled()
    expect(second.snapshot().error).toBeUndefined()
    expect(second.snapshot().phase).toBe("done")
    expect(inspect("id -un gora")).toBe("gora")
    expect(inspect("ls /var/lib/gora-installer/state")).toContain("done.compose")
    await second.connectOwner(async (input) => {
      const t = await throughTunnel(input)
      expect(t.health).toBe(200)
      return { ok: true }
    })
  }, 20 * 60_000)
})

function readdirOf(dir: string): string[] {
  return spawnSync("ls", [dir], { encoding: "utf8" }).stdout.split("\n").filter(Boolean)
}
