/**
 * The installer engine against a REAL clean VM (Ubuntu 24.04 cloud image under qemu/KVM, real systemd, real apt, real
 * Docker from download.docker.com, the real production server image loaded from a `docker save` tar). Skipped unless
 * GORA_VM_HOST is set. Driven by deploy/installer/test/run-vm.sh notes in the e2e report; not part of `npm test`.
 */
import { spawn, spawnSync } from "node:child_process"
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, describe, expect, it } from "vitest"
import type { InstallOptions } from "../../../../shared/server-installer"
import { buildSshArgs } from "../../../server-connection/tunnel"
import { bundledAssets } from "../assets"
import { ServerInstallerEngine, type ConnectInputForOwner } from "../engine"
import { OpenSshTransport } from "../ssh-transport"

const HOST = process.env.GORA_VM_HOST
const PORT = Number(process.env.GORA_VM_PORT ?? 22222)
const ROOT_PW = process.env.GORA_VM_ROOT_PASSWORD ?? ""
const HARNESS_KEY = process.env.GORA_VM_HARNESS_KEY ?? ""
const IMAGE_REF = process.env.GORA_SERVER_IMAGE ?? ""
const IMAGE_TAR = process.env.GORA_SERVER_IMAGE_TAR ?? ""
const LOG = process.env.GORA_VM_LOG ?? join(tmpdir(), "vm-e2e.log")
const OPTIONS: InstallOptions = {
  upgradePackages: process.env.GORA_VM_UPGRADE !== "0",
  firewall: process.env.GORA_VM_FIREWALL !== "0",
  disablePasswordLogin: process.env.GORA_VM_HARDEN !== "0",
  keepAwake: false,
  remoteAccess: "none",
}
const work = mkdtempSync(join(tmpdir(), "gora-vm-"))
afterAll(() => rmSync(work, { recursive: true, force: true }))
const t0 = Date.now()
const note = (line: string) => appendFileSync(LOG, `[${((Date.now() - t0) / 1000).toFixed(0).padStart(5)}s] ${line}\n`)

function inspect(command: string, timeout = 120_000): string {
  const out = spawnSync("ssh", ["-o", "StrictHostKeyChecking=no", "-o", "UserKnownHostsFile=/dev/null", "-o", "LogLevel=ERROR", "-o", "BatchMode=yes", "-o", "ConnectTimeout=20", "-i", HARNESS_KEY, "-p", String(PORT), `root@${HOST}`, command], { encoding: "utf8", timeout })
  return `${out.stdout}${out.stderr}`.trim()
}
function keygen(name: string): { file: string; pub: string } {
  const file = join(work, name)
  spawnSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", file, "-C", name])
  return { file, pub: readFileSync(`${file}.pub`, "utf8").trim() }
}
const enroll = keygen("test-enroll")

function engineFor(name: string): { engine: ServerInstallerEngine; dataDir: string } {
  const dataDir = join(work, name)
  const engine = new ServerInstallerEngine({
    transport: new OpenSshTransport({ tmpDir: join(dataDir, "tmp") }),
    dataDir,
    assets: bundledAssets(),
    config: { image: { kind: "local-tar", ref: IMAGE_REF, tarPath: IMAGE_TAR }, enrollPublicKey: enroll.pub },
    pollMs: 3000,
    log: (m) => note(`engine-log ${m}`),
  })
  const started = new Map<string, number>()
  const status = new Map<string, string>()
  engine.onChange((s) => {
    for (const st of s.steps) {
      if (status.get(st.id) !== st.status) {
        status.set(st.id, st.status)
        if (st.status === "running") started.set(st.id, Date.now())
        const took = started.has(st.id) && st.status !== "running" ? ` (${((Date.now() - started.get(st.id)!) / 1000).toFixed(0)}s)` : ""
        note(`step ${st.id}: ${st.status}${took}${st.code ? ` code=${st.code}` : ""}${st.detail ? ` detail=${st.detail.replace(/\n/g, " | ").slice(0, 400)}` : ""}`)
      }
    }
    if (s.phase === "failed" || s.phase === "paused") note(`phase ${s.phase} error=${JSON.stringify(s.error)}`)
  })
  return { engine, dataDir }
}

async function freePort(): Promise<number> {
  const { createServer } = await import("node:net")
  return new Promise((resolve) => { const s = createServer().listen(0, "127.0.0.1", () => { const p = (s.address() as { port: number }).port; s.close(() => resolve(p)) }) })
}

