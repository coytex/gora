/**
 * `projects.createNew` / `createStatus` / `cloneFromGitHub` / `missingPaths` /
 * `listServerDirectories` against a real in-memory database and a server-like
 * layout in a temp dir (`<tmp>/profile`, `<tmp>/files/workspaces`):
 * empty projects are folder + README + git on main with a main chat; an
 * existing folder is never touched; an uploaded archive is unpacked safely;
 * failures clean up after themselves; agent tokens are refused; roots carry
 * human labels and cannot be registered whole.
 */
import Database from "better-sqlite3"
import { drizzle } from "drizzle-orm/better-sqlite3"
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { migrateDatabase, REPO_MIGRATIONS_DIR } from "../../db/migrate"
import * as schema from "../../db/schema"

const current = vi.hoisted(() => ({ database: null as any, sqlite: null as any }))
vi.mock("../../db", async (importOriginal) => ({ ...(await importOriginal<any>()), getDatabase: () => current.database, getSqlite: () => current.sqlite, isDatabaseOpen: () => true }))

const { installRuntime } = await import("../../../runtime")
const { createTestRuntime } = await import("../../../runtime/testing")
const { projectsRouter } = await import("../../trpc/routers/projects")
const { defaultProjectCreationDeps, resetProjectCreationsForTests, startProjectCreation, waitForProjectCreation } = await import("../create")
const { getAssetStore } = await import("../../assets/service")
const { PROJECT_IMPORT_KIND, PROJECT_IMPORT_OWNER } = await import("../ids")
const { writeTarGz } = await import("../tar")

let tmp: string
let workspaces: string
const savedEnv = { ...process.env }

const device = () => projectsRouter.createCaller({ identity: { kind: "device", deviceId: "phone-1" }, getWindow: () => null })
const agent = () => projectsRouter.createCaller({ identity: { kind: "agent", tokenId: "t", scopes: ["projects:read"] }, getWindow: () => null })

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), "gora-create-new-"))
  mkdirSync(join(tmp, "profile", "home"), { recursive: true })
  workspaces = join(tmp, "files", "workspaces")
  mkdirSync(workspaces, { recursive: true })
  installRuntime(createTestRuntime({ profileRoot: join(tmp, "profile"), paths: { home: join(tmp, "profile", "home") } }))
  delete process.env.GORA_APPROVED_ROOTS
  delete process.env.GORA_PROJECTS_ROOT
  delete process.env.GORA_FILES_ROOT
})
afterAll(() => {
  process.env = savedEnv
  rmSync(tmp, { recursive: true, force: true })
})
beforeEach(() => {
  current.sqlite = new Database(":memory:")
  current.database = drizzle(current.sqlite, { schema })
  migrateDatabase(current.database, REPO_MIGRATIONS_DIR)
  resetProjectCreationsForTests()
})
afterEach(() => {
  current.sqlite.close()
})

