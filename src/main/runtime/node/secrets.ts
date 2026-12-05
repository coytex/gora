import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
} from "node:crypto"
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { dirname, join } from "node:path"
import {
  SecretDecryptError,
  SecretKeyError,
  type SecretStore,
} from "../secret-store"

/** Ciphertext header: magic, then one format-version byte. */
const CIPHER_MAGIC = Buffer.from("GSEC", "ascii")
const CIPHER_VERSION = 1
const CIPHER_HEADER = Buffer.concat([CIPHER_MAGIC, Buffer.from([CIPHER_VERSION])])
const IV_LENGTH = 12
const TAG_LENGTH = 16

/** Key file header: magic, then one format-version byte, then the raw key. */
const KEY_MAGIC = Buffer.from("GSKY", "ascii")
const KEY_VERSION = 1
const KEY_LENGTH = 32
const KEY_HEADER = Buffer.concat([KEY_MAGIC, Buffer.from([KEY_VERSION])])

export interface NodeSecretStoreOptions {
  /** Directory that holds `secrets.key` (RuntimePaths.data). */
  dataDir: string
}

export function secretKeyPath(dataDir: string): string {
  return join(dataDir, "secrets.key")
}

function parseKeyFile(raw: Buffer, keyPath: string): Buffer {
  if (
    raw.length !== KEY_HEADER.length + KEY_LENGTH ||
    !raw.subarray(0, KEY_MAGIC.length).equals(KEY_MAGIC)
  ) {
    throw new SecretKeyError(`Secret key file is malformed: ${keyPath}`)
  }
  if (raw[KEY_MAGIC.length] !== KEY_VERSION) {
    throw new SecretKeyError(
      `Secret key file has unsupported version ${raw[KEY_MAGIC.length]}: ${keyPath}`,
    )
  }
  return Buffer.from(raw.subarray(KEY_HEADER.length))
}

/**
 * Server SecretStore: AES-256-GCM with a random per-value IV and a 32-byte key
 * kept in a 0600 file. Weaker than the macOS Keychain (anyone who can read the
 * data directory can read the key), so the server runs as a dedicated user.
 *
 * Value layout: "GSEC" | version(1) | iv(12) | tag(16) | ciphertext. The
 * header is authenticated as AAD, so any edit to header, IV, tag or body
 * fails with SecretDecryptError.
 */
export function createNodeSecretStore(options: NodeSecretStoreOptions): SecretStore {
  const keyPath = secretKeyPath(options.dataDir)
  let cachedKey: Buffer | null = null

  function readExistingKey(): Buffer | null {
    let raw: Buffer
    try {
      raw = readFileSync(keyPath)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null
      throw error
    }
    const key = parseKeyFile(raw, keyPath)
    if (process.platform !== "win32") {
      try {
        if ((statSync(keyPath).mode & 0o077) !== 0) chmodSync(keyPath, 0o600)
      } catch {
        // Best effort: the key stays usable even if we cannot tighten it.
      }
    }
    return key
  }

  function createKey(): Buffer {
    const key = randomBytes(KEY_LENGTH)
    mkdirSync(dirname(keyPath), { recursive: true, mode: 0o700 })
    try {
      // "wx": never overwrite a key that appeared since we last looked.
      writeFileSync(keyPath, Buffer.concat([KEY_HEADER, key]), {
        mode: 0o600,
        flag: "wx",
      })
      return key
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") {
        const existing = readExistingKey()
        if (existing) return existing
      }
      throw error
    }
  }

  /** Encryption creates the key on first use; decryption never does. */
  function keyForEncrypt(): Buffer {
    cachedKey ??= readExistingKey() ?? createKey()
    return cachedKey
  }

  function keyForDecrypt(): Buffer {
    cachedKey ??= readExistingKey()
    if (!cachedKey) {
      throw new SecretDecryptError(
        "key-missing",
        `Secret key file is missing, stored secrets cannot be unlocked: ${keyPath}`,
      )
    }
    return cachedKey
  }

  return {
    backend: "file-key-aes-256-gcm",
    isProtected: () => true,
    isAvailable: () => true,
    encryptString(plain) {
      const iv = randomBytes(IV_LENGTH)
      const cipher = createCipheriv("aes-256-gcm", keyForEncrypt(), iv, {
        authTagLength: TAG_LENGTH,
      })
      cipher.setAAD(CIPHER_HEADER)
      const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()])
      return Buffer.concat([CIPHER_HEADER, iv, cipher.getAuthTag(), body])
    },
    decryptString(cipherText) {
      const minLength = CIPHER_HEADER.length + IV_LENGTH + TAG_LENGTH
      if (
        cipherText.length < minLength ||
        !cipherText.subarray(0, CIPHER_MAGIC.length).equals(CIPHER_MAGIC)
      ) {
        throw new SecretDecryptError("malformed")
      }
      if (cipherText[CIPHER_MAGIC.length] !== CIPHER_VERSION) {
        throw new SecretDecryptError(
          "unsupported-version",
          `Stored secret has unsupported format version ${cipherText[CIPHER_MAGIC.length]}`,
        )
      }
      const key = keyForDecrypt()
      const ivStart = CIPHER_HEADER.length
      const tagStart = ivStart + IV_LENGTH
      const bodyStart = tagStart + TAG_LENGTH
      try {
        const decipher = createDecipheriv(
          "aes-256-gcm",
          key,
          cipherText.subarray(ivStart, tagStart),
          { authTagLength: TAG_LENGTH },
        )
        decipher.setAAD(CIPHER_HEADER)
        decipher.setAuthTag(cipherText.subarray(tagStart, bodyStart))
        return Buffer.concat([
          decipher.update(cipherText.subarray(bodyStart)),
          decipher.final(),
        ]).toString("utf8")
      } catch {
        throw new SecretDecryptError("authentication-failed")
      }
    },
  }
}
