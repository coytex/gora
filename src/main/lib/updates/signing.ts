/**
 * Ed25519 release signing. Keys travel as raw bytes in base64: a public key is
 * 32 bytes, a signature 64 (the shape BouncyCastle / libsodium take on the
 * Android and desktop clients). The private key stays on the server as a
 * PKCS8 PEM file (`generateReleaseKey`), mode 0600, and is never printed.
 */
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify, type KeyObject } from "node:crypto"
import { chmodSync, closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, writeSync } from "node:fs"
import { join } from "node:path"

const SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex")

export function publicKeyFromRaw(base64: string): KeyObject {
  const raw = Buffer.from(base64.trim(), "base64")
  if (raw.length !== 32) throw new Error("public key must be 32 raw bytes in base64")
  return createPublicKey({ key: Buffer.concat([SPKI_PREFIX, raw]), format: "der", type: "spki" })
}

export function publicKeyToRaw(key: KeyObject): string {
  const der = key.export({ format: "der", type: "spki" })
  return der.subarray(der.length - 32).toString("base64")
}

/** The public half (raw base64) of a PKCS8 PEM private key. */
export function publicKeyOf(privateKeyPem: string): string {
  return publicKeyToRaw(createPublicKey(createPrivateKey(privateKeyPem)))
}

export function signManifest(manifestBytes: Buffer, privateKeyPem: string): string {
  const key = createPrivateKey(privateKeyPem)
  if (key.asymmetricKeyType !== "ed25519") throw new Error("release key must be Ed25519")
  return sign(null, manifestBytes, key).toString("base64")
}

/** True when `signatureBase64` is a valid signature of exactly `manifestBytes` by any of `publicKeys` (raw base64). */
export function verifyManifestSignature(manifestBytes: Buffer, signatureBase64: string, publicKeys: readonly string[]): boolean {
  const signature = Buffer.from(signatureBase64.trim(), "base64")
  if (signature.length !== 64) return false
  for (const raw of publicKeys) {
    try {
      if (verify(null, manifestBytes, publicKeyFromRaw(raw), signature)) return true
    } catch { /* a malformed pinned key never verifies */ }
  }
  return false
}

/**
 * Create the release key pair in `dir` (`ed25519` private PEM 0600,
 * `ed25519.pub` raw public key). Refuses to touch an existing key. Returns the
 * public key and paths, never the private key.
 */
export function generateReleaseKey(dir: string): { publicKey: string; privatePath: string; publicPath: string } {
  const privatePath = join(dir, "ed25519")
  const publicPath = join(dir, "ed25519.pub")
  if (existsSync(privatePath) || existsSync(publicPath)) throw new Error(`a release key already exists in ${dir}; refusing to overwrite it`)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  chmodSync(dir, 0o700)
  const { privateKey, publicKey } = generateKeyPairSync("ed25519")
  const pem = privateKey.export({ format: "pem", type: "pkcs8" }) as string
  const fd = openSync(privatePath, "wx", 0o600)
  try { writeSync(fd, pem) } finally { closeSync(fd) }
  chmodSync(privatePath, 0o600)
  const pub = publicKeyToRaw(publicKey)
  const pfd = openSync(publicPath, "wx", 0o644)
  try { writeSync(pfd, `${pub}\n`) } finally { closeSync(pfd) }
  return { publicKey: pub, privatePath, publicPath }
}

export function readPublicKeyFile(path: string): string | null {
  try {
    // A symlink is never followed: the store is writable by the server's user and this may run as root.
    if (!lstatSync(path).isFile()) return null
    const text = readFileSync(path, "utf8").trim()
    publicKeyFromRaw(text)
    return text
  } catch {
    return null
  }
}
