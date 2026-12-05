import {
  VaultCrypto,
  PRODUCTION_KDF,
  FALLBACK_KDF,
  TEST_KDF,
  type KdfProfile,
} from "./crypto"
import { fail } from "../../../shared/vault/errors"
import { hex, unhex, proofOf, rootHead } from "../../../shared/vault/format"
import vectors from "./__tests__/vectors/v1.json"
export const EXPECTED_SODIUM_VERSION = "1.0.22"
export interface VaultSelfTestResult {
  available: boolean
  sodiumVersion: string
  kdfProfile: KdfProfile
  kdfMilliseconds: number
  throughputMiB: number
  warnings: string[]
}
export async function vaultKnownAnswerTest(): Promise<void> {
  const c = await VaultCrypto.create({ allowTestProfile: true }),
    i = vectors.inputs,
    root = unhex(i.vrk)
  if (c.version() !== EXPECTED_SODIUM_VERSION) fail("VAULT_E_UNAVAILABLE")
  const keys = c.keys(root)
  try {
    for (const name of ["wrap", "meta", "manifest", "cache", "index"] as const)
      if (hex(keys[name]) !== vectors.kdf[name]) fail("VAULT_E_UNAVAILABLE")
    const env = c.passwordEnvelope(i.vault, root, "correct horse", TEST_KDF, {
      salt: unhex(i.salt),
      nonce: unhex(i.nonce),
      id: i.envelope,
    })
    if (
      hex(env) !== vectors.env.bytes ||
      c.vrkCheck(i.vault, root) !== vectors.env.vrk_check
    )
      fail("VAULT_E_UNAVAILABLE")
    if (
      c.encodeRecovery(unhex(i.rk)) !== vectors.recovery.text ||
      hex(
        c.recoveryEnvelope(i.vault, root, unhex(i.rk), {
          id: i.envelope,
          nonce: unhex(i.nonce),
        }),
      ) !== vectors.recovery.bytes
    )
      fail("VAULT_E_UNAVAILABLE")
    const identity = {
      vaultId: i.vault,
      fileId: i.file,
      versionId: i.version,
      kind: 0 as const,
    }
    if (
      hex(
        c.wrapDataKey(
          identity,
          unhex(i.dk),
          unhex(i.np),
          keys.wrap,
          unhex(i.nonce),
        ),
      ) !== vectors.wdk
    )
      fail("VAULT_E_UNAVAILABLE")
    const plain = Uint8Array.from({ length: 10000 }, (_, n) => n % 251)
    for (let n = 0; n < 3; n++) {
      const id = { ...identity, length: 10000, segmentSize: 4096 }
      if (
        hex(c.segmentAD(id, n)) !== vectors.segments.ad[n] ||
        hex(
          c.encryptSegment(
            id,
            n,
            plain.slice(n * 4096, (n + 1) * 4096),
            unhex(i.dk),
            unhex(i.np),
          ),
        ) !== vectors.segments.objects[n].bytes
      )
        fail("VAULT_E_UNAVAILABLE")
    }
    if (
      hex(
        c.encryptSegment(
          { ...identity, length: 0, segmentSize: 4096 },
          0,
          new Uint8Array(),
          unhex(i.dk),
          unhex(i.np),
        ),
      ) !== vectors.empty.bytes
    )
      fail("VAULT_E_UNAVAILABLE")
    if (
      hex(
        c.encryptVersion(
          identity,
          unhex(vectors.vrec.body),
          keys.meta,
          unhex(i.nonce),
        ),
      ) !== vectors.vrec.bytes
    )
      fail("VAULT_E_UNAVAILABLE")
    const r0 = c.encryptManifest(
      "GVR1",
      i.vault,
      0,
      "00".repeat(32),
      unhex(vectors.roots.body0),
      keys.manifest,
      unhex(i.nonce),
    )
    if (
      hex(r0) !== vectors.roots.root0 ||
      rootHead(proofOf(r0)) !== vectors.roots.head0
    )
      fail("VAULT_E_UNAVAILABLE")
    if (
      hex(
        c.encryptCache(
          i.vault,
          i.version,
          1,
          unhex(vectors.cache.body),
          keys.cache,
          unhex(i.nonce),
        ),
      ) !== vectors.cache.bytes
    )
      fail("VAULT_E_UNAVAILABLE")
    const seen = new Set<string>()
    for (let n = 0; n < 1000; n++) {
      const value = hex(c.random(32))
      if (seen.has(value)) fail("VAULT_E_UNAVAILABLE")
      seen.add(value)
    }
  } finally {
    c.zero(root, ...Object.values(keys))
  }
}
/** Run once before offering the vault; no safeStorage access, passwords or OS prompts. */
export async function runVaultSelfTest(): Promise<VaultSelfTestResult> {
  await vaultKnownAnswerTest()
  const c = await VaultCrypto.create(),
    root = c.random(32),
    warnings: string[] = []
  let profile = PRODUCTION_KDF,
    elapsed = 0
  try {
    for (const p of [PRODUCTION_KDF, FALLBACK_KDF]) {
      const start = performance.now()
      try {
        c.passwordEnvelope("00".repeat(16), root, "startup-self-test", p)
        elapsed = performance.now() - start
        if (elapsed > 5000) throw new Error("KDF time gate")
        profile = p
        break
      } catch {
        warnings.push(
          p === PRODUCTION_KDF ? "P1 unavailable; using P2" : "P2 unavailable",
        )
        if (p === FALLBACK_KDF)
          return {
            available: false,
            sodiumVersion: c.version(),
            kdfProfile: p,
            kdfMilliseconds: performance.now() - start,
            throughputMiB: 0,
            warnings,
          }
      }
    }
    const throughput = c.benchmarkMiB()
    if (throughput < 100) warnings.push("AEAD throughput below100MiB/s")
    return {
      available: throughput >= 25,
      sodiumVersion: c.version(),
      kdfProfile: profile,
      kdfMilliseconds: elapsed,
      throughputMiB: throughput,
      warnings,
    }
  } finally {
    c.zero(root)
  }
}