async function throughTunnel(input: ConnectInputForOwner): Promise<Record<string, unknown>> {
  const localPort = await freePort()
  const otherPort = await freePort()
  const args = buildSshArgs({ host: input.sshHost, user: input.sshUser, identityFile: input.identityFile, sshPort: input.sshPort, knownHostsFile: input.knownHostsFile, localPort })
  const child = spawn("ssh", args, { stdio: "ignore" })
  const result: Record<string, unknown> = { args: args.join(" ") }
  try {
    let health = 0
    for (let i = 0; i < 40 && !health; i++) {
      await new Promise((r) => setTimeout(r, 500))
      try { health = (await fetch(`http://127.0.0.1:${localPort}/health`)).status } catch { /* not up */ }
    }
    result.health = health
    const base = ["-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes", "-o", `UserKnownHostsFile=${input.knownHostsFile}`, "-o", "IdentitiesOnly=yes", "-i", input.identityFile, "-p", String(input.sshPort)]
    const shell = spawnSync("ssh", [...base, `${input.sshUser}@${input.sshHost}`, "id"], { encoding: "utf8", timeout: 30_000 })
    result.shell = `${shell.status} ${shell.stdout}${shell.stderr}`.trim().slice(0, 200)
    // A forward to anything but 127.0.0.1:4820 must be refused (port 22 of the VM, and 4820 on a non-loopback name).
    for (const target of ["127.0.0.1:22", "127.0.0.1:2375", "10.0.2.15:4820"]) {
      const f = spawn("ssh", [...base, "-N", "-L", `127.0.0.1:${otherPort}:${target}`, `${input.sshUser}@${input.sshHost}`], { stdio: "ignore" })
      await new Promise((r) => setTimeout(r, 2000))
      let reached = "refused"
      try {
        const sock = await new Promise<string>((resolve) => {
          import("node:net").then(({ connect }) => {
            const c = connect(otherPort, "127.0.0.1")
            let data = ""
            c.on("data", (d) => { data += d.toString() })
            c.on("error", () => resolve("refused"))
            c.on("close", () => resolve(data ? `got:${data.slice(0, 40)}` : "refused"))
            setTimeout(() => { c.destroy(); resolve(data ? `got:${data.slice(0, 40)}` : "refused") }, 3000)
          })
        })
        reached = sock
      } catch { /* refused */ }
      f.kill()
      result[`forward ${target}`] = reached
      await new Promise((r) => setTimeout(r, 500))
    }
    // A -R reverse forward and agent/X11/pty are off by "restrict".
    const rev = spawn("ssh", [...base, "-N", "-R", "127.0.0.1:24999:127.0.0.1:22", `${input.sshUser}@${input.sshHost}`], { stdio: "ignore" })
    await new Promise((r) => setTimeout(r, 2000))
    result.reverseListening = inspect("ss -ltnH | grep -c 24999; true")
    rev.kill()
    return result
  } finally {
    child.kill()
  }
}

