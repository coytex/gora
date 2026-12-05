/** Server installer (design stage 2): the types the desktop main process and the installer screens share. */

export type InstallerMode = "rent" | "own"

export type HostOs = "ubuntu" | "debian" | "other-linux" | "macos" | "windows" | "unknown"

/** What the read-only probe found on the machine. Everything is optional: an old probe may miss a fact. */
export interface HostFacts {
  os: HostOs
  osId?: string
  osVersion?: string
  osName?: string
  arch?: string
  cpus?: number
  memMb?: number
  diskFreeGb?: number
  /** `none`, `kvm`, `openvz`, `lxc`, ... */
  virt?: string
  /** `none` unless the machine is itself a container. */
  container?: string
  systemd: boolean
  cgroup2: boolean
  internet: boolean
  dockerInstalled: boolean
  busyPorts: number[]
  goraInstalled: boolean
  rebootRequired: boolean
  sleepPossible: boolean
  laptop: boolean
  mac?: string
  lanIps: string[]
  hostname?: string
  sshPort?: number
  tailscale: "absent" | "installed" | "running"
  cloudflared: boolean
  wireguard: boolean
  swapMb?: number
  isRoot: boolean
  sudoOk: boolean
}

export type CheckLevel = "ok" | "warn" | "stop"

/** One line of screen 4d. `id` selects the translated text, `params` fill it. */
export interface HostCheck {
  id:
    | "os"
    | "osUntested"
    | "osUnsupported"
    | "hostMac"
    | "hostWindows"
    | "arch"
    | "virt"
    | "cgroup"
    | "systemd"
    | "memory"
    | "memoryLow"
    | "disk"
    | "diskLow"
    | "internet"
    | "port4820"
    | "otherServices"
    | "installed"
    | "admin"
    | "reboot"
    | "sleep"
  level: CheckLevel
  params?: Record<string, string | number>
}

export interface HostEvaluation {
  checks: HostCheck[]
  canInstall: boolean
  /** Gora is already on this machine: connect to it, never install over it. */
  alreadyInstalled: boolean
  tier: "none" | "trial" | "solo" | "team"
}

export type InstallStepId =
  | "apt"
  | "base"
  | "docker"
  | "user"
  | "image"
  | "pair"
  | "tunnel"
  | "compose"
  | "firewall"
  | "keepawake"
  | "tailscale"
  | "harden"
  | "finish"

export type StepStatus = "pending" | "running" | "done" | "skipped" | "failed"

export interface InstallStepState {
  id: InstallStepId
  status: StepStatus
  /** Error code of a failed step (maps to the failure table of screen 4e). */
  code?: InstallFailureCode
  detail?: string
}

export type InstallFailureCode =
  | "connection-lost"
  | "busy-updates"
  | "apt-failed"
  | "image-download"
  | "image-verify"
  | "no-space"
  | "not-started"
  | "no-code"
  | "step-failed"
  | "cancelled"

export type RemoteAccess = "none" | "tailscale" | "cloudflared" | "wireguard"

export interface InstallOptions {
  upgradePackages: boolean
  firewall: boolean
  disablePasswordLogin: boolean
  /** Own machine: stop it from going to sleep. */
  keepAwake: boolean
  remoteAccess: RemoteAccess
}

export const DEFAULT_INSTALL_OPTIONS: InstallOptions = {
  upgradePackages: true,
  firewall: false,
  disablePasswordLogin: false,
  keepAwake: false,
  remoteAccess: "none",
}

export type AuthMode = "password" | "key"

export interface InstallTarget {
  host: string
  port: number
  user: string
  mode: InstallerMode
}

/** What the UI shows about a run; never contains a secret. */
export interface InstallSnapshot {
  phase: "idle" | "hostkey" | "authorizing" | "checking" | "ready" | "running" | "paused" | "failed" | "done" | "rolling-back" | "rolled-back"
  target: InstallTarget | null
  steps: InstallStepState[]
  /** Last lines of the host log, secrets removed. */
  logTail: string[]
  facts: HostFacts | null
  evaluation: HostEvaluation | null
  /** The address the desktop will connect through when it is done (after tailscale: the tailnet name). */
  connectHosts: Array<{ kind: "ssh" | "lan" | "tailscale"; host: string }>
  /** tailscale sign-in link shown to the owner while the step waits. */
  tailscaleLoginUrl?: string
  rebootRequired?: boolean
  /** This run only connects to a Gora that was already installed: rollback is not offered. */
  existing?: boolean
  error?: { code: InstallFailureCode; message: string }
}

export interface DiscoveredHost {
  host: string
  addresses: string[]
  port: number
  name: string
  /** `gora` advertises _gora._tcp; `ssh` is any machine with SSH. */
  service: "gora" | "ssh"
}

export type ReachState = "ok" | "refused" | "timeout" | "unresolved" | "unreachable"
