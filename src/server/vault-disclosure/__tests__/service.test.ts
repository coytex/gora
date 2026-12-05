import {
  mkdtemp,
  readdir,
  readFile,
  stat,
  writeFile,
  mkdir,
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { createVaultDisclosureService } from "../service"
import { createDisclosureHasher } from "../../../shared/vault-disclosure"
import type { TrustedCapabilityRun } from "../../../shared/vault-disclosure"
const run: TrustedCapabilityRun = {
  serverId: "server",
  profileId: "profile",
  ownerId: "profile",
  taskId: "root",
  runId: "run",
  chatId: "chat",
  subChatId: "sub",
  providerId: "codex",
  agentLineage: ["root", "run"],
  agentName: "coder",
  ownerEpoch: 1,
}
const file = {
  fileId: "a".repeat(32),
  versionId: "b".repeat(32),
  name: "private.txt",
  size: 6,
}
const services: Awaited<ReturnType<typeof createVaultDisclosureService>>[] = []
afterEach(async () => {
  for (const s of services.splice(0)) await s.close()
})
async function fixture() {
  let current: TrustedCapabilityRun | null = structuredClone(run),
    now = 1000
  const root = join(
    await mkdtemp(join(tmpdir(), "gora-disclosure-")),
    "vault-staging",
  )
  const service = await createVaultDisclosureService({
    stagingRoot: root,
    serverId: "server",
    profileId: "profile",
    ownerId: "profile",
    resolveRun: async (id) => (current?.runId === id ? current : null),
    authorizeDevice: (id) => id === "owner",
    supportsPrivateRun: () => true,
    now: () => now,
  })
  services.push(service)
  return {
    service,
    root,
    setRun: (r: TrustedCapabilityRun | null) => (current = r),
    setNow: (n: number) => (now = n),
  }
}
async function staged(f: Awaited<ReturnType<typeof fixture>>) {
  const grant = await f.service.request(run, {
    intent: "Need the selected document",
    durationMs: 5000,
  })
  const upload = await f.service.begin("owner", {
    grant,
    vaultId: "c".repeat(32),
    files: [file],
  })
  await f.service.uploadChunk("owner", {
    ...upload,
    versionId: file.versionId,
    offset: 0,
    bytes: Buffer.from("secret"),
  })
  const h = await createDisclosureHasher()
  h.update(Buffer.from("secret"))
  await f.service.commit("owner", {
    ...upload,
    hashes: [{ versionId: file.versionId, hash: h.final() }],
  })
  return { grant, upload }
}
describe("explicit disclosure staging", () => {
  it("denies unapproved/partial reads, authorizes exact version and never stages plaintext at rest", async () => {
    const f = await fixture()
    const grant = await f.service.request(run, {
      intent: "read",
      durationMs: 5000,
    })
    const upload = await f.service.begin("owner", {
      grant,
      vaultId: "c".repeat(32),
      files: [file],
    })
    await expect(f.service.list(run, upload.receiptId)).rejects.toThrow()
    await f.service.uploadChunk("owner", {
      ...upload,
      versionId: file.versionId,
      offset: 0,
      bytes: Buffer.from("secret"),
    })
    const files = await readdir(join(f.root, upload.receiptId))
    expect(
      (await readFile(join(f.root, upload.receiptId, files[0]))).includes(
        Buffer.from("secret"),
      ),
    ).toBe(false)
    expect((await stat(f.root)).mode & 0o777).toBe(0o700)
    const h = await createDisclosureHasher()
    h.update(Buffer.from("secret"))
    await f.service.commit("owner", {
      ...upload,
      hashes: [{ versionId: file.versionId, hash: h.final() }],
    })
    expect(await f.service.list(run, upload.receiptId)).toMatchObject({
      files: [file],
    })
    expect(
      Buffer.from(
        (
          await f.service.read(run, {
            receiptId: upload.receiptId,
            versionId: file.versionId,
            offset: 0,
            length: 100,
          })
        ).bytes,
      ).toString(),
    ).toBe("secret")
    await expect(
      f.service.read(run, {
        receiptId: upload.receiptId,
        versionId: "d".repeat(32),
        offset: 0,
        length: 10,
      }),
    ).rejects.toThrow()
  })
  it("rejects authenticated nonowner, forged recipient and changed provider/lineage; removes active staging", async () => {
    const f = await fixture()
    const { grant, upload } = await staged(f)
    await expect(f.service.lookup("other", grant.requestId)).rejects.toThrow()
    await expect(
      f.service.begin("owner", {
        grant: { ...grant, providerId: "claude" },
        vaultId: "c".repeat(32),
        files: [file],
      }),
    ).rejects.toThrow()
    await expect(
      f.service.list(
        { ...run, agentLineage: ["root", "sibling"] },
        upload.receiptId,
      ),
    ).rejects.toThrow()
    f.setRun({ ...run, providerId: "claude" })
    await expect(f.service.list(run, upload.receiptId)).rejects.toThrow()
    await f.service.sweep()
    expect(await readdir(f.root)).toEqual([])
  })
  it("expires partial uploads and task-ended receipts; revocation and restart remove bytes", async () => {
    const f = await fixture()
    const { upload } = await staged(f)
    f.setNow(7000)
    await f.service.sweep()
    expect(await readdir(f.root)).toEqual([])
    await expect(
      f.service.read(run, {
        receiptId: upload.receiptId,
        versionId: file.versionId,
        offset: 0,
        length: 1,
      }),
    ).rejects.toThrow()
    f.setNow(1000)
    await staged(f)
    f.setRun(null)
    await f.service.sweep()
    expect(await readdir(f.root)).toEqual([])
    await mkdir(join(f.root, "orphan"))
    await writeFile(join(f.root, "orphan", "partial"), "old")
    await f.service.close()
    const again = await createVaultDisclosureService({
      stagingRoot: f.root,
      serverId: "server",
      profileId: "profile",
      ownerId: "profile",
      resolveRun: async () => run,
      authorizeDevice: () => true,
      supportsPrivateRun: () => true,
    })
    services.push(again)
    expect(await readdir(f.root)).toEqual([])
  })
  it("rejects reordered, oversize or bad-hash uploads and cleans their partial files", async () => {
    const f = await fixture()
    const grant = await f.service.request(run, {
      intent: "read",
      durationMs: 5000,
    })
    const upload = await f.service.begin("owner", {
      grant,
      vaultId: "c".repeat(32),
      files: [file],
    })
    await expect(
      f.service.uploadChunk("owner", {
        ...upload,
        versionId: file.versionId,
        offset: 1,
        bytes: Buffer.from("secret"),
      }),
    ).rejects.toThrow()
    expect(await readdir(f.root)).toEqual([])
    const retryGrant = await f.service.request(run, {
      intent: "Retry the failed transfer",
      durationMs: 5000,
    })
    const u2 = await f.service.begin("owner", {
      grant: retryGrant,
      vaultId: "c".repeat(32),
      files: [file],
    })
    await f.service.uploadChunk("owner", {
      ...u2,
      versionId: file.versionId,
      offset: 0,
      bytes: Buffer.from("secret"),
    })
    await expect(
      f.service.commit("owner", {
        ...u2,
        hashes: [{ versionId: file.versionId, hash: "0".repeat(64) }],
      }),
    ).rejects.toThrow()
    expect(await readdir(f.root)).toEqual([])
  })
})
it("serializes concurrent approvals so the aggregate staging quota cannot be bypassed", async () => {
  const f = await fixture()
  const grant = await f.service.request(run, {
    intent: "read",
    durationMs: 5000,
  })
  const begin = () =>
    f.service.begin("owner", {
      grant,
      vaultId: "c".repeat(32),
      files: [{ ...file, size: 160 * 1024 * 1024 }],
    })
  const results = await Promise.allSettled([begin(), begin()])
  expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1)
})

it("hashes streaming BLAKE2b with the 32-byte parameter, matching the independent hashlib vector", async () => {
  const hash = await createDisclosureHasher()
  hash.update(Buffer.from("a"))
  hash.update(Buffer.from("bc"))
  expect(hash.final()).toBe(
    "bddd813c634239723171ef3fee98579b94964e3bb1cb3e427262c8c068d52319",
  )
})
