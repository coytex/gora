/** ed25519 key generation and pasted-key validation (design §2.4). Key material never reaches argv or logs. */
import { createHash } from "node:crypto"
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import type { SpawnLike } from "../ssh/supervisor"
import { runProcess } from "./exec"

export interface KeygenOptions {
  dataDir: string
  spawn?: SpawnLike
}

export interface GeneratedKeyPair {
  privateKeyPem: string
  publicKey: string
  fingerprint: string
}

export class KeyError extends Error {
  constructor(readonly code: "passphrase" | "invalid" | "spawn-failed", message: string) {
    super(message)
    this.name = "KeyError"
  }
}

/** `SHA256:<base64 no padding>` of an OpenSSH public key line or known_hosts key blob. */
export function fingerprintOfBlob(base64Blob: string): string {
  const digest = createHash("sha256").update(Buffer.from(base64Blob, "base64")).digest("base64").replace(/=+$/, "")
  return `SHA256:${digest}`
}

export function fingerprintOfPublicKey(publicKey: string): string {
  const fields = publicKey.trim().split(/\s+/)
  if (fields.length < 2) throw new KeyError("invalid", "Not an OpenSSH public key")
  return fingerprintOfBlob(fields[1])
}

async function tmpDir(dataDir: string): Promise<string> {
  const base = join(dataDir, "tmp")
  await mkdir(base, { recursive: true, mode: 0o700 })
  await chmod(base, 0o700)
  return mkdtemp(join(base, "key-"))
}

function sanitizeComment(name: string): string {
  return `gora-${name.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 48)}`
}

export async function generateKeyPair(serverName: string, opts: KeygenOptions): Promise<GeneratedKeyPair> {
  const dir = await tmpDir(opts.dataDir)
  try {
    const keyFile = join(dir, "key")
    const res = await runProcess(
      "ssh-keygen",
      ["-q", "-t", "ed25519", "-N", "", "-C", sanitizeComment(serverName), "-f", keyFile],
      { spawn: opts.spawn, timeoutMs: 30_000 },
    )
    if (res.spawnError || res.exitCode !== 0) {
      throw new KeyError("spawn-failed", `ssh-keygen failed${res.spawnError ? `: ${res.spawnError}` : ""}`)
    }
    const privateKeyPem = await readFile(keyFile, "utf8")
    const publicKey = (await readFile(`${keyFile}.pub`, "utf8")).trim()
    return { privateKeyPem, publicKey, fingerprint: fingerprintOfPublicKey(publicKey) }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

/** Normalise a pasted private key (CRLF, missing trailing newline). */
export function normalizePrivateKey(pem: string): string {
  return `${pem.replace(/\r\n?/g, "\n").trim()}\n`
}

/** Validates with `ssh-keygen -y`; refuses passphrase-protected or malformed keys. */
export async function validatePrivateKey(
  privateKeyPem: string,
  opts: KeygenOptions,
): Promise<{ privateKeyPem: string; publicKey: string; fingerprint: string }> {
  const normalized = normalizePrivateKey(privateKeyPem)
  if (!/^-----BEGIN [A-Z ]*PRIVATE KEY-----\n/.test(normalized)) {
    throw new KeyError("invalid", "That does not look like a private key (expected an OpenSSH PEM block)")
  }
  const dir = await tmpDir(opts.dataDir)
  try {
    const keyFile = join(dir, "key")
    await writeFile(keyFile, normalized, { mode: 0o600 })
    await chmod(keyFile, 0o600)
    // -P "" makes an encrypted key fail fast instead of prompting.
    const res = await runProcess("ssh-keygen", ["-y", "-P", "", "-f", keyFile], { spawn: opts.spawn, timeoutMs: 15_000 })
    if (res.spawnError) throw new KeyError("spawn-failed", `ssh-keygen could not be started: ${res.spawnError}`)
    const stderr = res.stderr.toString("utf8")
    if (res.exitCode !== 0) {
      if (/passphrase/i.test(stderr)) {
        throw new KeyError("passphrase", "Passphrase-protected keys are not supported; use a key without a passphrase")
      }
      throw new KeyError("invalid", "The private key is malformed or unreadable")
    }
    const publicKey = res.stdout.toString("utf8").trim().split("\n")[0] ?? ""
    return { privateKeyPem: normalized, publicKey, fingerprint: fingerprintOfPublicKey(publicKey) }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
