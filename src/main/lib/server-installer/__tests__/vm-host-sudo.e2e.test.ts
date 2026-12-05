/**
 * Second real-VM scenario (skipped unless GORA_VM_HOST is set): non-root admin with passwordless sudo, root login off,
 * keepAwake on, firewall and password hardening off, the app killed mid-install and resumed, a real reboot, the tunnel
 * after the reboot, rollback. Phases run in separate processes (GORA_S2_PHASE = a | b | c | d) sharing GORA_S2_DATA.
 */
import { spawn, spawnSync } from "node:child_process"
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import type { InstallOptions } from "../../../../shared/server-installer"
import { buildSshArgs } from "../../../server-connection/tunnel"
import { bundledAssets } from "../assets"
import { ServerInstallerEngine } from "../engine"
import { OpenSshTransport } from "../ssh-transport"

const HOST = process.env.GORA_VM_HOST
const PORT = Number(process.env.GORA_VM_PORT ?? 22222)
const USER = process.env.GORA_VM_USER ?? "ubuntu"
const PW = process.env.GORA_VM_PASSWORD ?? ""
const HARNESS_KEY = process.env.GORA_VM_HARNESS_KEY ?? ""
const DATA = process.env.GORA_S2_DATA ?? "/tmp/s2data"
const PHASE = process.env.GORA_S2_PHASE ?? ""
const LOG = process.env.GORA_VM_LOG ?? "/tmp/vm-s2.log"
const OPTIONS: InstallOptions = { upgradePackages: false, firewall: false, disablePasswordLogin: false, keepAwake: true, remoteAccess: "none" }
const t0 = Date.now()
const note = (line: string) => appendFileSync(LOG, `[${((Date.now() - t0) / 1000).toFixed(0).padStart(5)}s] [${PHASE}] ${line}\n`)
const sshBase = ["-o", "StrictHostKeyChecking=no", "-o", "UserKnownHostsFile=/dev/null", "-o", "LogLevel=ERROR", "-o", "BatchMode=yes", "-o", "ConnectTimeout=20", "-i", HARNESS_KEY, "-p", String(PORT)]
function inspect(command: string, timeout = 120_000): string {
  const out = spawnSync("ssh", [...sshBase, `${USER}@${HOST}`, "sudo -n sh -s"], { input: command + "\n", encoding: "utf8", timeout })
  return `${out.stdout}${out.stderr}`.trim()
}
mkdirSync(DATA, { recursive: true })
if (!existsSync(join(DATA, "enroll"))) spawnSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", join(DATA, "enroll"), "-C", "test-enroll"])
const enrollPub = readFileSync(join(DATA, "enroll.pub"), "utf8").trim()

function makeEngine(): ServerInstallerEngine {
  const engine = new ServerInstallerEngine({
    transport: new OpenSshTransport({ tmpDir: join(DATA, "tmp") }),
    dataDir: join(DATA, "owner"),
    assets: bundledAssets(),
    config: { image: { kind: "local-tar", ref: process.env.GORA_SERVER_IMAGE ?? "", tarPath: process.env.GORA_SERVER_IMAGE_TAR ?? "" }, enrollPublicKey: enrollPub },
    pollMs: 3000,
    log: (m) => note(`engine-log ${m}`),
  })
  const status = new Map<string, string>()
  engine.onChange((s) => {
    for (const st of s.steps) {
      if (status.get(st.id) !== st.status) {
        status.set(st.id, st.status)
        note(`step ${st.id}: ${st.status}${st.code ? ` code=${st.code}` : ""}${st.detail ? ` detail=${st.detail.replace(/\n/g, " | ").slice(0, 300)}` : ""}`)
        if (PHASE === "a" && st.id === "docker" && st.status === "running") { note("KILLING the app mid-install"); process.kill(process.pid, "SIGKILL") }
      }
    }
    if (s.phase === "failed" || s.phase === "paused") note(`phase ${s.phase} error=${JSON.stringify(s.error)}`)
  })
  return engine
}
const ph = (p: string) => it.skipIf(!HOST || PHASE !== p)

