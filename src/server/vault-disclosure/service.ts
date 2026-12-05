import {
  createCipheriv,
  createDecipheriv,
  generateKeyPairSync,
  randomBytes,
  sign,
} from "node:crypto"
import {
  appendFile,
  chmod,
  lstat,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises"
import { isAbsolute, join } from "node:path"
import {
  MAX_DISCLOSURE_BYTES,
  MAX_DISCLOSURE_CHUNK_BYTES,
  createDisclosureHasher,
  disclosureBeginSchema,
  disclosureChunkSchema,
  disclosureCommitSchema,
  disclosureReadSchema,
  disclosureRequestInputSchema,
  disclosureRequestIdSchema,
  disclosureUploadAuthSchema,
  sameCapabilityRun,
  type DisclosureRecipient,
  type DisclosureFile,
  type TrustedCapabilityRun,
} from "../../shared/vault-disclosure"
interface Request {
  recipient: DisclosureRecipient
  run: TrustedCapabilityRun
}
type Hasher = Awaited<ReturnType<typeof createDisclosureHasher>>
interface StagedFile {
  metadata: DisclosureFile
  received: number
  chunks: Array<{
    offset: number
    size: number
    path: string
  }>
  hasher: Hasher
}
interface Receipt {
  id: string
  deviceId: string
  vaultId: string
  request: Request
  recipient: DisclosureRecipient
  uploadToken: string
  key: Buffer
  files: Map<string, StagedFile>
  state: "uploading" | "ready" | "ended"
}
export interface VaultDisclosureOptions {
  /** Dedicated directory outside file shares, backups, watchers and memory. */
  stagingRoot: string
  /** Durable metadata/audit path outside staging. Defaults to stagingRoot + '.audit.jsonl'. */
  auditPath?: string
  serverId: string
  profileId: string
  ownerId: string
  resolveRun(
    runId: string,
  ): Promise<TrustedCapabilityRun | null> | TrustedCapabilityRun | null
  authorizeDevice(deviceId: string): boolean
  /** Only a proved provider execution with local transcript persistence disabled. */
  supportsPrivateRun?(run: TrustedCapabilityRun): boolean
  now?: () => number
  /** Additional audit sink receives metadata only. Failure denies publication. */
  onAudit?(event: Record<string, unknown>): void | Promise<void>
  /** Stable paired executor identity signs a domain-separated metadata record. */
  signAudit?(bytes: Uint8Array): {
    signature: string
    publicKey: string
    keyId: string
  }
  onError?(error: unknown): void
}
/** No vault key or catalog ever reaches this service. The temporary AES key is
 * independent of vault crypto, memory-only, destroyed on revoke/restart. */
export async function createVaultDisclosureService(
  options: VaultDisclosureOptions,
) {
  if (!isAbsolute(options.stagingRoot))
    throw new Error("Disclosure staging root must be absolute")
  await mkdir(options.stagingRoot, { recursive: true, mode: 0o700 })
  if (
    !(await lstat(options.stagingRoot)).isDirectory() ||
    (await lstat(options.stagingRoot)).isSymbolicLink()
  )
    throw new Error("Unsafe disclosure staging root")
  await chmod(options.stagingRoot, 0o700)
  // A process restart cannot recover temporary keys or any prior authority.
  for (const name of await readdir(options.stagingRoot))
    await rm(join(options.stagingRoot, name), { recursive: true, force: true })
  const requests = new Map<string, Request>(),
    receipts = new Map<string, Receipt>(),
    locks = new Map<string, Promise<unknown>>()
  const auditPath = options.auditPath ?? `${options.stagingRoot}.audit.jsonl`
  const auditIdentity = generateKeyPairSync("ed25519")
  const auditPublicKey = auditIdentity.publicKey
    .export({ format: "der", type: "spki" })
    .toString("base64url")
  let closed = false
  const now = options.now ?? Date.now
  function device(id: string) {
    if (closed || !options.authorizeDevice(id))
      throw new Error("VAULT_E_FORBIDDEN")
  }
  function owned(run: TrustedCapabilityRun) {
    if (
      run.serverId !== options.serverId ||
      run.profileId !== options.profileId ||
      run.ownerId !== options.ownerId
    )
      throw new Error("VAULT_E_GRANT_MISMATCH")
  }
  async function live(run: TrustedCapabilityRun) {
    owned(run)
    if (options.supportsPrivateRun?.(run) !== true)
      throw new Error("PRIVATE_DISCLOSURE_UNSUPPORTED")
    const current = await options.resolveRun(run.runId)
    if (closed || !current || !sameCapabilityRun(current, run))
      throw new Error("VAULT_E_GRANT_MISMATCH")
  }
  async function audit(event: Record<string, unknown>) {
    const payload = { ...event, at: now() },
      serialized = JSON.stringify(payload)
    const signedBytes = Buffer.from(
      `gora-vault-disclosure-audit/v1\0${serialized}`,
    )
    const proof = options.signAudit?.(signedBytes) ?? {
      signature: sign(null, signedBytes, auditIdentity.privateKey).toString(
        "base64url",
      ),
      publicKey: auditPublicKey,
      keyId: "process-local-unpaired",
    }
    await appendFile(auditPath, `${JSON.stringify({ payload, ...proof })}\n`, {
      mode: 0o600,
    })
    await chmod(auditPath, 0o600)
    await options.onAudit?.(payload)
  }
  async function serial<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const previous = locks.get(id) ?? Promise.resolve()
    const pending = previous.catch(() => {}).then(fn)
    locks.set(id, pending)
    try {
      return await pending
    } finally {
      if (locks.get(id) === pending) locks.delete(id)
    }
  }
  async function end(entry: Receipt, reason: string) {
    entry.state = "ended"
    requests.delete(entry.recipient.requestId)
    entry.key.fill(0)
    for (const f of entry.files.values()) f.hasher.dispose()
    await rm(join(options.stagingRoot, entry.id), {
      recursive: true,
      force: true,
    })
    receipts.delete(entry.id)
    await audit({
      kind: "ended",
      receiptId: entry.id,
      requestId: entry.recipient.requestId,
      reason,
    })
  }
  function receipt(id: string) {
    const entry = receipts.get(id)
    if (!entry || entry.state === "ended") throw new Error("VAULT_E_NO_GRANT")
    return entry
  }
  async function active(entry: Receipt) {
    if (entry.recipient.expiresAt <= now())
      throw new Error("VAULT_E_GRANT_EXPIRED")
    device(entry.deviceId)
    await live(entry.request.run)
  }
  async function uploadEntry(deviceId: string, raw: unknown) {
    device(deviceId)
    const a = disclosureUploadAuthSchema.parse(raw),
      entry = receipt(a.receiptId)
    if (
      entry.deviceId !== deviceId ||
      entry.uploadToken !== a.uploadToken ||
      entry.state !== "uploading"
    )
      throw new Error("VAULT_E_FORBIDDEN")
    await active(entry)
    return entry
  }
  function recipientMatches(a: DisclosureRecipient, b: DisclosureRecipient) {
    const { expiresAt: ax, ...ar } = a,
      { expiresAt: bx, ...br } = b
    return JSON.stringify(ar) === JSON.stringify(br) && ax <= bx && ax > now()
  }
  const service = {
    async request(
      run: TrustedCapabilityRun,
      input: unknown,
    ): Promise<DisclosureRecipient> {
      await live(run)
      const model = disclosureRequestInputSchema.parse(input)
      if (requests.size >= 512) throw new Error("VAULT_E_REQUEST_LIMIT")
      const recipient: DisclosureRecipient = {
        requestId: `vreq-${randomBytes(16).toString("base64url")}`,
        serverId: run.serverId,
        profileId: run.profileId,
        taskId: run.taskId,
        runId: run.runId,
        providerId: run.providerId,
        agentLineage: [...run.agentLineage],
        recipient: `${run.providerId} / ${run.agentName}`,
        expiresAt: now() + model.durationMs,
        supportsPrivateRun: true,
      }
      requests.set(recipient.requestId, {
        recipient: structuredClone(recipient),
        run: structuredClone(run),
      })
      await audit({ kind: "request", ...recipient })
      return structuredClone(recipient)
    },
    async lookup(
      deviceId: string,
      requestId: string,
    ): Promise<DisclosureRecipient> {
      device(deviceId)
      const req = requests.get(disclosureRequestIdSchema.parse(requestId))
      if (!req || req.recipient.expiresAt <= now())
        throw new Error("VAULT_E_NO_REQUEST")
      await live(req.run)
      return structuredClone(req.recipient)
    },
    /** Trusted private engine discovery; never an owner-supplied receipt ID.
     * Pending uploads are invisible until every exact version is verified. */
    async readyForRequest(run: TrustedCapabilityRun, requestId: string) {
      await live(run)
      const req = requests.get(disclosureRequestIdSchema.parse(requestId))
      if (
        !req ||
        !sameCapabilityRun(req.run, run) ||
        req.recipient.expiresAt <= now()
      )
        throw new Error("VAULT_E_NO_REQUEST")
      const entry = [...receipts.values()].find(
        (r) => r.recipient.requestId === requestId && r.state === "ready",
      )
      if (!entry) return null
      return serial(entry.id, async () => {
        if (
          requests.get(requestId) !== req ||
          receipts.get(entry.id) !== entry ||
          entry.state !== "ready"
        )
          throw new Error("VAULT_E_NO_REQUEST")
        await active(entry)
        if (
          requests.get(requestId) !== req ||
          receipts.get(entry.id) !== entry ||
          entry.state !== "ready"
        )
          throw new Error("VAULT_E_NO_REQUEST")
        return {
          receiptId: entry.id,
          expiresAt: entry.recipient.expiresAt,
          files: [...entry.files.values()].map((f) =>
            structuredClone(f.metadata),
          ),
        }
      })
    },
    /** The bound engine may end its own request after cancellation/expiry,
     * even when it is no longer live. It cannot target a different run. */
    async endRequest(
      run: TrustedCapabilityRun,
      requestId: string,
      reason: string,
    ) {
      const req = requests.get(disclosureRequestIdSchema.parse(requestId))
      if (!req) return
      owned(run)
      if (!sameCapabilityRun(req.run, run))
        throw new Error("VAULT_E_GRANT_MISMATCH")
      await serial("admission", async () => {
        requests.delete(requestId)
        for (const entry of [...receipts.values()].filter(
          (r) => r.recipient.requestId === requestId,
        ))
          await serial(entry.id, () => end(entry, reason))
      })
    },
    async begin(deviceId: string, raw: unknown) {
      return serial("admission", async () => {
        device(deviceId)
        const input = disclosureBeginSchema.parse(raw),
          req = requests.get(input.grant.requestId)
        if (!req || !recipientMatches(input.grant, req.recipient))
          throw new Error("VAULT_E_GRANT_MISMATCH")
        await live(req.run)
        if (
          [...receipts.values()].some(
            (entry) =>
              entry.recipient.requestId === req.recipient.requestId &&
              entry.state !== "ended",
          )
        )
          throw new Error("VAULT_E_REQUEST_ALREADY_APPROVED")
        if (
          receipts.size >= 16 ||
          [...receipts.values()].reduce(
            (n, r) =>
              n +
              [...r.files.values()].reduce((s, f) => s + f.metadata.size, 0),
            0,
          ) +
            input.files.reduce((n, f) => n + f.size, 0) >
            MAX_DISCLOSURE_BYTES
        )
          throw new Error("VAULT_E_QUOTA")
        if (
          new Set(input.files.map((f) => f.fileId)).size !==
            input.files.length ||
          new Set(input.files.map((f) => f.versionId)).size !==
            input.files.length
        )
          throw new Error("VAULT_E_GRANT_MISMATCH")
        const id = `dis-${randomBytes(16).toString("base64url")}`,
          uploadToken = randomBytes(32).toString("base64url")
        const entry: Receipt = {
          id,
          deviceId,
          vaultId: input.vaultId,
          request: req,
          recipient: input.grant,
          uploadToken,
          key: randomBytes(32),
          files: new Map(),
          state: "uploading",
        }
        try {
          for (const f of input.files)
            entry.files.set(f.versionId, {
              metadata: f,
              received: 0,
              chunks: [],
              hasher: await createDisclosureHasher(),
            })
          await mkdir(join(options.stagingRoot, id), { mode: 0o700 })
          receipts.set(id, entry)
          await active(entry)
          await audit({
            kind: "approved",
            receiptId: id,
            deviceId,
            vaultId: input.vaultId,
            ...input.grant,
            files: input.files.map(({ fileId, versionId, size }) => ({
              fileId,
              versionId,
              size,
            })),
          })
          await active(entry)
          return { receiptId: id, uploadToken }
        } catch (error) {
          await end(entry, "failed")
          throw error
        }
      })
    },
    async uploadChunk(deviceId: string, raw: unknown): Promise<void> {
      const input = disclosureChunkSchema.parse(raw)
      return serial(input.receiptId, async () => {
        let entry: Receipt | undefined
        try {
          entry = await uploadEntry(deviceId, {
            receiptId: input.receiptId,
            uploadToken: input.uploadToken,
          })
          const file = entry.files.get(input.versionId)
          if (
            !file ||
            file.received !== input.offset ||
            input.bytes.length > file.metadata.size - file.received ||
            [...entry.files.values()].reduce(
              (count, item) => count + item.chunks.length,
              0,
            ) >= 8192
          )
            throw new Error("VAULT_E_UPLOAD_MISMATCH")
          const index = file.chunks.length,
            path = join(
              options.stagingRoot,
              entry.id,
              `${input.versionId}-${index}.part`,
            ),
            nonce = randomBytes(12)
          const cipher = createCipheriv("aes-256-gcm", entry.key, nonce)
          cipher.setAAD(
            Buffer.from(
              `${entry.id}/${input.versionId}/${index}/${input.bytes.length}`,
            ),
          )
          const encrypted = Buffer.concat([
            nonce,
            cipher.update(input.bytes),
            cipher.final(),
            cipher.getAuthTag(),
          ])
          await writeFile(path, encrypted, { mode: 0o600, flag: "wx" })
          file.hasher.update(input.bytes)
          file.chunks.push({
            offset: file.received,
            size: input.bytes.length,
            path,
          })
          file.received += input.bytes.length
          await active(entry)
        } catch (error) {
          if (entry) await end(entry, "failed")
          throw error
        }
      })
    },
    async commit(
      deviceId: string,
      raw: unknown,
    ): Promise<{
      receiptId: string
    }> {
      const input = disclosureCommitSchema.parse(raw)
      return serial(input.receiptId, async () => {
        let entry: Receipt | undefined
        try {
          entry = await uploadEntry(deviceId, {
            receiptId: input.receiptId,
            uploadToken: input.uploadToken,
          })
          if (
            input.hashes.length !== entry.files.size ||
            new Set(input.hashes.map((h) => h.versionId)).size !==
              input.hashes.length
          )
            throw new Error("VAULT_E_UPLOAD_MISMATCH")
          for (const hash of input.hashes) {
            const f = entry.files.get(hash.versionId)
            if (
              !f ||
              f.received !== f.metadata.size ||
              f.hasher.final() !== hash.hash
            )
              throw new Error("VAULT_E_AUTH_FAIL")
          }
          await active(entry)
          for (const f of entry.files.values())
            for (const chunk of f.chunks) {
              const ready = chunk.path.replace(/\.part$/, ".bin")
              await rename(chunk.path, ready)
              chunk.path = ready
            }
          await audit({
            kind: "ready",
            receiptId: entry.id,
            requestId: entry.recipient.requestId,
            hashes: input.hashes,
          })
          await active(entry)
          entry.state = "ready"
          entry.uploadToken = ""
          return { receiptId: entry.id }
        } catch (error) {
          if (entry) await end(entry, "failed")
          throw error
        }
      })
    },
    async revoke(
      deviceId: string,
      receiptId: string,
      reason: string,
    ): Promise<void> {
      device(deviceId)
      await serial(receiptId, async () => {
        const entry = receipts.get(receiptId)
        if (!entry) return
        if (entry.deviceId !== deviceId) throw new Error("VAULT_E_FORBIDDEN")
        await end(entry, reason)
      })
    },
    async list(run: TrustedCapabilityRun, receiptId: string) {
      return serial(receiptId, async () => {
        const entry = receipt(receiptId)
        await live(run)
        if (
          !sameCapabilityRun(run, entry.request.run) ||
          entry.state !== "ready"
        )
          throw new Error("VAULT_E_GRANT_MISMATCH")
        await active(entry)
        return {
          receiptId: entry.id,
          expiresAt: entry.recipient.expiresAt,
          files: [...entry.files.values()].map((f) =>
            structuredClone(f.metadata),
          ),
        }
      })
    },
    async read(run: TrustedCapabilityRun, raw: unknown) {
      const input = disclosureReadSchema.parse(raw)
      return serial(input.receiptId, async () => {
        const entry = receipt(input.receiptId)
        await live(run)
        if (
          !sameCapabilityRun(run, entry.request.run) ||
          entry.state !== "ready"
        )
          throw new Error("VAULT_E_GRANT_MISMATCH")
        await active(entry)
        const f = entry.files.get(input.versionId)
        if (!f || input.offset > f.metadata.size)
          throw new Error("VAULT_E_GRANT_MISMATCH")
        const result = Buffer.alloc(
          Math.min(input.length, f.metadata.size - input.offset),
        )
        try {
          for (let index = 0; index < f.chunks.length; index++) {
            const c = f.chunks[index]
            if (
              c.offset + c.size <= input.offset ||
              c.offset >= input.offset + result.length
            )
              continue
            await active(entry)
            const info = await lstat(c.path)
            if (
              !info.isFile() ||
              info.isSymbolicLink() ||
              info.size !== c.size + 28 ||
              info.size > MAX_DISCLOSURE_CHUNK_BYTES + 28
            )
              throw new Error("VAULT_E_AUTH_FAIL")
            const encrypted = await readFile(c.path),
              decipher = createDecipheriv(
                "aes-256-gcm",
                entry.key,
                encrypted.subarray(0, 12),
              )
            decipher.setAAD(
              Buffer.from(`${entry.id}/${input.versionId}/${index}/${c.size}`),
            )
            decipher.setAuthTag(encrypted.subarray(-16))
            const plain = Buffer.concat([
              decipher.update(encrypted.subarray(12, -16)),
              decipher.final(),
            ])
            try {
              const start = Math.max(input.offset, c.offset),
                end = Math.min(input.offset + result.length, c.offset + c.size)
              plain.copy(
                result,
                start - input.offset,
                start - c.offset,
                end - c.offset,
              )
            } finally {
              plain.fill(0)
            }
          }
          await active(entry)
          return {
            bytes: result,
            eof: input.offset + result.length >= f.metadata.size,
          }
        } catch (error) {
          result.fill(0)
          throw error
        }
      })
    },
    async sweep() {
      for (const entry of [...receipts.values()])
        await serial(entry.id, async () => {
          if (!receipts.has(entry.id)) return
          try {
            await active(entry)
          } catch {
            await end(entry, "expired-or-task-ended")
          }
        })
      for (const [id, req] of requests) {
        try {
          if (req.recipient.expiresAt <= now()) throw new Error()
          await live(req.run)
        } catch {
          requests.delete(id)
        }
      }
    },
    async close() {
      if (closed) return
      closed = true
      clearInterval(timer)
      await serial("admission", async () => {})
      for (const entry of [...receipts.values()])
        await serial(entry.id, () => end(entry, "shutdown"))
      requests.clear()
    },
  }
  const timer = setInterval(() => {
    void service.sweep().catch((e) => options.onError?.(e))
  }, 1000)
  timer.unref?.()
  return service
}
export type VaultDisclosureService = Awaited<
  ReturnType<typeof createVaultDisclosureService>
>