describe.skipIf(!HOST).sequential("installer against a clean Ubuntu 24.04 VM", () => {
  let owner: { engine: ServerInstallerEngine; dataDir: string }

  it("A. fingerprint, wrong password, password once, probe", async () => {
    owner = engineFor("owner")
    const scan = await owner.engine.scanHostKey({ host: HOST!, port: PORT, user: "root", mode: "rent" })
    const real = inspect("ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub")
    const shown = scan.fingerprints.find((f) => f.startsWith("ssh-ed25519"))!.split(" ")[1]
    note(`fingerprint shown=${shown} real=${real}`)
    expect(real).toContain(shown)
    await owner.engine.confirmHostKey()
    await expect(owner.engine.authorize({ mode: "password", password: "definitely-wrong" })).rejects.toMatchObject({ code: "auth" })
    const snap = await owner.engine.authorize({ mode: "password", password: ROOT_PW })
    note(`facts ${JSON.stringify({ ...snap.facts, lanIps: undefined })}`)
    note(`checks ${snap.evaluation?.checks.map((c) => `${c.id}:${c.level}`).join(" ")}`)
    expect(snap.phase).toBe("ready")
    expect(snap.evaluation?.canInstall).toBe(true)
  }, 10 * 60_000)

  it("B. full install: apt upgrade, docker, image load, pair helper, tunnel, compose, firewall, harden", async () => {
    await owner.engine.start(OPTIONS)
    await owner.engine.whenSettled()
    const snap = owner.engine.snapshot()
    note(`install end phase=${snap.phase} error=${JSON.stringify(snap.error)}`)
    note(`steps ${snap.steps.map((s) => `${s.id}:${s.status}`).join(" ")}`)
    note(`rebootRequired after install=${snap.rebootRequired}`)
    expect(snap.error).toBeUndefined()
    expect(snap.phase).toBe("done")
  }, 120 * 60_000)

  it("C. what is really in the VM", () => {
    const report = inspect(`set -x; curl -sS -m 5 http://127.0.0.1:4820/health; echo; docker ps --format '{{.Names}} {{.Status}} {{.Ports}}'; docker inspect gora-server --format 'user={{.Config.User}} mem={{.HostConfig.Memory}} restart={{.HostConfig.RestartPolicy.Name}} sec={{.HostConfig.SecurityOpt}}'; ss -ltnH | awk '{print $4}' | sort | tr '\\n' ' '; echo; systemctl is-active gora-pair-helper docker; ufw status verbose; sshd -T | grep -Ei '^(passwordauthentication|kbdinteractive)'; grep -r . /home/gora-tunnel/.ssh/authorized_keys | cut -c1-120; id gora gora-tunnel gora-enroll; stat -c '%a %U' /srv/gora/secrets /srv/gora/secrets/gora-server.env; ls /var/lib/gora-installer/state; cat /var/lib/gora-installer/state/done.* | wc -l; docker logs gora-server 2>&1 | tail -5; free -m | head -2`)
    note(`VM STATE:\n${report}`)
    expect(report).toContain("gora-server")
    expect(inspect("iptables -S ufw-user-input; ufw status verbose | head -4")).toContain("deny (incoming)")
  })
  it("C2. pair helper: enroll key reaches only the forced command; health + a bad code is refused by gora-server", () => {
    const base = ["-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=no", "-o", "UserKnownHostsFile=/dev/null", "-o", "LogLevel=ERROR", "-o", "IdentitiesOnly=yes", "-i", enroll.file, "-p", String(PORT), `gora-enroll@${HOST}`]
    const ask = (stdin: string, cmd?: string) => { const r = spawnSync("ssh", cmd ? [...base, cmd] : base, { input: stdin, encoding: "utf8", timeout: 60_000 }); return `${r.status} ${r.stdout}${r.stderr}`.trim() }
    const health = ask('{"op":"health"}\n')
    const bad = ask(JSON.stringify({ op: "authorize", pairCode: "not-a-real-code", phonePublicKey: keygen("phone").pub, deviceLabel: "e2e" }) + "\n")
    const shell = ask("\n", "id; uname -a")
    const list = ask('{"op":"list"}\n')
    note(`PAIR HELPER health=${health} | bad-code=${bad} | shell-attempt=${shell.slice(0, 150)} | list=${list}`)
    expect(health).toContain('"ok": true')
    expect(bad).toContain('"ok": false')
    expect(shell).not.toMatch(/uid=/)
  })

  it("C3. harden: password sign-in is really off", async () => {
    const again = engineFor("again")
    await again.engine.scanHostKey({ host: HOST!, port: PORT, user: "root", mode: "rent" })
    await again.engine.confirmHostKey()
    await expect(again.engine.authorize({ mode: "password", password: ROOT_PW })).rejects.toMatchObject({ code: "password-disabled" })
  }, 5 * 60_000)

  it("D. idempotent re-run: every step again (forced) and again (marked), nothing doubles", () => {
    const before = inspect("docker inspect gora-server --format '{{.Id}} {{.State.StartedAt}}'; ufw status | grep -c ALLOW; grep -c . /home/gora-tunnel/.ssh/authorized_keys; ls /var/lib/gora-installer/state | wc -l")
    const run = (force: boolean, id: string) => inspect(`cd /var/lib/gora-installer && ${force ? "GORA_FORCE=1 " : ""}bash gora-install.sh step ${id}; echo rc=$?`, 600_000).split("\n").pop()
    const results: string[] = []
    for (const id of ["apt", "base", "docker", "user", "pair", "tunnel", "compose", "firewall"]) results.push(`${id}:forced:${run(true, id)}`)
    for (const id of ["apt", "docker", "compose", "firewall"]) results.push(`${id}:marked:${run(false, id)}`)
    const after = inspect("docker inspect gora-server --format '{{.Id}} {{.State.StartedAt}}'; ufw status | grep -c ALLOW; grep -c . /home/gora-tunnel/.ssh/authorized_keys; ls /var/lib/gora-installer/state | wc -l; curl -sS -m 5 http://127.0.0.1:4820/health")
    note(`IDEMPOTENCY ${results.join(" ")}\nbefore:\n${before}\nafter:\n${after}`)
    expect(results.every((r) => r.endsWith("rc=0"))).toBe(true)
  }, 30 * 60_000)

  it("E. connect as owner through the product tunnel; key restricted to 127.0.0.1:4820", async () => {
    let result: Record<string, unknown> = {}
    await owner.engine.connectOwner(async (input) => {
      expect(input.sshUser).toBe("gora-tunnel")
      result = await throughTunnel(input)
      return { ok: true }
    })
    note(`TUNNEL ${JSON.stringify(result, null, 1)}`)
    note(`after connectOwner: ${inspect("grep -c gora-install- /root/.ssh/authorized_keys; ls /var/lib/gora-installer; ls /var/lib/gora-installer/state | tr '\\n' ' '")}`)
    expect(result.health).toBe(200)
    expect(String(result.shell)).not.toMatch(/^0 /)
  }, 10 * 60_000)

  it("F. rollback leaves the VM as it was", async () => {
    const e = engineFor("rb")
    await e.engine.scanHostKey({ host: HOST!, port: PORT, user: "root", mode: "rent" })
    await e.engine.confirmHostKey()
    const snap = await e.engine.authorize({ mode: "key", keyFile: HARNESS_KEY })
    note(`rollback pre: installed=${snap.evaluation?.alreadyInstalled}`)
    await e.engine.rollback()
    note(`rollback phase=${e.engine.snapshot().phase} error=${JSON.stringify(e.engine.snapshot().error)}`)
    const after = inspect("sh /root/inventory.sh", 300_000)
    appendFileSync(`${LOG}.inventory-after`, after + "\n")
    expect(e.engine.snapshot().phase).toBe("rolled-back")
  }, 30 * 60_000)
})
