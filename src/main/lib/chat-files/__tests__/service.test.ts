/**
 * File delivery (CONTRACT C2): confinement, kinds/mime, dedupe and the
 * markdown the agent pastes. Temp folders and an in-memory asset repository.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { AssetStore, createMemoryAssetRepository, toPublicAsset } from "../../assets/service"
import { storeComposerUpload } from "../composer-upload"
import { runSendFileTool } from "../send-file-tool"
import { chatFileMarkdown, createChatFiles, isSecretFileName, type ChatFiles } from "../service"

let base: string
let project: string
let profile: string
let home: string
let outside: string
let store: AssetStore
let files: ChatFiles

const put = (path: string, content = "x") => { mkdirSync(join(path, ".."), { recursive: true }); writeFileSync(path, content); return path }

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "gora-chatfiles-")))
  project = join(base, "project"); profile = join(base, "profile"); home = join(base, "home"); outside = join(base, "outside")
  for (const dir of [project, profile, home, outside]) mkdirSync(dir, { recursive: true })
  store = new AssetStore({ roots: () => ({ assets: join(profile, "data", "assets"), staging: join(profile, "staging") }), repo: createMemoryAssetRepository() })
  files = createChatFiles({ store: () => store, chatRoots: () => [project], profileRoot: () => profile, homes: () => [home], maxBytes: 1024 })
})
afterEach(() => rmSync(base, { recursive: true, force: true }))

describe("importFile confinement", () => {
  it("imports a document of the project as a chat-file with its real mime and a downloadable name", async () => {
    const result = await files.importFile("c1", put(join(project, "docs", "Отчёт.pdf"), "%PDF"))
    expect(result).toMatchObject({ ok: true, file: { name: "Отчёт.pdf", mime: "application/pdf", kind: "chat-file", size: 4, image: false } })
    if (!result.ok) return
    expect(result.file.markdown).toBe(`[Отчёт.pdf](gora-asset://${result.file.assetId})`)
    expect(store.get(result.file.assetId)).toMatchObject({ kind: "chat-file", ownerType: "chat", ownerId: "c1" })
  })

  it("exposes id, name, mime, size and kind through the public asset record clients read with assets.get", async () => {
    const result = await files.importFile("c1", put(join(project, "a.zip"), "zip"))
    if (!result.ok) throw new Error("import failed")
    expect(toPublicAsset(store.get(result.file.assetId)!)).toMatchObject({ id: result.file.assetId, name: "a.zip", mime: "application/zip", size: 3, kind: "chat-file" })
  })

  it("keeps pictures as chat-image with image markdown, and unknown types as octet-stream", async () => {
    const png = await files.importFile("c1", put(join(project, "shot.png"), "png"))
    expect(png).toMatchObject({ ok: true, file: { kind: "chat-image", mime: "image/png", image: true } })
    if (png.ok) expect(png.file.markdown).toBe(`![shot.png](gora-asset://${png.file.assetId})`)
    const apk = await files.importFile("c1", put(join(project, "app-debug.apk"), "apk"))
    expect(apk).toMatchObject({ ok: true, file: { kind: "chat-file", mime: "application/octet-stream" } })
    const svg = await files.importFile("c1", put(join(project, "logo.svg"), "<svg/>"))
    expect(svg).toMatchObject({ ok: true, file: { kind: "chat-file", image: false } })
  })

  it("refuses a file outside the roots, a symlink that escapes, and the profile", async () => {
    const secretDoc = put(join(outside, "notes.md"))
    expect(await files.importFile("c1", secretDoc)).toMatchObject({ ok: false, error: "outside" })
    symlinkSync(secretDoc, join(project, "link.md"))
    expect(await files.importFile("c1", join(project, "link.md"))).toMatchObject({ ok: false, error: "outside" })
    symlinkSync(outside, join(project, "dir-link"))
    expect(await files.importFile("c1", join(project, "dir-link", "notes.md"))).toMatchObject({ ok: false, error: "outside" })
    const profileFile = put(join(profile, "data", "report.md"))
    expect(await files.importFile("c1", profileFile)).toMatchObject({ ok: false, error: "outside" })
  })

  it("refuses private files even inside the project: .env, keys, databases, .git, ~/.ssh", async () => {
    for (const name of [".env", ".env.local", "server.pem", "agents.db", "id_rsa", "x.sqlite"]) {
      expect(await files.importFile("c1", put(join(project, name)))).toMatchObject({ ok: false, error: "outside" })
    }
    expect(await files.importFile("c1", put(join(project, ".git", "config")))).toMatchObject({ ok: false, error: "outside" })
    expect(await files.importFile("c1", put(join(home, ".ssh", "id_ed25519.pub")))).toMatchObject({ ok: false, error: "outside" })
    expect(await files.importFile("c1", put(join(project, ".env.example"), "A=1"))).toMatchObject({ ok: true })
    expect(isSecretFileName("credentials.json")).toBe(true)
    expect(isSecretFileName("report.md")).toBe(false)
  })

  it("accepts the per-chat scratch folder (created on demand) and rejects another chat's", async () => {
    const scratch = files.ensureScratchDir("chat-A")
    expect(scratch).toBe(join(profile, "tmp", "chat-chat-A"))
    expect(await files.importFile("chat-A", put(join(scratch, "result.csv"), "a,b"))).toMatchObject({ ok: true, file: { mime: "text/csv" } })
    const other = put(join(files.ensureScratchDir("chat-B"), "x.csv"))
    expect(await files.importFile("chat-A", other)).toMatchObject({ ok: false, error: "outside" })
    // a secret name stays refused in the scratch folder too
    expect(await files.importFile("chat-A", put(join(scratch, ".env")))).toMatchObject({ ok: false, error: "outside" })
  })

  it("reports not_found for a missing file or a directory and too_large over the limit", async () => {
    expect(await files.importFile("c1", join(project, "missing.pdf"))).toMatchObject({ ok: false, error: "not_found" })
    mkdirSync(join(project, "dir"))
    expect(await files.importFile("c1", join(project, "dir"))).toMatchObject({ ok: false, error: "not_found" })
    const big = await files.importFile("c1", put(join(project, "big.zip"), "z".repeat(2048)))
    expect(big).toMatchObject({ ok: false, error: "too_large" })
    if (!big.ok) expect(big.message).toMatch(/limit/)
  })

  it("resolves a path relative to the project and ~/ against the home", async () => {
    put(join(project, "docs", "plan.md"), "# plan")
    expect(await files.importFile("c1", "docs/plan.md")).toMatchObject({ ok: true, file: { name: "plan.md" } })
    put(join(home, "Downloads", "x.txt"))
    expect(await files.importFile("c1", "~/Downloads/x.txt")).toMatchObject({ ok: false, error: "outside" })
  })
})

describe("roots that contain private folders", () => {
  it("still refuses the profile and ~/.ssh when a project folder encloses them, but allows a project inside the profile", async () => {
    const wide = createChatFiles({ store: () => store, chatRoots: () => [base], profileRoot: () => profile, homes: () => [home], maxBytes: 1024 })
    expect(await wide.importFile("c1", put(join(profile, "data", "agents.txt")))).toMatchObject({ ok: false, error: "outside" })
    expect(await wide.importFile("c1", put(join(home, ".ssh", "known_hosts")))).toMatchObject({ ok: false, error: "outside" })
    expect(await wide.importFile("c1", put(join(home, "notes.md")))).toMatchObject({ ok: true })
    const inProfile = join(profile, "projects", "demo")
    const nested = createChatFiles({ store: () => store, chatRoots: () => [inProfile], profileRoot: () => profile, homes: () => [home], maxBytes: 1024 })
    expect(await nested.importFile("c1", put(join(inProfile, "README.md")))).toMatchObject({ ok: true })
    expect(await nested.importFile("c1", put(join(profile, "data", "x.md")))).toMatchObject({ ok: false, error: "outside" })
  })
})

describe("dedupe", () => {
  it("returns the same asset for the same bytes and name in one chat, a new one for other bytes or another chat", async () => {
    const path = put(join(project, "a.md"), "one")
    const first = await files.importFile("c1", path)
    const again = await files.importFile("c1", path)
    expect(first.ok && again.ok && first.file.assetId === again.file.assetId).toBe(true)
    expect(store.list({ ownerType: "chat", ownerId: "c1" })).toHaveLength(1)
    writeFileSync(path, "two")
    const changed = await files.importFile("c1", path)
    expect(changed.ok && first.ok && changed.file.assetId !== first.file.assetId).toBe(true)
    const otherChat = await files.importFile("c2", path)
    expect(otherChat.ok && changed.ok && otherChat.file.assetId !== changed.file.assetId).toBe(true)
  })

  it("dedupes composer uploads by sha256 and name and refuses an oversized one", () => {
    const a = storeComposerUpload(store, { name: "spec.pdf", data: Buffer.from("pdf") })
    const b = storeComposerUpload(store, { name: "spec.pdf", data: Buffer.from("pdf") })
    expect(b.assetId).toBe(a.assetId)
    expect(a).toMatchObject({ mime: "application/pdf", size: 3 })
    expect(store.get(a.assetId)).toMatchObject({ kind: "chat-file", ownerType: "chat-upload" })
    expect(storeComposerUpload(store, { name: "spec.pdf", data: Buffer.from("other") }).assetId).not.toBe(a.assetId)
  })
})

describe("send_file tool", () => {
  it("returns one markdown line per file, mixing images and documents, with errors for the rest", async () => {
    const out = await runSendFileTool({ paths: [put(join(project, "a.pdf")), put(join(project, "b.png")), join(outside, "no.txt"), join(project, "gone.txt")] }, { chatId: "c1" }, files)
    expect(out.ok).toBe(true)
    const lines = out.markdown.split("\n")
    expect(lines).toHaveLength(2)
    expect(lines[0]).toMatch(/^\[a\.pdf\]\(gora-asset:\/\/[a-z0-9]+\)$/)
    expect(lines[1]).toMatch(/^!\[b\.png\]\(gora-asset:\/\/[a-z0-9]+\)$/)
    expect(out.errors).toHaveLength(2)
    expect(out.files[0]).toMatchObject({ name: "a.pdf", mime: "application/pdf", size: 1 })
  })

  it("writes inline content into the scratch folder without overwriting and sends it", async () => {
    const one = await runSendFileTool({ content: { name: "../evil/report.md", text: "# hi" } }, { chatId: "c1" }, files)
    const two = await runSendFileTool({ content: { name: "report.md", text: "# again" } }, { chatId: "c1" }, files)
    expect(one.files[0]!.name).toBe("report.md")
    expect(two.files[0]!.name).toBe("report-2.md")
    expect(one.files[0]!.assetId).not.toBe(two.files[0]!.assetId)
  })

  it("explains what is missing and truncates a long caption instead of failing", async () => {
    expect(await runSendFileTool({}, { chatId: "c1" }, files)).toMatchObject({ ok: false, errors: ["Pass paths or content."] })
    const out = await runSendFileTool({ paths: [put(join(project, "p.png"))], caption: "c".repeat(5000) }, { chatId: "c1" }, files)
    expect(out.ok).toBe(true)
    expect(out.markdown.startsWith(`![${"c".repeat(1000)}](`)).toBe(true)
  })
})

describe("markdown", () => {
  it("strips brackets and newlines from the label", () => {
    expect(chatFileMarkdown("a [b]\nc.txt", "id12345678", false)).toBe("[a b c.txt](gora-asset://id12345678)")
  })
})
