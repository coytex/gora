import { afterEach, describe, expect, it } from "vitest"
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { conflictName, createWritebackBackend, isFinderMetadata, type VaultFinderTarget } from "../private-writeback"
import type { PrivateEntry } from "../private-dav"

const secrets = { isEncryptionAvailable: () => true, encryptString: (value: string) => Buffer.from(`k:${value}`), decryptString: (value: Buffer) => value.toString().slice(2) }
async function* stream(...parts: string[]) { for (const part of parts) yield Buffer.from(part) }
const text = async (bytes: Uint8Array) => Buffer.from(bytes).toString()

function fakeVault() {
  const entries: PrivateEntry[] = [], contents = new Map<string, Buffer>()
  let online = true, unlocked = true, versions = 0
  const target: VaultFinderTarget = {
    isUnlocked: () => unlocked,
    list: async () => entries.map((entry) => ({ ...entry })),
    read: async (entry, range) => new Uint8Array(contents.get(entry.id)!.subarray(range?.start ?? 0, range?.end)),
    async upload(input) {
      if (!online) throw new Error("offline")
      const existing = input.fileId ? entries.find((entry) => entry.id === input.fileId) : entries.find((entry) => entry.parentId === input.parentId && entry.name === input.name)
      if ((input.fileId && existing?.version !== input.expectedVersion) || (!input.fileId && existing)) throw Object.assign(new Error("changed"), { code: "VAULT_E_CAS_CONFLICT" })
      const { size } = await input.source.fingerprint(), parts: Buffer[] = []
      for (let offset = 0; offset < size; offset += 7) parts.push(Buffer.from(await input.source.read(offset, Math.min(7, size - offset))))
      const id = existing?.id ?? `f${entries.length + 1}`, version = `v${++versions}`
      contents.set(id, Buffer.concat(parts))
      if (existing) Object.assign(existing, { version, size })
      else entries.push({ id, parentId: input.parentId, name: input.name, kind: "file", version, size, modifiedAt: 1 })
    },
    mkdir: async () => {}, move: async () => {},
    remove: async (entry) => { entries.splice(entries.findIndex((item) => item.id === entry.id), 1) },
  }
  return { target, entries, contents, setOnline(value: boolean) { online = value }, setUnlocked(value: boolean) { unlocked = value } }
}

let directory: string
afterEach(async () => { if (directory) await rm(directory, { recursive: true, force: true }) })

