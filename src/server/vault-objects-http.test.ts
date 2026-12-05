import { describe, expect, it } from "vitest"
import { createHash } from "node:crypto"
import { createServer } from "node:http"
import { createVaultObjectsHandler } from "./vault-objects-http"
import { VaultError } from "../shared/vault/errors"
import type { VaultTransport } from "../shared/vault/types"

const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex")
const vaultId = "a".repeat(32), sessionId = "b".repeat(32)

async function serve() {
  const objects = new Map<string, Uint8Array>(), puts: Array<{ device: string; kind: number }> = []
  const transport = (device: string) => ({
    async putObject(v: string, s: string, id: string, bytes: Uint8Array, kind: 1 | 2) {
      if (s !== sessionId) throw new VaultError("VAULT_E_STAGING_EXPIRED")
      if (sha(bytes) !== id) throw new VaultError("VAULT_E_OBJECT_ID_MISMATCH")
      puts.push({ device, kind }); objects.set(`${v}/${id}`, new Uint8Array(bytes))
    },
    async object(v: string, id: string) { const bytes = objects.get(`${v}/${id}`); if (!bytes) throw new VaultError("VAULT_E_INCOMPLETE"); return bytes },
  }) as unknown as VaultTransport
  const handler = createVaultObjectsHandler({ registry: { authenticate: (token: string) => token === "device-token" ? { id: "device-1" } as never : null }, transport })
  const server = createServer((req, res) => { void handler(req, res, new URL(req.url!, "http://x").pathname) })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/vault-objects`
  return { base, puts, close: () => new Promise<void>((resolve) => server.close(() => resolve())) }
}
const auth = { authorization: "Bearer device-token" }

describe("binary vault object route", () => {
  it("stores and returns raw ciphertext for the authenticated device", async () => {
    const s = await serve()
    try {
      const bytes = new Uint8Array(1024 * 1024 + 16).map((_, i) => i % 251), id = sha(bytes)
      const put = await fetch(`${s.base}/${vaultId}/${sessionId}/${id}?kind=1`, { method: "PUT", headers: auth, body: bytes })
      expect(put.status).toBe(204)
      expect(s.puts).toEqual([{ device: "device-1", kind: 1 }])
      const got = await fetch(`${s.base}/${vaultId}/${id}`, { headers: auth })
      expect(got.headers.get("content-type")).toBe("application/octet-stream")
      expect(Buffer.from(await got.arrayBuffer()).equals(Buffer.from(bytes))).toBe(true)
    } finally { await s.close() }
  })

  it("rejects missing auth, bad lengths and reports vault error codes", async () => {
    const s = await serve()
    try {
      const bytes = new Uint8Array(64).fill(7), id = sha(bytes)
      expect((await fetch(`${s.base}/${vaultId}/${sessionId}/${id}?kind=1`, { method: "PUT", body: bytes })).status).toBe(401)
      expect((await fetch(`${s.base}/${vaultId}/${sessionId}/${id}?kind=3`, { method: "PUT", headers: auth, body: bytes })).status).toBe(400)
      expect((await fetch(`${s.base}/${vaultId}/${sessionId}/${id}?kind=1`, { method: "PUT", headers: auth, body: new Uint8Array(8) })).status).toBe(400)
      const expired = await fetch(`${s.base}/${vaultId}/${"c".repeat(32)}/${id}?kind=1`, { method: "PUT", headers: auth, body: bytes })
      expect(expired.status).toBe(409)
      expect(await expired.json()).toEqual({ error: "vault", code: "VAULT_E_STAGING_EXPIRED" })
      const missing = await fetch(`${s.base}/${vaultId}/${"d".repeat(64)}`, { headers: auth })
      expect(await missing.json()).toEqual({ error: "vault", code: "VAULT_E_INCOMPLETE" })
      expect((await fetch(`${s.base}/../etc`, { headers: auth })).status).toBe(404)
    } finally { await s.close() }
  })
})
