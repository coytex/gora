/** Pure argument-vector builders for the Connected Servers SSH layer (design §2.1). */
import { createHash } from "node:crypto"
import { join } from "node:path"
import { sshSpawnEnv } from "../ssh/supervisor"

export interface SshEndpoint {
  user: string
  host: string
  port?: number
}

export interface ViaHop extends SshEndpoint {
  /** The jump host's own ControlPath. */
  ctlPath: string
}

/** Single-quote a shell operand: `'…'\''…'`. */
export function shQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

/** `${dataDir}/servers/ctl/<12 hex of sha256(serverId)>` (unix socket paths cap ~104 bytes). */
export function controlPath(dataDir: string, serverId: string): string {
  return join(dataDir, "servers", "ctl", createHash("sha256").update(serverId).digest("hex").slice(0, 12))
}

export function identityPath(dataDir: string, serverId: string): string {
  return join(dataDir, "servers", "keys", serverId)
}

export function knownHostsPath(dataDir: string, serverId: string): string {
  return join(dataDir, "servers", "known_hosts", serverId)
}

/** Exactly the vars ssh needs, never the full process environment (the shared SSH spawn env). */
export function sshEnv(home?: string): NodeJS.ProcessEnv {
  return sshSpawnEnv(home)
}

function commonOptions(knownHosts: string): string[] {
  return [
    "-o", "BatchMode=yes",
    "-o", "StrictHostKeyChecking=yes",
    "-o", `UserKnownHostsFile=${knownHosts}`,
    "-o", "GlobalKnownHostsFile=/dev/null",
    "-o", "IdentitiesOnly=yes",
    "-o", "ConnectTimeout=15",
    "-o", "ServerAliveInterval=10",
    "-o", "ServerAliveCountMax=3",
    "-o", "LogLevel=ERROR",
  ]
}

function dest(e: SshEndpoint): string {
  return `${e.user}@${e.host}`
}

/** ProxyCommand value that tunnels through the jump host's master. */
export function buildProxyCommand(via: ViaHop): string {
  const parts = ["ssh", "-S", shQuote(via.ctlPath), "-o", "ControlMaster=no", "-W", "%h:%p"]
  if (via.port !== undefined) parts.push("-p", String(via.port))
  parts.push(dest(via))
  return parts.join(" ")
}

export function buildMasterArgs(t: SshEndpoint & {
  ctlPath: string
  identityFile: string
  knownHostsFile: string
  via?: ViaHop | null
}): string[] {
  const args = ["-M", "-N", "-S", t.ctlPath, "-o", "ControlPersist=no", ...commonOptions(t.knownHostsFile), "-i", t.identityFile]
  if (t.port !== undefined) args.push("-p", String(t.port))
  if (t.via) args.push("-o", `ProxyCommand=${buildProxyCommand(t.via)}`)
  args.push(dest(t))
  return args
}

export function buildExecArgs(t: SshEndpoint & { ctlPath: string; command: string }): string[] {
  return ["-S", t.ctlPath, "-o", "ControlMaster=no", "-o", "BatchMode=yes", "-o", "LogLevel=ERROR", dest(t), "--", t.command]
}

export function buildCheckArgs(t: SshEndpoint & { ctlPath: string }): string[] {
  return ["-S", t.ctlPath, "-O", "check", dest(t)]
}

export function buildExitArgs(t: SshEndpoint & { ctlPath: string }): string[] {
  return ["-S", t.ctlPath, "-O", "exit", dest(t)]
}

export function buildForwardArgs(
  t: SshEndpoint & { ctlPath: string; localPort: number; remoteHost: string; remotePort: number; op: "forward" | "cancel" },
): string[] {
  return ["-S", t.ctlPath, "-O", t.op, "-L", `127.0.0.1:${t.localPort}:${t.remoteHost}:${t.remotePort}`, dest(t)]
}

export function buildScpArgs(t: SshEndpoint & {
  ctlPath: string
  direction: "upload" | "download"
  localPath: string
  remotePath: string
  recursive?: boolean
}): string[] {
  const args = ["-o", `ControlPath=${t.ctlPath}`, "-o", "ControlMaster=no", "-o", "BatchMode=yes", "-o", "LogLevel=ERROR"]
  if (t.recursive) args.push("-r")
  if (t.port !== undefined) args.push("-P", String(t.port))
  const remote = `${dest(t)}:${t.remotePath}`
  args.push("--", ...(t.direction === "upload" ? [t.localPath, remote] : [remote, t.localPath]))
  return args
}
