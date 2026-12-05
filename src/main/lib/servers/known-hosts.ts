/** Host-key scan and pinning (design §2.4). Never pins implicitly. */
import { chmod, mkdir, writeFile } from "node:fs/promises"
import { dirname } from "node:path"
import type { SpawnLike } from "../ssh/supervisor"
import { runProcess } from "./exec"
import { fingerprintOfBlob } from "./keygen"
import { knownHostsPath, shQuote } from "./ssh-args"

const KEY_TYPES = "ed25519,ecdsa,rsa"
const HOST_FIELD = /^[^\s@#|][^\s]*$/

export interface ScanResult {
  lines: string[]
  /** e.g. `ssh-ed25519 SHA256:abc…` for the owner to confirm. */
  fingerprints: string[]
}

export class HostKeyError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "HostKeyError"
  }
}

/** Accept plain `host keytype base64` lines only; reject markers (@cert-authority/@revoked), comments, hashed junk. */
export function parseKnownHostsLines(text: string): string[] {
  const lines: string[] = []
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith("#")) continue
    const fields = line.split(/\s+/)
    if (fields.length < 3 || fields.length > 4 || line.startsWith("@") || !HOST_FIELD.test(fields[0]) || !/^[a-z0-9@.-]+$/i.test(fields[1]) || !/^[A-Za-z0-9+/=]+$/.test(fields[2])) {
      throw new HostKeyError("Malformed host key line")
    }
    lines.push(fields.slice(0, 3).join(" "))
  }
  return lines
}

export function fingerprintsOf(lines: readonly string[]): string[] {
  return lines.map((line) => {
    const [, type, blob] = line.split(/\s+/)
    return `${type} ${fingerprintOfBlob(blob)}`
  })
}

export interface ScanOptions {
  spawn?: SpawnLike
  /** Run a shell command on the jump host (for `via` servers). */
  execOnVia?: (command: string) => Promise<{ exitCode: number | null; stdout: string; stderr: string }>
}

export async function scanHostKeys(host: string, port: number, opts: ScanOptions = {}): Promise<ScanResult> {
  let stdout: string
  if (opts.execOnVia) {
    const res = await opts.execOnVia(`ssh-keyscan -p ${Number(port)} -T 10 -t ${KEY_TYPES} ${shQuote(host)}`)
    if (res.exitCode !== 0) throw new HostKeyError(`Host key scan failed${res.stderr ? `: ${res.stderr.trim().split("\n").pop()}` : ""}`)
    stdout = res.stdout
  } else {
    const res = await runProcess("ssh-keyscan", ["-p", String(port), "-T", "10", "-t", KEY_TYPES, host], { spawn: opts.spawn, timeoutMs: 30_000 })
    if (res.spawnError) throw new HostKeyError(`ssh-keyscan could not be started: ${res.spawnError}`)
    if (res.exitCode !== 0) throw new HostKeyError("Host key scan failed")
    stdout = res.stdout.toString("utf8")
  }
  const lines = parseKnownHostsLines(stdout)
  if (lines.length === 0) throw new HostKeyError(`No host keys returned by ${host}:${port}`)
  return { lines, fingerprints: fingerprintsOf(lines) }
}

/** Writes the per-server known_hosts (0600) and returns its path. */
export async function writeKnownHostsFile(dataDir: string, serverId: string, lines: readonly string[]): Promise<string> {
  const path = knownHostsPath(dataDir, serverId)
  const clean = parseKnownHostsLines(lines.join("\n"))
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  await writeFile(path, `${clean.join("\n")}\n`, { mode: 0o600 })
  await chmod(path, 0o600)
  return path
}
