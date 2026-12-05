/** A scripted machine behind the `SshTransport` interface: understands exactly the commands the engine sends. */
import { readFileSync } from "node:fs"
import { LOG_MARK } from "../remote"
import type { ExecOptions, ExecOutcome, HostKeyScan, SshAuth, SshEndpoint, SshTransport } from "../ssh-transport"

export const HOST_KEY_LINE = "[203.0.113.10]:2222 ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGoraTestHostKeyAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
export const OTHER_HOST_KEY_LINE = "[203.0.113.10]:2222 ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIAnotherHostKeyBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB"

export const GOOD_PROBE = [
  "os_id=ubuntu", "os_version=24.04", "os_name=Ubuntu 24.04 LTS", "arch=x86_64", "cpus=4", "mem_mb=7900", "disk_free_gb=71",
  "virt=kvm", "container=none", "systemd=1", "cgroup2=1", "internet=1", "docker=0", "busy_ports=80 443", "gora_installed=0",
  "reboot_required=1", "sleep_possible=0", "laptop=0", "mac=aa:bb:cc:dd:ee:ff", "lan_ips=192.168.1.20", "hostname=box", "ssh_port=2222",
  "tailscale=absent", "cloudflared=0", "wireguard=0", "swap_mb=0",
].join("\n")

export interface StepScript {
  /** How many status polls the step stays "running". */
  polls?: number
  failRc?: number
  failLog?: string
}

export class FakeHost implements SshTransport {
  password = "correct horse"
  passwordLogin = true
  userKeyFile: string | null = null
  down = false
  uname = "Linux"
  probe = GOOD_PROBE
  hostKeyLines = [HOST_KEY_LINE]
  bootstrapCode = "BOOTSTRAP-CODE-0123456789abcdef"
  /** A restart of gora-server issues a new code (as the real server does when nobody has redeemed the old one). */
  rotateCodeOnRestart = false
  /** Bootstrap code file appears only after this many read attempts (a server that is slow to start). */
  codeAfterReads = 0
  stepScripts: Record<string, StepScript> = {}
  authorized = new Set<string>()
  files = new Map<string, string>()
  calls: Array<{ auth: SshAuth; command: string; stdin?: string }> = []
  events: string[] = []
  launches: string[] = []
  statusLost = 0
  private running = new Map<string, number>()
  private marks = new Map<string, string>()
  private reads = 0
  private log: string[] = []

  async scanHostKeys(): Promise<HostKeyScan> {
    return { lines: this.hostKeyLines, fingerprints: this.hostKeyLines.map((l) => `ssh-ed25519 SHA256:${l.split(" ")[2].slice(0, 12)}`) }
  }

  private out(stdout = "", code = 0, stderr = ""): ExecOutcome {
    return { code, stdout, stderr, timedOut: false }
  }

  async exec(_endpoint: SshEndpoint, auth: SshAuth, command: string, options: ExecOptions = {}): Promise<ExecOutcome> {
    const stdin = typeof options.stdin === "string" ? options.stdin : undefined
    this.calls.push({ auth, command, stdin })
    if (this.down) return this.out("", 255, "Connection closed by 203.0.113.10 port 2222")
    // authentication
    if (auth.password !== undefined) {
      if (!this.passwordLogin) return this.out("", 255, "root@203.0.113.10: Permission denied (publickey).")
      if (auth.password !== this.password) return this.out("", 255, "Permission denied, please try again.")
    } else if (auth.identityFile) {
      if (auth.identityFile === this.userKeyFile) { /* the owner's own key */ } else {
        let blob = ""
        try { blob = readFileSync(`${auth.identityFile}.pub`, "utf8").split(/\s+/)[1] } catch { /* missing */ }
        if (!this.authorized.has(blob)) return this.out("", 255, "root@203.0.113.10: Permission denied (publickey).")
      }
    }
    // commands (the engine wraps scripts in sh -c with one level of quoting)
    const plain = command.split("'\\''").join("'")
    if (command.includes("GORA_KEY_OK")) {
      if (this.uname !== "Linux") return this.out(`GORA_KIND=${this.uname}\n`)
      const blob = /grep -qF '([^']+)'/.exec(plain)?.[1]
      if (blob) this.authorized.add(blob)
      return this.out("GORA_KEY_OK\n")
    }
    if (command.includes("grep -vF")) {
      const blob = /grep -vF '([^']+)'/.exec(plain)?.[1]
      if (blob) this.authorized.delete(blob)
      this.events.push("revoke-admin-key")
      return this.out("done\n")
    }
    if (command === "echo GORA_OK") return this.out("GORA_OK\n")
    if (command.includes("id -u")) return this.out("0\n")
    if (command.includes("-- probe")) return this.out(this.probe + "\n")
    const move = /mv '[^']+\.tmp' '([^']+)'/.exec(plain)
    if (move && stdin !== undefined) { this.files.set(move[1], stdin); return this.out() }
    if (command.includes("image.tar") && command.includes("cat >")) { this.files.set("image.tar", "tar"); this.events.push("image-upload"); return this.out() }
    const unit = /--unit=gora-install-(\w+)/.exec(command)
    if (unit) {
      const id = unit[1]
      this.launches.push(id)
      this.running.set(id, 0)
      this.marks.delete(`failed.${id}`)
      this.marks.set(`running.${id}`, "1")
      return this.out()
    }
    if (command.includes("status; echo")) {
      if (this.statusLost > 0) { this.statusLost -= 1; return this.out("", 255, "Connection closed by 203.0.113.10 port 2222") }
      for (const [id, polls] of this.running) {
        const script = this.stepScripts[id] ?? {}
        if (polls + 1 >= (script.polls ?? 1)) {
          this.running.delete(id)
          this.marks.delete(`running.${id}`)
          if (script.failRc) { this.marks.set(`failed.${id}`, String(script.failRc)); this.log.push(script.failLog ?? `step ${id}: failed`) } else { this.marks.set(`done.${id}`, "1"); this.log.push(`step ${id}: done`) }
        } else this.running.set(id, polls + 1)
      }
      const lines = [...this.marks].map(([k, v]) => `${k}=${v}`).join("\n")
      return this.out(`${lines}\n${LOG_MARK}\n${this.log.slice(-40).join("\n")}\n`)
    }
    if (command.includes("read-code")) {
      this.reads += 1
      return this.reads > this.codeAfterReads ? this.out(`${this.bootstrapCode}\n`) : this.out("no-code\n", 1)
    }
    for (const word of ["complete", "cleanup", "rollback", "unharden", "tailscale-status", "systemctl reboot", "docker restart"]) {
      if (command.includes(word)) {
        this.events.push(word)
        if (word === "docker restart" && this.rotateCodeOnRestart) this.bootstrapCode = `${this.bootstrapCode}-NEW`
        if (word === "tailscale-status") return this.out("state=Running\nip=100.64.0.7\ndns=gora.tail1234.ts.net\nurl=\n")
        return this.out()
      }
    }
    if (command.includes("tail -n") && command.includes("install.log")) return this.out(`${this.log.join("\n")}\n`)
    return this.out("", 127, `unexpected command: ${command.slice(0, 80)}`)
  }
}
