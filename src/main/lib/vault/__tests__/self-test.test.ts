import { expect, it } from "vitest"
import {
  vaultKnownAnswerTest,
  runVaultSelfTest,
  EXPECTED_SODIUM_VERSION,
} from "../self-test"
it("matches native-libsodium independent v1 format vectors byte for byte", async () => {
  await expect(vaultKnownAnswerTest()).resolves.toBeUndefined()
})
it("passes Electron production Argon2id memory/time and AEAD throughput gates", async () => {
  const result = await runVaultSelfTest()
  expect(result.sodiumVersion).toBe(EXPECTED_SODIUM_VERSION)
  expect(result.available).toBe(true)
  expect(result.kdfMilliseconds).toBeLessThan(5000)
  expect(result.throughputMiB).toBeGreaterThan(25)
  console.info("vault-self-test", JSON.stringify(result))
}, 30000)