describe("projects.createNew", () => {
  it("empty: creates <files>/workspaces/<slug> with README and git on main, registers it with its main chat", async () => {
    const status = await device().createNew({ name: "Сайт студии", source: { kind: "empty" } })
    expect(status.status).toBe("done")
    if (status.status !== "done") return
    expect(status.path).toBe(join(workspaces, "sayt-studii"))
    expect(status.project).toMatchObject({ name: "Сайт студии", path: join(workspaces, "sayt-studii") })
    expect(readFileSync(join(status.path, "README.md"), "utf8")).toContain("# Сайт студии")
    expect(readFileSync(join(status.path, ".git", "HEAD"), "utf8").trim()).toBe("ref: refs/heads/main")
    // A first commit, so task worktrees can branch from main, and a clean tree.
    expect(execFileSync("git", ["-C", status.path, "rev-parse", "--verify", "HEAD^{commit}"], { encoding: "utf8" }).trim()).toMatch(/^[0-9a-f]{40}$/)
    expect(execFileSync("git", ["-C", status.path, "status", "--porcelain"], { encoding: "utf8" }).trim()).toBe("")
    expect(readdirSync(workspaces).some((entry) => entry.includes(".gora-partial-"))).toBe(false)
    const chat = current.sqlite.prepare("SELECT kind FROM chats WHERE project_id = ?").get(status.project.id) as { kind: string } | undefined
    expect(chat?.kind).toBe("project")
    expect(await device().createStatus({ opId: status.opId })).toMatchObject({ status: "done" })
  })

  it("refuses an existing folder (never touching it), bad names and agent tokens — in Russian", async () => {
    mkdirSync(join(workspaces, "taken"))
    writeFileSync(join(workspaces, "taken", "keep.txt"), "mine")
    await expect(device().createNew({ name: "Taken", source: { kind: "empty" } })).rejects.toThrow(/уже есть/)
    expect(readFileSync(join(workspaces, "taken", "keep.txt"), "utf8")).toBe("mine")
    await expect(device().createNew({ name: "  ", source: { kind: "empty" } })).rejects.toThrow("Введите название проекта")
    await expect(device().createNew({ name: "🚀", source: { kind: "empty" } })).rejects.toThrow(/буквы или цифры/)
    await expect(agent().createNew({ name: "x", source: { kind: "empty" } })).rejects.toMatchObject({ code: "FORBIDDEN" })
    await expect(device().createNew({ source: { kind: "git", url: "owner/repo\"; touch /tmp/x; \"" } })).rejects.toThrow(/адрес репозитория/)
    await expect(device().createNew({ source: { kind: "git", url: "file:///etc" } })).rejects.toThrow()
    expect(current.sqlite.prepare("SELECT count(*) AS n FROM projects").get()).toEqual({ n: 0 })
  })

  it("upload: unpacks a project-import archive into a new folder and drops the staged archive", async () => {
    const src = join(tmp, "mac-folder")
    mkdirSync(join(src, "src"), { recursive: true })
    writeFileSync(join(src, "src", "main.py"), "print('hi')\n")
    const archive = join(tmp, "upload.tar.gz")
    await writeTarGz([{ path: "src", kind: "dir" }, { path: "src/main.py", kind: "file", abs: join(src, "src", "main.py"), size: 12 }], archive)
    const store = getAssetStore()
    const asset = await store.createFromFile({ kind: PROJECT_IMPORT_KIND, ownerType: PROJECT_IMPORT_OWNER, ownerId: "import-1", sourcePath: archive })
    const status = await device().createNew({ name: "Перенос с Mac", source: { kind: "upload", uploadId: asset.id } })
    expect(status.status).toBe("done")
    if (status.status !== "done") return
    expect(readFileSync(join(status.path, "src", "main.py"), "utf8")).toBe("print('hi')\n")
    expect(store.resolveFile(asset.id)).toBeNull()
    await expect(device().createNew({ name: "Ещё раз", source: { kind: "upload", uploadId: asset.id } })).rejects.toThrow(/Архив папки не найден/)
  })

  it("an early refusal (folder taken) still drops the uploaded archive", async () => {
    mkdirSync(join(workspaces, "uzhe-est"))
    const archive = join(tmp, "refused.tar.gz")
    writeFileSync(join(tmp, "refused-src.txt"), "a")
    await writeTarGz([{ path: "a.txt", kind: "file", abs: join(tmp, "refused-src.txt"), size: 1 }], archive)
    const store = getAssetStore()
    const asset = await store.createFromFile({ kind: PROJECT_IMPORT_KIND, ownerType: PROJECT_IMPORT_OWNER, ownerId: "import-3", sourcePath: archive })
    await expect(device().createNew({ name: "Уже есть", source: { kind: "upload", uploadId: asset.id } })).rejects.toThrow(/уже есть/)
    expect(store.resolveFile(asset.id)).toBeNull()
    const another = await store.createFromFile({ kind: PROJECT_IMPORT_KIND, ownerType: PROJECT_IMPORT_OWNER, ownerId: "import-4", sourcePath: archive })
    await expect(device().createNew({ name: "🚀", source: { kind: "upload", uploadId: another.id } })).rejects.toThrow(/буквы или цифры/)
    expect(store.resolveFile(another.id)).toBeNull()
  })

  it("works in a hidden partial folder: the name stays free until the work is done, leftovers of a restart are swept", async () => {
    // A clone cut short by a server restart left this behind.
    const stale = join(workspaces, ".dolgiy-klon.gora-partial-22222222-2222-4222-8222-222222222222")
    mkdirSync(join(stale, ".git"), { recursive: true })
    writeFileSync(join(stale, "half.txt"), "half")

    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const seen: string[] = []
    const deps = {
      ...defaultProjectCreationDeps(),
      root: () => workspaces,
      register: async (path: string, name: string) => ({ id: "p-1", name, path }) as any,
      clone: async (_address: unknown, dest: string) => {
        seen.push(dest)
        writeFileSync(join(dest, "file.txt"), "cloned")
        await gate
      },
    }
    const { opId, path } = await startProjectCreation({ name: "Долгий клон", source: { kind: "git", url: "https://example.com/a/b.git" } }, deps)
    expect(existsSync(stale)).toBe(false)
    expect(path).toBe(join(workspaces, "dolgiy-klon"))
    expect(existsSync(path)).toBe(false) // not claimed on disk while cloning
    expect(seen[0]).toMatch(/\/\.dolgiy-klon\.gora-partial-[0-9a-f-]{36}$/)
    await expect(startProjectCreation({ name: "Долгий клон", source: { kind: "empty" } }, deps)).rejects.toThrow(/уже есть/)
    release()
    expect(await waitForProjectCreation(opId, 5_000)).toMatchObject({ status: "done", path })
    expect(readFileSync(join(path, "file.txt"), "utf8")).toBe("cloned")
    expect(readdirSync(workspaces).some((entry) => entry.includes(".gora-partial-"))).toBe(false)
  })

  it("a failing upload (unsafe archive) leaves no folder and no project", async () => {
    const archive = join(tmp, "evil.tar.gz")
    const { gzipSync } = await import("node:zlib")
    const block = Buffer.alloc(512, 0)
    block.write("../escape.txt", 0)
    block.write("0000644\0", 100); block.write("0000000\0", 108); block.write("0000000\0", 116)
    block.write("00000000002\0", 124); block.write("00000000000\0", 136); block.write("        ", 148); block.write("0", 156); block.write("ustar\0", 257); block.write("00", 263)
    let sum = 0
    for (const byte of block) sum += byte
    block.write(sum.toString(8).padStart(6, "0") + "\0 ", 148)
    writeFileSync(archive, gzipSync(Buffer.concat([block, Buffer.from("hi"), Buffer.alloc(510 + 1024)])))
    const asset = await getAssetStore().createFromFile({ kind: PROJECT_IMPORT_KIND, ownerType: PROJECT_IMPORT_OWNER, ownerId: "import-2", sourcePath: archive })
    await expect(device().createNew({ name: "Злой архив", source: { kind: "upload", uploadId: asset.id } })).rejects.toThrow(/за пределами папки/)
    expect(existsSync(join(workspaces, "zloy-arhiv"))).toBe(false)
    expect(existsSync(join(tmp, "files", "escape.txt"))).toBe(false)
    expect(current.sqlite.prepare("SELECT count(*) AS n FROM projects").get()).toEqual({ n: 0 })
  })

  it("newProjectTarget previews the folder; cloneFromGitHub refuses injection before running git", async () => {
    expect(await device().newProjectTarget({ name: "Мой проект" })).toMatchObject({ folderName: "moy-proekt", rootLabel: "Проекты", exists: false, error: null })
    mkdirSync(join(workspaces, "moy-proekt-2"))
    expect(await device().newProjectTarget({ name: "Мой проект 2" })).toMatchObject({ exists: true })
    await expect(device().cloneFromGitHub({ repoUrl: "a/b\"; touch /tmp/gora-pwned; \"" })).rejects.toThrow(/адрес репозитория/)
    await expect(device().cloneFromGitHub({ repoUrl: "$(id)/repo" })).rejects.toThrow()
    await expect(agent().cloneFromGitHub({ repoUrl: "o/r" })).rejects.toMatchObject({ code: "FORBIDDEN" })
    expect(existsSync("/tmp/gora-pwned")).toBe(false)
  })
})

