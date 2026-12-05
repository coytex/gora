/** Hardware minimums, recommended specs and the pure evaluation of a probed machine (design §7, screens 4a and 4d). */
import type { HostCheck, HostEvaluation, HostFacts, HostOs } from "./types"

export interface SpecTier {
  id: "trial" | "solo" | "team"
  cpus: number
  ramGb: number
  diskGb: number
}

/** The design's table. The numbers are estimates until they are confirmed on clean VPS runs. */
export const SPEC_TIERS: readonly SpecTier[] = [
  { id: "trial", cpus: 2, ramGb: 4, diskGb: 40 },
  { id: "solo", cpus: 4, ramGb: 8, diskGb: 80 },
  { id: "team", cpus: 8, ramGb: 16, diskGb: 160 },
]

/** Stop below these. MemTotal is a little under the nominal size, hence 1.8 GB for "2 GB". */
export const MIN_MEM_MB = 1800
export const MIN_DISK_GB = 20
export const GORA_PORT = 4820

const SUPPORTED: Record<string, string[]> = { ubuntu: ["22.04", "24.04"], debian: ["12"] }
const MIN_MAJOR: Record<string, number> = { ubuntu: 22, debian: 12 }

export function osFamily(id: string | undefined): HostOs {
  if (id === "ubuntu") return "ubuntu"
  if (id === "debian") return "debian"
  return "other-linux"
}

/** `uname -s` / `ver` output of a login shell, as the engine reads it before the probe. */
export function detectHostKind(output: string): HostOs {
  const text = output.trim()
  if (/^Linux\b/i.test(text)) return "other-linux"
  if (/^Darwin\b/i.test(text)) return "macos"
  if (/windows|microsoft|^MINGW|^CYGWIN|^MSYS/i.test(text)) return "windows"
  return "unknown"
}

function majorOf(version: string | undefined): number {
  return Number.parseInt((version ?? "").split(".")[0] ?? "", 10)
}

/** Which tier the machine reaches (`none` below the trial tier). */
export function tierOf(facts: Pick<HostFacts, "cpus" | "memMb" | "diskFreeGb">): HostEvaluation["tier"] {
  let reached: HostEvaluation["tier"] = "none"
  for (const tier of SPEC_TIERS) {
    const mem = (facts.memMb ?? 0) >= tier.ramGb * 1024 * 0.9
    if ((facts.cpus ?? 0) >= tier.cpus && mem && (facts.diskFreeGb ?? 0) >= tier.diskGb * 0.5) reached = tier.id
  }
  return reached
}

/**
 * Screen 4d. `own` relaxes the "public IP" idea (a machine in the home network has none) and adds the sleep
 * warning; everything else is the same hard stop list for a rented and an own machine.
 */
