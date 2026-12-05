import { describe, expect, it } from "vitest"
import { createVaultStoreRouter } from "../vault-store"
import type { Context } from "../../index"
import type { SqliteVaultStore } from "../../../../../server/vault/store"
const context = (identity: Context["identity"]): Context => ({
  identity,
  getWindow: () => null,
})
const r = createVaultStoreRouter({
  store: () => {
    throw new Error("Storage was reached")
  },
})
describe("vault store RPC trust boundary", () => {
  it("refuses renderer and agent/internal identities before touching storage", async () => {
    for (const identity of [
      { kind: "local-renderer", windowId: 1 },
      { kind: "internal", source: "agent-tool" },
    ] as const) {
      await expect(
        r.createCaller(context(identity)).quota({ vaultId: "01".repeat(16) }),
      ).rejects.toThrow("Vault storage requires an authenticated device")
    }
  })
  it("provides no password, recovery, plaintext or key route", () => {
    const keys = Object.keys(r._def.procedures)
    expect(keys).toContain("commitRoot")
    expect(
      keys.some((k) =>
        /password|unlock|decrypt|export|recoveryKey|rootKey/i.test(k),
      ),
    ).toBe(false)
  })
  it("rejects unknown secret fields rather than accepting a plaintext upload payload", async () => {
    await expect(
      r
        .createCaller(context({ kind: "device", deviceId: "device" }))
        .createVault({
          vault_id: "01".repeat(16),
          created_at: 1,
          vrk_check: "00".repeat(32),
          envelopes: [new Uint8Array(160), new Uint8Array(160)],
          root: new Uint8Array(112),
          snapshot: new Uint8Array(112),
          password: "must never cross wire",
        } as never),
    ).rejects.toThrow()
  })
})
