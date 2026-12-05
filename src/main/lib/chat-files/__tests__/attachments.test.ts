/** User → agent documents: materialization into <worktree>/.gora-attachments and the prompt lines. */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { AssetStore, createMemoryAssetRepository } from "../../assets/service"
import { ATTACHMENTS_DIR, formatAttachmentSize, materializeAttachments } from "../attachments"
import { storeComposerUpload } from "../composer-upload"
import { buildUserMessage } from "../../runs/engine"

let base: string
let cwd: string
let store: AssetStore

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "gora-attach-")))
  cwd = join(base, "work")
  mkdirSync(cwd, { recursive: true })
  store = new AssetStore({ roots: () => ({ assets: join(base, "assets"), staging: join(base, "staging") }), repo: createMemoryAssetRepository() })
})
afterEach(() => rmSync(base, { recursive: true, force: true }))

describe("materializeAttachments", () => {
  it("copies the asset into .gora-attachments with its name and names it in the prompt line", async () => {
    const up = storeComposerUpload(store, { name: "Договор.pdf", data: Buffer.from("%PDF-1.4") })
    const out = await materializeAttachments({ cwd, store, files: [{ assetId: up.assetId, filename: "Договор.pdf", mediaType: "application/pdf" }] })
    expect(out.lines).toEqual(["[attached: .gora-attachments/Договор.pdf (application/pdf, 8 B)]"])
    expect(readFileSync(join(cwd, ATTACHMENTS_DIR, "Договор.pdf"), "utf8")).toBe("%PDF-1.4")
    expect(readFileSync(join(cwd, ATTACHMENTS_DIR, ".gitignore"), "utf8")).toBe("*\n")
  })

  it("never overwrites: the same bytes reuse the file, other bytes under the same name get a suffix", async () => {
    const a = storeComposerUpload(store, { name: "data.csv", data: Buffer.from("a,b") })
    const b = storeComposerUpload(store, { name: "data.csv", data: Buffer.from("c,d,e") })
    const first = await materializeAttachments({ cwd, store, files: [{ assetId: a.assetId, filename: "data.csv" }] })
    const again = await materializeAttachments({ cwd, store, files: [{ assetId: a.assetId, filename: "data.csv" }] })
    const second = await materializeAttachments({ cwd, store, files: [{ assetId: b.assetId, filename: "data.csv" }] })
    expect(first.saved[0]!.name).toBe("data.csv")
    expect(again.saved[0]!.name).toBe("data.csv")
    expect(second.saved[0]!.name).toBe("data-2.csv")
    expect(readFileSync(join(cwd, ATTACHMENTS_DIR, "data.csv"), "utf8")).toBe("a,b")
  })

  it("strips path tricks from the file name", async () => {
    const up = storeComposerUpload(store, { name: "x.txt", data: Buffer.from("x") })
    const out = await materializeAttachments({ cwd, store, files: [{ assetId: up.assetId, filename: "../../etc/passwd" }] })
    expect(out.saved[0]!.path.startsWith(join(cwd, ATTACHMENTS_DIR) + "/")).toBe(true)
    expect(existsSync(join(base, "etc"))).toBe(false)
  })

  it("reports an unknown asset, and an asset that is not a chat file, as unavailable without failing", async () => {
    const foreign = store.createFromBufferSync({ kind: "diary-attachment", ownerType: "diary-entry", ownerId: "e1", name: "secret.txt", data: Buffer.from("s") })
    const out = await materializeAttachments({ cwd, store, files: [{ assetId: "zzzzzzzzzz", filename: "gone.pdf" }, { assetId: foreign.id, filename: "secret.txt" }] })
    expect(out.lines).toEqual(["[attachment unavailable: gone.pdf]", "[attachment unavailable: secret.txt]"])
    expect(existsSync(join(cwd, ATTACHMENTS_DIR, "secret.txt"))).toBe(false)
  })

  it("accepts a file an agent delivered earlier (chat-file owned by a chat)", async () => {
    const delivered = store.createFromBufferSync({ kind: "chat-file", ownerType: "chat", ownerId: "c1", name: "plan.md", mime: "text/markdown", data: Buffer.from("# plan") })
    const out = await materializeAttachments({ cwd, store, files: [{ assetId: delivered.id }] })
    expect(out.lines[0]).toBe("[attached: .gora-attachments/plan.md (text/markdown, 6 B)]")
  })
})

describe("formatAttachmentSize and the stored message", () => {
  it("formats sizes", () => {
    expect([formatAttachmentSize(10), formatAttachmentSize(2048), formatAttachmentSize(5 * 1024 * 1024)]).toEqual(["10 B", "2.0 KB", "5.0 MB"])
  })

  it("stores data-file parts in the user message", () => {
    const message = buildUserMessage("m1", { prompt: "look", files: [{ assetId: "abc12345", filename: "a.pdf", mediaType: "application/pdf", size: 3 }] }, { provider: "claude-code" })
    expect(message.parts).toEqual([
      { type: "text", text: "look" },
      { type: "data-file", data: { assetId: "abc12345", filename: "a.pdf", mediaType: "application/pdf", size: 3 } },
    ])
  })
})