export function evaluateHost(facts: HostFacts, options: { own: boolean }): HostEvaluation {
  const checks: HostCheck[] = []
  const stop = (check: HostCheck) => checks.push({ ...check, level: "stop" })

  if (facts.os === "macos") {
    stop({ id: "hostMac", level: "stop" })
    return { checks, canInstall: false, alreadyInstalled: false, tier: "none" }
  }
  if (facts.os === "windows") {
    stop({ id: "hostWindows", level: "stop" })
    return { checks, canInstall: false, alreadyInstalled: false, tier: "none" }
  }

  const name = facts.osName || `${facts.osId ?? "Linux"} ${facts.osVersion ?? ""}`.trim()
  const family = osFamily(facts.osId)
  if (family === "other-linux") {
    stop({ id: "osUnsupported", level: "stop", params: { name } })
  } else if ((SUPPORTED[family] ?? []).includes(facts.osVersion ?? "")) {
    checks.push({ id: "os", level: "ok", params: { name, arch: facts.arch ?? "" } })
  } else if (majorOf(facts.osVersion) >= (MIN_MAJOR[family] ?? Infinity)) {
    checks.push({ id: "osUntested", level: "warn", params: { name } })
  } else {
    stop({ id: "osUnsupported", level: "stop", params: { name } })
  }

  if (facts.arch && !/^(x86_64|amd64)$/.test(facts.arch)) stop({ id: "arch", level: "stop", params: { arch: facts.arch } })
  if (facts.container && facts.container !== "none") stop({ id: "virt", level: "stop", params: { virt: facts.container } })
  else if (facts.virt && /^(openvz|lxc|lxc-libvirt|systemd-nspawn)$/.test(facts.virt)) stop({ id: "virt", level: "stop", params: { virt: facts.virt } })
  if (!facts.systemd) stop({ id: "systemd", level: "stop" })
  if (!facts.cgroup2) stop({ id: "cgroup", level: "stop" })

  const memGb = Math.round(((facts.memMb ?? 0) / 1024) * 10) / 10
  if ((facts.memMb ?? 0) < MIN_MEM_MB) stop({ id: "memoryLow", level: "stop", params: { gb: memGb } })
  else if ((facts.memMb ?? 0) < 3600) checks.push({ id: "memory", level: "warn", params: { gb: memGb } })
  else checks.push({ id: "memory", level: "ok", params: { gb: memGb } })

  const disk = facts.diskFreeGb ?? 0
  if (disk < MIN_DISK_GB) stop({ id: "diskLow", level: "stop", params: { gb: disk, need: MIN_DISK_GB - disk } })
  else checks.push({ id: "disk", level: disk < 40 ? "warn" : "ok", params: { gb: disk } })

  if (!facts.internet) stop({ id: "internet", level: "stop" })
  if (facts.busyPorts.includes(GORA_PORT)) stop({ id: "port4820", level: "stop" })
  const others = facts.busyPorts.filter((port) => port !== GORA_PORT)
  if (others.length) checks.push({ id: "otherServices", level: "warn", params: { ports: others.join(", ") } })

  if (!facts.isRoot && !facts.sudoOk) stop({ id: "admin", level: "stop" })
  if (facts.rebootRequired) checks.push({ id: "reboot", level: "warn" })
  if (options.own && facts.sleepPossible) checks.push({ id: "sleep", level: "warn", params: { laptop: facts.laptop ? 1 : 0 } })
  if (facts.goraInstalled) checks.push({ id: "installed", level: "stop" })

  const blockers = checks.filter((check) => check.level === "stop")
  return {
    checks,
    canInstall: blockers.length === 0,
    alreadyInstalled: facts.goraInstalled,
    tier: tierOf(facts),
  }
}

/** Parse `key=value` lines of `gora-install.sh probe` into facts (the shell-side counterpart is deploy/installer). */
export function parseProbe(output: string, extra: { isRoot: boolean; sudoOk: boolean; kind?: HostOs }): HostFacts {
  const map = new Map<string, string>()
  for (const line of output.split(/\r?\n/)) {
    const at = line.indexOf("=")
    if (at > 0) map.set(line.slice(0, at).trim(), line.slice(at + 1).trim())
  }
  const num = (key: string): number | undefined => {
    const value = Number.parseInt(map.get(key) ?? "", 10)
    return Number.isFinite(value) ? value : undefined
  }
  const flag = (key: string) => map.get(key) === "1"
  const osId = map.get("os_id") || undefined
  const tailscale = map.get("tailscale")
  return {
    os: extra.kind && extra.kind !== "other-linux" ? extra.kind : osFamily(osId),
    osId,
    osVersion: map.get("os_version") || undefined,
    osName: map.get("os_name") || undefined,
    arch: map.get("arch") || undefined,
    cpus: num("cpus"),
    memMb: num("mem_mb"),
    diskFreeGb: num("disk_free_gb"),
    virt: map.get("virt") || undefined,
    container: map.get("container") || undefined,
    systemd: flag("systemd"),
    cgroup2: flag("cgroup2"),
    internet: flag("internet"),
    dockerInstalled: flag("docker"),
    busyPorts: (map.get("busy_ports") ?? "").split(/\s+/).map((p) => Number.parseInt(p, 10)).filter(Number.isFinite),
    goraInstalled: flag("gora_installed"),
    rebootRequired: flag("reboot_required"),
    sleepPossible: flag("sleep_possible"),
    laptop: flag("laptop"),
    mac: map.get("mac") || undefined,
    lanIps: (map.get("lan_ips") ?? "").split(",").map((ip) => ip.trim()).filter(Boolean),
    hostname: map.get("hostname") || undefined,
    sshPort: num("ssh_port"),
    tailscale: tailscale === "running" ? "running" : tailscale === "installed" ? "installed" : "absent",
    cloudflared: flag("cloudflared"),
    wireguard: flag("wireguard"),
    swapMb: num("swap_mb"),
    isRoot: extra.isRoot,
    sudoOk: extra.sudoOk,
  }
}
