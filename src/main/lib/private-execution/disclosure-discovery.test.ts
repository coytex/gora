import { mkdtemp, readdir, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, expect, it } from "vitest"
import { createVaultDisclosureService } from "../../../server/vault-disclosure/service"
import {
  createDisclosureHasher,
  type TrustedCapabilityRun,
} from "../../../shared/vault-disclosure"

const cleanups: Array<() => Promise<unknown>> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})
const run: TrustedCapabilityRun = {
  serverId: "server",
  profileId: "profile",
  ownerId: "owner",
  taskId: "task",
  runId: "run",
  chatId: "chat",
  subChatId: "sub",
  providerId: "codex",
  agentLineage: ["run"],
  agentName: "private",
  ownerEpoch: 1,
}
const file = {
  fileId: "a".repeat(32),
  versionId: "b".repeat(32),
  name: "approved.txt",
  size: 6,
}
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "gora-private-discovery-"))
  cleanups.push(() => rm(root, { recursive: true, force: true }))
  let live: TrustedCapabilityRun | null = run
  const service = await createVaultDisclosureService({
    stagingRoot: join(root, "staging"),
    serverId: "server",
    profileId: "profile",
    ownerId: "owner",
    resolveRun: () => live,
    authorizeDevice: (id) => id === "owner",
    supportsPrivateRun: () => true,
  })
  cleanups.push(() => service.close())
  const grant = await service.request(run, {
    intent: "Summarize",
    durationMs: 5000,
  })
  return {
    service,
    grant,
    root,
    endRun: () => {
      live = null
    },
  }
}
it("discovers only committed exact-version receipt without accepting an owner receipt ID", async () => {
  const f = await fixture()
  expect(await f.service.readyForRequest(run, f.grant.requestId)).toBeNull()
  const upload = await f.service.begin("owner", {
    grant: f.grant,
    vaultId: "c".repeat(32),
    files: [file],
  })
  expect(await f.service.readyForRequest(run, f.grant.requestId)).toBeNull()
  await expect(
    f.service.begin("owner", {
      grant: f.grant,
      vaultId: "c".repeat(32),
      files: [file],
    }),
  ).rejects.toThrow("VAULT_E_REQUEST_ALREADY_APPROVED")
  await f.service.uploadChunk("owner", {
    ...upload,
    versionId: file.versionId,
    offset: 0,
    bytes: Buffer.from("secret"),
  })
  const hash = await createDisclosureHasher()
  hash.update(Buffer.from("secret"))
  await f.service.commit("owner", {
    ...upload,
    hashes: [{ versionId: file.versionId, hash: hash.final() }],
  })
  expect(await f.service.readyForRequest(run, f.grant.requestId)).toMatchObject(
    { receiptId: upload.receiptId, files: [file] },
  )
  await expect(
    f.service.readyForRequest({ ...run, runId: "sibling" }, f.grant.requestId),
  ).rejects.toThrow()
  f.endRun()
  await f.service.endRequest(run, f.grant.requestId, "completed")
  expect(await readdir(join(f.root, "staging"))).toEqual([])
})
it("owner revocation of a pending upload immediately ends discovery and forbids reusing the request", async () => {
  const f = await fixture(),
    upload = await f.service.begin("owner", {
      grant: f.grant,
      vaultId: "c".repeat(32),
      files: [file],
    })
  await f.service.revoke("owner", upload.receiptId, "revoked")
  await expect(
    f.service.readyForRequest(run, f.grant.requestId),
  ).rejects.toThrow("VAULT_E_NO_REQUEST")
  await expect(
    f.service.begin("owner", {
      grant: f.grant,
      vaultId: "c".repeat(32),
      files: [file],
    }),
  ).rejects.toThrow("VAULT_E_GRANT_MISMATCH")
})
