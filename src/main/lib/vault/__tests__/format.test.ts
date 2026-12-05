import { beforeAll, describe, expect, it } from "vitest"
import { VaultCrypto, TEST_KDF, PRODUCTION_KDF } from "../crypto"
import { sha256 } from "../../../../shared/vault/format"
let c: VaultCrypto
const ids = {
  vaultId: "01".repeat(16),
  fileId: "02".repeat(16),
  versionId: "03".repeat(16),
  kind: 0 as const,
}
beforeAll(async () => {
  c = await VaultCrypto.create({ allowTestProfile: true })
})
describe("approved vault v1 authenticated byte formats", () => {
  it("normalizes password NFC and rejects wrong keys, envelope mutation and cross-vault replay", () => {
    const vrk = c.random(32),
      check = c.vrkCheck(ids.vaultId, vrk)
    const envelope = c.passwordEnvelope(
      ids.vaultId,
      vrk,
      "cafe\u0301",
      TEST_KDF,
    )
    expect(envelope.length).toBe(160)
    expect(c.openPassword(envelope, "café", ids.vaultId, check)).toEqual(vrk)
    expect(() => c.openPassword(envelope, "wrong", ids.vaultId, check)).toThrow(
      "VAULT_E_WRONG_KEY",
    )
    const bad = envelope.slice()
    bad[159] ^= 1
    expect(() => c.openPassword(bad, "café", ids.vaultId, check)).toThrow(
      "VAULT_E_WRONG_KEY",
    )
    expect(() =>
      c.openPassword(envelope, "café", "04".repeat(16), check),
    ).toThrow()
  })
  it("rejects the vector KDF in a production instance", async () => {
    const prod = await VaultCrypto.create()
    expect(() =>
      prod.passwordEnvelope(ids.vaultId, c.random(32), "pw", TEST_KDF),
    ).toThrow("VAULT_E_KDF_BELOW_FLOOR")
    expect(PRODUCTION_KDF.mem).toBe(268435456)
  })
  it("requires recovery checksum and the key belonging to this vault", () => {
    const vrk = c.random(32),
      rk = c.random(32),
      text = c.encodeRecovery(rk)
    expect(text).toMatch(/^GVR1(?:-[0-9A-HJKMNP-TV-Z]{8}){7}$/)
    expect(c.decodeRecovery(text.toLowerCase().replaceAll("-", " "))).toEqual(
      rk,
    )
    const env = c.recoveryEnvelope(ids.vaultId, vrk, rk)
    expect(
      c.openRecovery(env, text, ids.vaultId, c.vrkCheck(ids.vaultId, vrk)),
    ).toEqual(vrk)
    expect(() =>
      c.decodeRecovery(text.slice(0, -1) + (text.endsWith("0") ? "1" : "0")),
    ).toThrow()
    expect(() =>
      c.openRecovery(
        env,
        c.encodeRecovery(c.random(32)),
        ids.vaultId,
        c.vrkCheck(ids.vaultId, vrk),
      ),
    ).toThrow("VAULT_E_WRONG_KEY")
  })
  it("detects tamper, truncation, reorder, substitution and forged final completion while preserving range access", () => {
    const dk = c.random(32),
      np = c.random(16),
      plain = Uint8Array.from({ length: 10000 }, (_, i) => i % 251)
    const stream = { ...ids, length: plain.length, segmentSize: 4096 }
    const chunks = [0, 1, 2].map((i) =>
      c.encryptSegment(
        stream,
        i,
        plain.slice(i * 4096, (i + 1) * 4096),
        dk,
        np,
      ),
    )
    expect(c.decryptSegment(stream, 1, chunks[1], dk, np)).toEqual(
      plain.slice(4096, 8192),
    )
    const bad = chunks[1].slice()
    bad[0] ^= 1
    expect(() => c.decryptSegment(stream, 1, bad, dk, np)).toThrow(
      "VAULT_E_AUTH_FAIL",
    )
    expect(() =>
      c.decryptSegment(stream, 2, chunks[2].slice(1), dk, np),
    ).toThrow("VAULT_E_LENGTH_MISMATCH")
    expect(() => c.decryptSegment(stream, 1, chunks[0], dk, np)).toThrow(
      "VAULT_E_AUTH_FAIL",
    )
    expect(() =>
      c.decryptSegment(
        { ...stream, fileId: "04".repeat(16) },
        1,
        chunks[1],
        dk,
        np,
      ),
    ).toThrow("VAULT_E_AUTH_FAIL")
    expect(() =>
      c.decryptSegment({ ...stream, length: 8192 }, 1, chunks[1], dk, np),
    ).toThrow("VAULT_E_AUTH_FAIL")
    expect(c.decryptSegment(stream, 0, chunks[0], dk, np)).toEqual(
      plain.slice(0, 4096),
    )
    expect(
      c.encryptSegment(
        { ...stream, length: 0 },
        0,
        new Uint8Array(),
        c.random(32),
        c.random(16),
      ),
    ).toHaveLength(16)
  })
  it("binds WDK, VREC and cache to identity and rejects unknown reserved bytes", () => {
    const key = c.random(32),
      dk = c.random(32),
      np = c.random(16)
    const wdk = c.wrapDataKey(ids, dk, np, key)
    expect(wdk).toHaveLength(144)
    expect(c.unwrapDataKey(ids, wdk, key)).toEqual({ dk, np })
    expect(() => c.unwrapDataKey({ ...ids, kind: 1 }, wdk, key)).toThrow()
    const blob = c.encryptCache(
      ids.vaultId,
      ids.versionId,
      1,
      new TextEncoder().encode("secret"),
      key,
    )
    expect(
      new TextDecoder().decode(
        c.decryptCache(ids.vaultId, ids.versionId, 1, blob, key),
      ),
    ).toBe("secret")
    expect(() =>
      c.decryptCache(ids.vaultId, ids.fileId, 1, blob, key),
    ).toThrow()
    blob[7] = 1
    expect(() =>
      c.decryptCache(ids.vaultId, ids.versionId, 1, blob, key),
    ).toThrow("VAULT_E_BAD_HEADER")
    expect(sha256(wdk)).toHaveLength(64)
  })
})
it("bounds attacker-controlled KDF cost before allocating memory", () => {
  const vrk = c.random(32),
    env = c.passwordEnvelope(ids.vaultId, vrk, "pw", TEST_KDF)
  new DataView(env.buffer).setUint32(56, 0xffffffff, false)
  expect(() =>
    c.openPassword(env, "pw", ids.vaultId, c.vrkCheck(ids.vaultId, vrk)),
  ).toThrow("VAULT_E_BAD_HEADER")
})
it("rejects a valid AEAD envelope carrying the wrong key commitment", async () => {
  const sodium = (await import("libsodium-wrappers-sumo")).default
  const { unhex, concat } = await import("../../../../shared/vault/format")
  const vectors = (await import("./vectors/v1.json")).default,
    env = unhex(vectors.env.bytes),
    key = sodium.crypto_pwhash(
      32,
      "correct horse",
      env.subarray(40, 56),
      1,
      8388608,
      sodium.crypto_pwhash_ALG_ARGON2ID13,
    ),
    plain = concat(unhex(vectors.inputs.vrk), new Uint8Array(16))
  try {
    const forged = concat(
      env.subarray(0, 96),
      sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(
        plain,
        env.subarray(0, 96),
        null,
        env.subarray(72, 96),
        key,
      ),
    )
    expect(() =>
      c.openPassword(
        forged,
        "correct horse",
        vectors.inputs.vault,
        vectors.env.vrk_check,
      ),
    ).toThrow("VAULT_E_WRONG_KEY")
  } finally {
    c.zero(key, plain)
  }
})
