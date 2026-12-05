import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto"
import { chmodSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { SecretDecryptError, SecretKeyError, type SecretStore } from "../secret-store"

/**
 * Secret storage for a Linux desktop without a keyring (no gnome-keyring, kwallet or libsecret service).
 *
 * Electron's `safeStorage` then offers only "basic_text" (a key hard-coded in Chromium), which Gora rejects. So that
 * the person is never stuck, they may agree to this fallback instead: every secret is encrypted with AES-256-GCM
 * under a key derived (HKDF-SHA256) from a random per-install seed that lives in a file beside it, both owner-only
 * (0600) under userData.
 *
 * This is plainly weaker than a keyring: anyone who can read the person's userData folder reads the seed and so every
 * secret (a backup, another program running as the same user). The UI says so and asks for consent first; nothing
 * here switches itself on.
 */
export const FALLBACK_SEED_FILE = "secret-fallback.seed"
export const FALLBACK_CONSENT_FILE = "secret-fallback.json"

const SEED_MAGIC = Buffer.from("GFSD", "ascii")
const SEED_VERSION = 1
const SEED_LENGTH = 32
const SEED_HEADER = Buffer.concat([SEED_MAGIC, Buffer.from([SEED_VERSION])])
const CIPHER_MAGIC = Buffer.from("GFSC", "ascii")
const CIPHER_VERSION = 1
const CIPHER_HEADER = Buffer.concat([CIPHER_MAGIC, Buffer.from([CIPHER_VERSION])])
const IV_LENGTH = 12
const TAG_LENGTH = 16
/** Binds the derived key to this use, so the seed alone is not a key for anything else. */
const HKDF_SALT = Buffer.from("gora-desktop/secret-fallback/v1", "utf8")

export interface FallbackConsent { consented: true; at: string }

function tighten(path: string): void {
  if (process.platform === "win32") return
  try { if ((statSync(path).mode & 0o077) !== 0) chmodSync(path, 0o600) } catch { /* best effort */ }
}

/** True when the person agreed to the file fallback on this install. */
export function readFallbackConsent(dir: string): boolean {
  try {
    const parsed = JSON.parse(readFileSync(join(dir, FALLBACK_CONSENT_FILE), "utf8")) as Partial<FallbackConsent>
    return parsed.consented === true
  } catch { return false }
}

/** Records the person's consent (0600). Called only from the consent action of the UI. */
export function writeFallbackConsent(dir: string, now: Date = new Date()): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const body: FallbackConsent = { consented: true, at: now.toISOString() }
  writeFileSync(join(dir, FALLBACK_CONSENT_FILE), JSON.stringify(body), { mode: 0o600 })
  tighten(join(dir, FALLBACK_CONSENT_FILE))
}

/** The AES-256-GCM store over the per-install seed. The seed is created on the first encryption, never on a decryption. */
export function createFallbackFileSecretStore(options: { dir: string }): SecretStore {
  const seedPath = join(options.dir, FALLBACK_SEED_FILE)
  let cachedKey: Buffer | null = null

  const derive = (seed: Buffer): Buffer => Buffer.from(hkdfSync("sha256", seed, HKDF_SALT, Buffer.from("aes-256-gcm", "utf8"), 32))

  function readSeed(): Buffer | null {
    let raw: Buffer
    try { raw = readFileSync(seedPath) } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null
      throw error
    }
    if (raw.length !== SEED_HEADER.length + SEED_LENGTH || !raw.subarray(0, SEED_MAGIC.length).equals(SEED_MAGIC)) throw new SecretKeyError(`Secret seed file is malformed: ${seedPath}`)
    if (raw[SEED_MAGIC.length] !== SEED_VERSION) throw new SecretKeyError(`Secret seed file has an unsupported version: ${seedPath}`)
    tighten(seedPath)
    return Buffer.from(raw.subarray(SEED_HEADER.length))
  }
  function createSeed(): Buffer {
    const seed = randomBytes(SEED_LENGTH)
    mkdirSync(options.dir, { recursive: true, mode: 0o700 })
    try {
      writeFileSync(seedPath, Buffer.concat([SEED_HEADER, seed]), { mode: 0o600, flag: "wx" })
      return seed
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") { const existing = readSeed(); if (existing) return existing }
      throw error
    }
  }
  const keyForEncrypt = (): Buffer => (cachedKey ??= derive(readSeed() ?? createSeed()))
  const keyForDecrypt = (): Buffer => {
    if (cachedKey) return cachedKey
    const seed = readSeed()
    if (!seed) throw new SecretDecryptError("key-missing", `Secret seed file is missing, stored secrets cannot be unlocked: ${seedPath}`)
    return (cachedKey = derive(seed))
  }

  return {
    backend: "file-seed-aes-256-gcm",
    isProtected: () => true,
    isAvailable: () => true,
    encryptString(plain) {
      const iv = randomBytes(IV_LENGTH)
      const cipher = createCipheriv("aes-256-gcm", keyForEncrypt(), iv, { authTagLength: TAG_LENGTH })
      cipher.setAAD(CIPHER_HEADER)
      const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()])
      return Buffer.concat([CIPHER_HEADER, iv, cipher.getAuthTag(), body])
    },
    decryptString(cipherText) {
      if (cipherText.length < CIPHER_HEADER.length + IV_LENGTH + TAG_LENGTH || !cipherText.subarray(0, CIPHER_MAGIC.length).equals(CIPHER_MAGIC)) throw new SecretDecryptError("malformed")
      if (cipherText[CIPHER_MAGIC.length] !== CIPHER_VERSION) throw new SecretDecryptError("unsupported-version")
      const key = keyForDecrypt()
      const ivStart = CIPHER_HEADER.length, tagStart = ivStart + IV_LENGTH, bodyStart = tagStart + TAG_LENGTH
      try {
        const decipher = createDecipheriv("aes-256-gcm", key, cipherText.subarray(ivStart, tagStart), { authTagLength: TAG_LENGTH })
        decipher.setAAD(CIPHER_HEADER)
        decipher.setAuthTag(cipherText.subarray(tagStart, bodyStart))
        return Buffer.concat([decipher.update(cipherText.subarray(bodyStart)), decipher.final()]).toString("utf8")
      } catch { throw new SecretDecryptError("authentication-failed") }
    },
  }
}