describe("server folders", () => {
  it("lists «Проекты» and «Home ассистента» with labels, refuses registering a root, offers «Новая папка» in workspaces", async () => {
    const top = await device().listServerDirectories()
    expect(top.items[0]).toMatchObject({ name: "Проекты", path: workspaces })
    expect(top.items.map((item) => item.name)).toEqual(expect.arrayContaining(["Проекты", "Home ассистента", "Файлы сервера"]))
    const projects = await device().listServerDirectories({ path: workspaces })
    expect(projects).toMatchObject({ currentLabel: "Проекты", canSelect: false, fileManagerPath: "workspaces" })
    mkdirSync(join(workspaces, "app", "web"), { recursive: true })
    expect(await device().listServerDirectories({ path: join(workspaces, "app") })).toMatchObject({ canSelect: true, fileManagerPath: "workspaces/app" })
    await expect(device().create({ path: join(tmp, "files") })).rejects.toThrow(/нельзя добавить целиком/)
    await expect(device().create({ path: workspaces })).rejects.toThrow(/нельзя добавить целиком/)
    await expect(device().create({ path: "/etc" })).rejects.toThrow(/вне разрешённых/)
    expect(await device().create({ path: join(workspaces, "app") })).toMatchObject({ name: "app" })
  })

  it("missingPaths names projects whose folder is gone", async () => {
    current.database.insert(schema.projects).values([
      { id: "gone", name: "Old Mac", path: "/Users/someone/old" },
      { id: "here", name: "Here", path: workspaces },
    ]).run()
    expect((await device().missingPaths()).ids).toEqual(["gone"])
  })
})
