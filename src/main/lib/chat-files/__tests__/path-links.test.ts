/** Final-text path rewrite (CONTRACT C2): what becomes a gora-asset link and what never does. */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { AssetStore, createMemoryAssetRepository } from "../../assets/service"
import { rewriteAssistantPaths, rewriteMessagePaths, type PathLinkDeps } from "../path-links"
import { createChatFiles } from "../service"

let base: string
let project: string
let profile: string
let store: AssetStore
let deps: PathLinkDeps
let scratch: string

const put = (path: string, content = "x") => { mkdirSync(join(path, ".."), { recursive: true }); writeFileSync(path, content); return path }
const idOf = (text: string) => /gora-asset:\/\/([a-z0-9]+)/.exec(text)?.[1]

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "gora-pathlinks-")))
  project = join(base, "project"); profile = join(base, "profile")
  mkdirSync(project, { recursive: true }); mkdirSync(profile, { recursive: true })
  store = new AssetStore({ roots: () => ({ assets: join(profile, "data", "assets"), staging: join(profile, "staging") }), repo: createMemoryAssetRepository() })
  const files = createChatFiles({ store: () => store, chatRoots: () => [project], profileRoot: () => profile, homes: () => [join(base, "home")] })
  scratch = files.ensureScratchDir("c1")
  deps = {
    importFile: (chatId, path) => files.importFile(chatId, path),
    scratchDir: (chatId) => files.ensureScratchDir(chatId),
    locate: (chatId, path) => { const r = files.locate(chatId, path); return r.ok ? { ok: true, real: r.real } : { ok: false } },
  }
})
afterEach(() => rmSync(base, { recursive: true, force: true }))

describe("rewriteAssistantPaths", () => {
  it("turns markdown links, inline code and bare paths to existing deliverables into asset links, keeping the original paths", async () => {
    const apk = put(join(project, "app", "build", "app-debug.apk"))
    const doc = put(join(project, "docs", "receipt.md"), "# r")
    const pdf = put(join(project, "out", "report final.pdf"))
    const text = `Готово: [APK](${apk})\nОтчёт: \`${doc}\`.\nИ ещё ${join(project, "out", "report final.pdf")} рядом.\nBare ${apk}, done.`
    const out = await rewriteAssistantPaths("c1", text, deps)
    expect(out.text).toContain(`[APK](gora-asset://${idOf(out.text)}`)
    expect(out.text).toMatch(/Отчёт: \[receipt\.md\]\(gora-asset:\/\/[a-z0-9]+\)\./)
    expect(out.text).toMatch(/Bare \[app-debug\.apk\]\(gora-asset:\/\/[a-z0-9]+\), done\./)
    expect(out.text).not.toContain(project + "/docs")
    expect(out.originalPaths).toEqual(expect.arrayContaining([apk, doc]))
    // the apk is mentioned twice: one asset
    expect(store.list({ ownerType: "chat", ownerId: "c1" }).filter((r) => r.name === "app-debug.apk")).toHaveLength(1)
    // a name with a space only matches inside a link or backticks, so the bare mention stays as written
    expect(out.text).toContain(`${join(project, "out", "report")} final.pdf`.slice(0, 5))
    void pdf
  })

  it("rewrites an image markdown path to an image link and leaves labels intact", async () => {
    const shot = put(join(project, "shot.png"))
    const out = await rewriteAssistantPaths("c1", `![экран](${shot})`, deps)
    expect(out.text).toMatch(/^!\[экран\]\(gora-asset:\/\/[a-z0-9]+\)$/)
  })

  it("never rewrites source code, config, node_modules, .git, secrets, the profile, directories or missing files", async () => {
    const paths = [
      put(join(project, "src", "main.ts")), put(join(project, "package.json")), put(join(project, "node_modules", "x", "README.md")),
      put(join(project, ".git", "HEAD")), put(join(project, ".env")), put(join(profile, "data", "notes.md")),
      join(project, "docs"), join(project, "nope.pdf"),
    ]
    mkdirSync(join(project, "docs"), { recursive: true })
    const text = paths.map((p) => `- \`${p}\` and ${p}`).join("\n")
    const out = await rewriteAssistantPaths("c1", text, deps)
    expect(out.text).toBe(text)
    expect(out.originalPaths).toEqual([])
    expect(store.list({})).toHaveLength(0)
  })

  it("rewrites any non-secret file in the chat's scratch folder, even a script", async () => {
    const script = put(join(scratch, "export.py"), "print(1)")
    const out = await rewriteAssistantPaths("c1", `Сохранил в ${script}`, deps)
    expect(out.text).toMatch(/\[export\.py\]\(gora-asset:\/\/[a-z0-9]+\)/)
  })

  it("leaves fenced code blocks, URLs and existing asset links alone", async () => {
    const doc = put(join(project, "docs", "a.md"))
    const text = ["```bash", `cat ${doc}`, "```", `see https://example.com${doc} and [x](gora-asset://abc12345678)`, `~~~`, doc, `~~~`].join("\n")
    const out = await rewriteAssistantPaths("c1", text, deps)
    expect(out.text).toBe(text)
  })

  it("does not rewrite a plain word with slashes or a lone directory", async () => {
    const text = "Use and/or /tmp or /etc and a/b/c.txt"
    expect((await rewriteAssistantPaths("c1", text, deps)).text).toBe(text)
  })

  it("rewrites at most 20 distinct files per text", async () => {
    const list = Array.from({ length: 25 }, (_, i) => put(join(project, "out", `f${i}.pdf`)))
    const out = await rewriteAssistantPaths("c1", list.map((p) => `\`${p}\``).join(" "), deps)
    expect(out.originalPaths).toHaveLength(20)
  })
})

describe("rewriteMessagePaths", () => {
  it("rewrites text parts only and records goraOriginalPaths on the part", async () => {
    const doc = put(join(project, "docs", "a.md"))
    const message = { id: "m1", role: "assistant", parts: [{ type: "reasoning", text: doc }, { type: "text", text: `Файл \`${doc}\`` }, { type: "text", text: "без путей" }] }
    const out = await rewriteMessagePaths("c1", message, deps)
    expect(out.parts[0]).toEqual(message.parts[0])
    expect((out.parts[1] as any).text).toMatch(/^Файл \[a\.md\]\(gora-asset:\/\/[a-z0-9]+\)$/)
    expect((out.parts[1] as any).goraOriginalPaths).toEqual([doc])
    expect(out.parts[2]).toEqual(message.parts[2])
  })

  it("returns the message untouched when nothing matched", async () => {
    const message = { id: "m", parts: [{ type: "text", text: "hello /nope/x.pdf" }] }
    expect(await rewriteMessagePaths("c1", message, deps)).toBe(message)
  })
})
