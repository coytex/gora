import {
  createHash,
  createPublicKey,
  generateKeyPairSync,
  sign,
  verify,
  type KeyObject,
} from "node:crypto"

function checkUnicode(value: string): void {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(++index)
      if (!(next >= 0xdc00 && next <= 0xdfff)) throw new Error("Invalid Unicode")
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      throw new Error("Invalid Unicode")
    }
  }
}

/** RFC 8785: UTF-16 key order, ECMAScript numbers, no Unicode normalization.
 * Input must already be JSON data (no getters, toJSON, holes or lossy values).
 */
export function canonicalJson(value: unknown): string {
  const ancestors = new Set<object>()
  function encode(input: unknown): string {
    if (input === null) return "null"
    if (typeof input === "string") {
      checkUnicode(input)
      return JSON.stringify(input)
    }
    if (typeof input === "boolean") return JSON.stringify(input)
    if (typeof input === "number") {
      if (!Number.isFinite(input)) throw new Error("Non-finite JSON number")
      return JSON.stringify(input)
    }
    if (typeof input !== "object") throw new Error("Not JSON data")
    if (ancestors.has(input)) throw new Error("Cyclic JSON data")
    if (Object.getOwnPropertySymbols(input).length) throw new Error("Symbol JSON key")
    ancestors.add(input)
    try {
      if (Array.isArray(input)) {
        if (Object.keys(input).length !== input.length) throw new Error("Invalid JSON array")
        const parts: string[] = []
        for (let index = 0; index < input.length; index += 1) {
          const descriptor = Object.getOwnPropertyDescriptor(input, String(index))
          if (!descriptor || !("value" in descriptor)) throw new Error("Invalid JSON array")
          parts.push(encode(descriptor.value))
        }
        return `[${parts.join(",")}]`
      }
      const prototype = Object.getPrototypeOf(input)
      if (prototype !== Object.prototype && prototype !== null) throw new Error("Not a JSON object")
      return `{${Object.keys(input).sort().map((key) => {
        checkUnicode(key)
        const descriptor = Object.getOwnPropertyDescriptor(input, key)!
        if (!("value" in descriptor)) throw new Error("JSON accessors are forbidden")
        return `${JSON.stringify(key)}:${encode(descriptor.value)}`
      }).join(",")}}`
    } finally {
      ancestors.delete(input)
    }
  }
  return encode(value)
}

export function canonicalHash(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value)).digest("base64url")
}

export function decodeBase64Url(value: string, bytes?: number): Buffer {
  if (!/^[A-Za-z0-9_-]+$/u.test(value)) throw new Error("Invalid base64url")
  const decoded = Buffer.from(value, "base64url")
  if (decoded.toString("base64url") !== value || (bytes !== undefined && decoded.length !== bytes)) {
    throw new Error("Invalid base64url length or padding bits")
  }
  return decoded
}

export function generateEd25519KeyPair(): { publicKey: KeyObject; privateKey: KeyObject } {
  return generateKeyPairSync("ed25519")
}

export function exportEd25519PublicKey(key: KeyObject): string {
  if (key.asymmetricKeyType !== "ed25519") throw new Error("Expected Ed25519 key")
  const publicKey = key.type === "private" ? createPublicKey(key) : key
  return publicKey.export({ format: "jwk" }).x!
}

export function importEd25519PublicKey(raw: string): KeyObject {
  decodeBase64Url(raw, 32)
  return createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: raw }, format: "jwk" })
}

export interface RecordSignature {
  alg: "Ed25519"
  kid: string
  signature: string
}

/** All fields except signature, including alg and kid, are signed. */
export function signRecord<T extends object>(record: T, privateKey: KeyObject, kid: string): T & RecordSignature {
  if (privateKey.type !== "private" || privateKey.asymmetricKeyType !== "ed25519") {
    throw new Error("Expected Ed25519 private key")
  }
  if (!kid) throw new Error("Missing signer identity")
  // Validate before spreading, so accessors/toJSON cannot be executed by signing.
  canonicalJson(record)
  const { signature: _old, ...unsigned } = record as T & { signature?: unknown }
  const payload = { ...unsigned, alg: "Ed25519" as const, kid }
  return {
    ...payload,
    signature: sign(null, Buffer.from(canonicalJson(payload)), privateKey).toString("base64url"),
  } as T & RecordSignature
}

export function verifyRecord(record: unknown, publicKey: KeyObject | string, expectedKid: string): boolean {
  try {
    if (!record || typeof record !== "object" || Array.isArray(record)) return false
    canonicalJson(record)
    const { signature, ...payload } = record as Record<string, unknown>
    if (payload.alg !== "Ed25519" || payload.kid !== expectedKid || !expectedKid || typeof signature !== "string") return false
    const key = typeof publicKey === "string" ? importEd25519PublicKey(publicKey) : publicKey
    if (key.type !== "public" || key.asymmetricKeyType !== "ed25519") return false
    return verify(null, Buffer.from(canonicalJson(payload)), key, decodeBase64Url(signature, 64))
  } catch {
    return false
  }
}
