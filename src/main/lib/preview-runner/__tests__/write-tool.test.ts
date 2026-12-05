import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { createPreviewAgentTools, LAUNCHER_WRITE_LIMIT, RUN_GUIDE_WRITE_LIMIT, WRITES_PER_RUN, writeGoraFile, type PreviewToolHost } from "../agent-tools"
import { readRunGuide } from "../run-guide"

let root = ""
let outside = ""
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "gora-write-")))
  outside = realpathSync(mkdtempSync(join(tmpdir(), "gora-write-out-")))
})
afterEach(() => {
  rmSync(root, { recursive: true, force: true })
  rmSync(outside, { recursive: true, force: true })
})

const host: PreviewToolHost = { start: async () => ({}), stop: async () => ({}), status: () => ({}), logs: () => [] }
const GUIDE = "# Run\n\nServices: api (port from PORT), web.\nEnv names: DATABASE_URL, API_KEY (values are not stored here).\n"

describe("write_file stays inside .gora", () => {
  it("writes RUN.md and launchers, replacing them whole, and creates the .gora folder", async () => {
    expect(await writeGoraFile(root, "RUN.md", GUIDE)).toMatch(/^written \.gora\/RUN\.md/)
    expect(readFileSync(join(root, ".gora", "RUN.md"), "utf8")).toBe(GUIDE)
    expect(await writeGoraFile(root, ".gora/preview.mjs", "import { spawn } from 'node:child_process'\n")).toMatch(/^written \.gora\/preview\.mjs/)
    expect(await writeGoraFile(root, "compose.yml", "services:\n  db:\n    image: postgres:16\n")).toMatch(/^written/)
    expect(await writeGoraFile(root, "RUN.md", "# Run 2")).toMatch(/^written/)
    expect(readFileSync(join(root, ".gora", "RUN.md"), "utf8")).toBe("# Run 2\n")
    // nothing but the three files (and the runner's own .gitignore) in .gora, nothing temporary left
    expect(readdirSync(join(root, ".gora")).sort()).toEqual([".gitignore", "RUN.md", "compose.yml", "preview.mjs"])
    expect(readdirSync(root)).toEqual([".gora"])
    expect(await readRunGuide(root)).toEqual({ content: "# Run 2\n", truncated: false })
  })

  it("accepts only bare names with the allowed kinds", async () => {
    for (const path of [".gitignore", "../x.mjs", "a/b.mjs", "/etc/x.mjs", ".gora/../x.mjs", ".gora/sub/x.mjs", "..", "x.mjs/../../y.mjs", "x\0.mjs", "", " "]) {
      expect(await writeGoraFile(root, path, "x = 1\n")).toMatch(/^error:/)
    }
    for (const path of ["preview.json", "preview-state.json", "run.md", "server.js", "package.json", "notes.txt", "start.sh", "x.log", "RUN.md.bak"]) {
      expect(await writeGoraFile(root, path, "x = 1\n")).toMatch(/^error: only RUN\.md/)
    }
    expect(existsSync(join(root, "x.mjs"))).toBe(false)
    expect(existsSync(join(root, ".gora", "preview.json"))).toBe(false)
  })

  it("refuses secret-like names", async () => {
    for (const path of ["secrets.yml", "token.mjs", "password.yaml", "credentials.yml", ".env.yml", "id_rsa.mjs", "private.yaml", "a.pem"]) {
      expect(await writeGoraFile(root, path, "a: 1\n")).toMatch(/^error:/)
    }
    expect(existsSync(join(root, ".gora"))).toBe(false)
  })

  it("refuses text that looks like a secret, but lets names and placeholders through", async () => {
    for (const content of [
      "API_KEY=abcdef123456",
      "export DB_PASSWORD='hunter2hunter2'",
      "  - SECRET_TOKEN: s3cr3tvalue",
      "key sk-abcdefghijklmnopqrstuvwxyz0123",
      "ghp_abcdefghijklmnopqrstuvwxyz0123456789",
      "-----BEGIN RSA PRIVATE KEY-----\nabc",
      "DATABASE_URL: postgres://app:realpass@db:5432/app",
      "AKIAABCDEFGHIJKLMNOP",
    ]) {
      expect(await writeGoraFile(root, "RUN.md", content)).toMatch(/^error: not written/)
    }
    expect(await writeGoraFile(root, "RUN.md", "API_KEY=<your key>\nDB_PASSWORD=${DB_PASSWORD:-postgres}\nDATABASE_URL=postgres://app:${DB_PASSWORD}@db/app\nSECRET_TOKEN=changeme\ndemo login: demo@example.com / demo123\n")).toMatch(/^written/)
  })

  it("limits size and refuses binary or empty text", async () => {
    expect(await writeGoraFile(root, "RUN.md", "a".repeat(RUN_GUIDE_WRITE_LIMIT + 1))).toMatch(/^error: too long/)
    expect(await writeGoraFile(root, "RUN.md", "a".repeat(RUN_GUIDE_WRITE_LIMIT))).toMatch(/^written/)
    expect(await writeGoraFile(root, "x.mjs", "a".repeat(LAUNCHER_WRITE_LIMIT + 1))).toMatch(/^error: too long/)
    expect(await writeGoraFile(root, "x.mjs", "é".repeat(LAUNCHER_WRITE_LIMIT / 2 + 1))).toMatch(/^error: too long/)
    expect(await writeGoraFile(root, "x.mjs", "a\0b")).toMatch(/^error: text only/)
    expect(await writeGoraFile(root, "x.mjs", "  \n")).toMatch(/^error: empty/)
    expect(existsSync(join(root, ".gora", "x.mjs"))).toBe(false)
  })

  it("never follows a .gora that is a link", async () => {
    symlinkSync(outside, join(root, ".gora"))
    expect(await writeGoraFile(root, "RUN.md", GUIDE)).toMatch(/^error:/)
    expect(readdirSync(outside)).toEqual([])
    expect(await readRunGuide(root)).toBeNull()
  })

  it("replaces a link at the target instead of writing through it", async () => {
    mkdirSync(join(root, ".gora"))
    const victim = join(outside, "victim.txt")
    writeFileSync(victim, "keep me")
    symlinkSync(victim, join(root, ".gora", "RUN.md"))
    symlinkSync(victim, join(root, ".gora", "preview.mjs"))
    expect(await readRunGuide(root)).toBeNull()
    expect(await writeGoraFile(root, "RUN.md", GUIDE)).toMatch(/^written/)
    expect(await writeGoraFile(root, "preview.mjs", "export {}\n")).toMatch(/^written/)
    expect(readFileSync(victim, "utf8")).toBe("keep me")
    expect(lstatSync(join(root, ".gora", "RUN.md")).isSymbolicLink()).toBe(false)
    expect(readFileSync(join(root, ".gora", "RUN.md"), "utf8")).toBe(GUIDE)
  })

  it("refuses a name that is a folder", async () => {
    mkdirSync(join(root, ".gora", "x.mjs"), { recursive: true })
    expect(await writeGoraFile(root, "x.mjs", "export {}\n")).toMatch(/^error: that name is a folder/)
  })

  it("the tool caps the writes of one helper run and reports errors as text", async () => {
    const tools = createPreviewAgentTools(root, host)
    expect(tools.definitions.map((definition) => definition.name)).toContain("write_file")
    for (let index = 0; index < WRITES_PER_RUN; index += 1) expect(await tools.call("write_file", { path: `s${index}.mjs`, content: "export {}\n" })).toMatch(/^written/)
    expect(await tools.call("write_file", { path: "more.mjs", content: "export {}\n" })).toMatch(/^error: at most/)
    expect(existsSync(join(root, ".gora", "more.mjs"))).toBe(false)
    expect(await createPreviewAgentTools(root, host).call("write_file", { path: 5 })).toMatch(/^error:/)
  })

  it("truncates a long guide for the prompt and says so", async () => {
    await writeGoraFile(root, "RUN.md", "x".repeat(12_000))
    const guide = await readRunGuide(root, 8000)
    expect(guide?.content.length).toBe(8000)
    expect(guide?.truncated).toBe(true)
  })
})