describe("Finder write-back queue", () => {
  it("answers Finder at once, lists the queued file and uploads it when back online", async () => {
    directory = await mkdtemp(join(tmpdir(), "gora-writeback-"))
    const vault = fakeVault(); vault.setOnline(false)
    const queue = await createWritebackBackend({ target: vault.target, directory, secrets, retryMs: { initial: 10, max: 20 } })
    await queue.write({ entry: null, parentId: null, name: "QA-report.txt", body: stream("hello ", "encrypted ", "world"), length: null, expectedVersion: null })
    const listed = (await queue.list()).find((entry) => entry.name === "QA-report.txt")!
    expect(listed.size).toBe(21)
    expect(await text(await queue.read(listed, { start: 6, end: 15 }))).toBe("encrypted")
    // No plaintext on disk: spool and metadata are encrypted.
    for (const name of await readdir(directory)) expect((await readFile(join(directory, name)).catch(() => Buffer.alloc(0))).includes("encrypted")).toBe(false)
    expect(queue.status().pending).toBe(1)
    vault.setOnline(true); queue.flush()
    expect(await queue.drain(2_000)).toBe(true)
    expect(vault.contents.get("f1")!.toString()).toBe("hello encrypted world")
    expect((await queue.list()).filter((entry) => entry.name === "QA-report.txt")).toHaveLength(1)
    queue.close()
  })

  it("survives a restart and keeps Finder metadata out of the vault", async () => {
    directory = await mkdtemp(join(tmpdir(), "gora-writeback-"))
    const vault = fakeVault(); vault.setUnlocked(false)
    const first = await createWritebackBackend({ target: vault.target, directory, secrets })
    await first.write({ entry: null, parentId: null, name: ".DS_Store", body: stream("meta"), length: 4, expectedVersion: null })
    await first.write({ entry: null, parentId: null, name: "._QA-photo.jpg", body: stream("apple"), length: 5, expectedVersion: null })
    await first.write({ entry: null, parentId: null, name: "QA-photo.jpg", body: stream("jpeg"), length: 4, expectedVersion: null })
    expect((await first.list()).map((entry) => entry.name).sort()).toEqual([".DS_Store", "._QA-photo.jpg", "QA-photo.jpg"])
    first.close()
    vault.setUnlocked(true)
    const second = await createWritebackBackend({ target: vault.target, directory, secrets, retryMs: { initial: 10, max: 20 } })
    second.flush()
    expect(await second.drain(2_000)).toBe(true)
    expect(vault.entries.map((entry) => entry.name)).toEqual(["QA-photo.jpg"])
    second.close()
  })

  it("never overwrites a file changed meanwhile: it keeps both", async () => {
    directory = await mkdtemp(join(tmpdir(), "gora-writeback-"))
    const vault = fakeVault(); vault.entries.push({ id: "f9", parentId: null, name: "QA-notes.txt", kind: "file", version: "v0", size: 3, modifiedAt: 1 }); vault.contents.set("f9", Buffer.from("old"))
    vault.setOnline(false)
    const queue = await createWritebackBackend({ target: vault.target, directory, secrets, retryMs: { initial: 10, max: 20 } })
    const entry = (await queue.list())[0]
    await queue.write({ entry, parentId: null, name: entry.name, body: stream("mine"), length: 4, expectedVersion: "v0" })
    vault.entries[0].version = "v-other"
    vault.setOnline(true); queue.flush()
    expect(await queue.drain(2_000)).toBe(true)
    expect(vault.entries.map((item) => item.name)).toEqual(["QA-notes.txt", conflictName("QA-notes.txt")])
    queue.close()
  })

  it("recognises Finder metadata names", () => {
    expect(isFinderMetadata(".DS_Store")).toBe(true)
    expect(isFinderMetadata("._report.pdf")).toBe(true)
    expect(isFinderMetadata("report.pdf")).toBe(false)
  })
})

describe("Finder create-then-write sequence", () => {
  it("does not make a conflict copy when the lock still names the uploaded queued version", async () => {
    directory = await mkdtemp(join(tmpdir(), "gora-writeback-"))
    const vault = fakeVault()
    const queue = await createWritebackBackend({ target: vault.target, directory, secrets, retryMs: { initial: 10, max: 20 } })
    await queue.write({ entry: null, parentId: null, name: "QA-big.bin", body: stream(""), length: 0, expectedVersion: null })
    const queuedVersion = (await queue.list())[0].version!
    expect(await queue.drain(2_000)).toBe(true)
    const landed = (await queue.list())[0]
    await queue.write({ entry: landed, parentId: null, name: "QA-big.bin", body: stream("content"), length: 7, expectedVersion: queuedVersion })
    expect(await queue.drain(2_000)).toBe(true)
    expect(vault.entries.map((entry) => entry.name)).toEqual(["QA-big.bin"])
    expect(vault.contents.get(vault.entries[0].id)!.toString()).toBe("content")
    queue.close()
  })
})

describe("resumable uploads", () => {
  it("resumes an interrupted upload with the same file and version instead of restaging", async () => {
    directory = await mkdtemp(join(tmpdir(), "gora-writeback-"))
    const calls: Array<{ newFileId?: string; resumeVersionId?: string }> = []
    let fail = true
    const vault = fakeVault(), upload = vault.target.upload
    vault.target.upload = async (input) => {
      calls.push({ newFileId: input.newFileId, resumeVersionId: input.resumeVersionId })
      input.onVersion?.("ab".repeat(16))
      if (fail) { fail = false; throw new Error("tunnel dropped") }
      await upload(input)
    }
    const queue = await createWritebackBackend({ target: vault.target, directory, secrets, retryMs: { initial: 10, max: 20 } })
    await queue.write({ entry: null, parentId: null, name: "QA-large.bin", body: stream("segments"), length: 8, expectedVersion: null })
    expect(await queue.drain(2_000)).toBe(true)
    expect(calls).toHaveLength(2)
    expect(calls[0].resumeVersionId).toBeUndefined()
    expect(calls[1]).toEqual({ newFileId: calls[0].newFileId, resumeVersionId: "ab".repeat(16) })
    queue.close()
  })
})