describe.sequential("installer, sudo admin + resume + reboot", () => {
  ph("a")("a. non-root password sign-in, probe, start, killed in docker step", async () => {
    const engine = makeEngine()
    const scan = await engine.scanHostKey({ host: HOST!, port: PORT, user: USER, mode: "own" })
    await engine.confirmHostKey()
    const snap = await engine.authorize({ mode: "password", password: PW })
    note(`facts isRoot=${snap.facts?.isRoot} sudoOk=${snap.facts?.sudoOk} checks=${snap.evaluation?.checks.map((c) => `${c.id}:${c.level}`).join(" ")} fp=${scan.fingerprints.length}`)
    expect(snap.evaluation?.canInstall).toBe(true)
    await engine.start(OPTIONS)
    await engine.whenSettled()
    note(`UNEXPECTED: finished without being killed phase=${engine.snapshot().phase}`)
  }, 30 * 60_000)

  ph("b")("b. resume after the kill and finish", async () => {
    const engine = makeEngine()
    const info = await engine.resumeInfo()
    note(`resumeInfo ${JSON.stringify(info)}`)
    expect(info).not.toBeNull()
    const snap = await engine.resume()
    note(`resumed phase=${snap.phase} steps=${snap.steps.map((s) => `${s.id}:${s.status}`).join(" ")}`)
    await engine.retry()
    await engine.whenSettled()
    const end = engine.snapshot()
    note(`end phase=${end.phase} error=${JSON.stringify(end.error)} steps=${end.steps.map((s) => `${s.id}:${s.status}`).join(" ")} reboot=${end.rebootRequired}`)
    expect(end.phase).toBe("done")
    note(`STATE:\n${inspect("curl -sS -m 5 http://127.0.0.1:4820/health; echo; docker ps --format \"{{.Names}} {{.Status}}\"; systemctl is-active gora-pair-helper docker; systemctl is-enabled docker gora-pair-helper; systemctl is-enabled sleep.target; ufw status | head -2; sshd -T | grep -i ^passwordauthentication; ls /var/lib/gora-installer/state | wc -l")}`)
  }, 60 * 60_000)

  ph("c")("c. real reboot: everything comes back, tunnel works", async () => {
    inspect("nohup sh -c \"sleep 2; systemctl reboot\" >/dev/null 2>&1 &")
    await new Promise((r) => setTimeout(r, 20_000))
    let up = ""
    for (let i = 0; i < 60 && !up.includes("healthy"); i++) {
      await new Promise((r) => setTimeout(r, 5_000))
      up = inspect("docker ps --format \"{{.Names}} {{.Status}}\" 2>&1; uptime -s", 30_000)
    }
    note(`after reboot: ${up.replace(/\n/g, " | ")}`)
    note(`AFTER REBOOT STATE:\n${inspect("curl -sS -m 5 http://127.0.0.1:4820/health; echo; systemctl is-active gora-pair-helper docker; systemctl is-enabled sleep.target; test -f /var/run/reboot-required && echo reboot-required-still")}`)
    expect(up).toContain("gora-server")
  }, 20 * 60_000)

  ph("e")("e. app restarted after the install: sign in with the installer key, connect to the running Gora, tunnel", async () => {
    const engine = makeEngine()
    await engine.scanHostKey({ host: HOST!, port: PORT, user: USER, mode: "own" })
    await engine.confirmHostKey({ reinstalled: true })
    const snap = await engine.authorize({ mode: "key", keyFile: HARNESS_KEY })
    note(`alreadyInstalled=${snap.evaluation?.alreadyInstalled}`)
    await engine.connectExisting()
    await engine.whenSettled()
    note(`connectExisting phase=${engine.snapshot().phase} error=${JSON.stringify(engine.snapshot().error)}`)
    let health = 0
    await engine.connectOwner(async (input) => {
      const localPort = 24820
      const child = spawn("ssh", buildSshArgs({ host: input.sshHost, user: input.sshUser, identityFile: input.identityFile, sshPort: input.sshPort, knownHostsFile: input.knownHostsFile, localPort }), { stdio: "ignore" })
      for (let i = 0; i < 40 && !health; i++) {
        await new Promise((r) => setTimeout(r, 500))
        try { health = (await fetch(`http://127.0.0.1:${localPort}/health`)).status } catch { /* not up */ }
      }
      child.kill()
      return { ok: true }
    })
    note(`tunnel health after reboot = ${health}`)
    expect(health).toBe(200)
  }, 20 * 60_000)

  ph("d")("d. rollback as sudo user (key), inventory", async () => {
    const engine = makeEngine()
    await engine.scanHostKey({ host: HOST!, port: PORT, user: USER, mode: "own" })
    await engine.confirmHostKey()
    await engine.authorize({ mode: "key", keyFile: HARNESS_KEY })
    await engine.rollback()
    note(`rollback phase=${engine.snapshot().phase} error=${JSON.stringify(engine.snapshot().error)}`)
    appendFileSync(`${LOG}.inventory-after`, inspect("sh /tmp/inventory.sh", 300_000) + "\n")
    expect(engine.snapshot().phase).toBe("rolled-back")
  }, 30 * 60_000)
})
