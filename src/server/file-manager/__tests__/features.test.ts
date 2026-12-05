import { chmod, link, lstat, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, utimes, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createFileManager, fileCategory, mapPool, permissionString, validateRelativeDir, type FileManager, type NameCatalog } from "../core"

let base: string
let files: string
let fm: FileManager
let changed: string[][]
let relocations: Array<[string, string | null]>

const make = (extra: Partial<Parameters<typeof createFileManager>[0]> = {}) => createFileManager({
  filesRoot: files,
  roots: [{ id: "library", label: "Библиотека" }, { id: "workspaces", label: "Проекты" }],
  onMutation: (paths) => changed.push(paths),
  onRelocate: (from, to) => relocations.push([from, to]),
  ...extra,
})

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), "gora-fm-features-"))
  files = join(base, "files")
  await mkdir(join(files, "library"), { recursive: true })
  await mkdir(join(files, "workspaces"), { recursive: true })
  changed = []
  relocations = []
  fm = make()
})
afterEach(async () => { await rm(base, { recursive: true, force: true }) })

const lib = (...parts: string[]) => join(files, "library", ...parts)

describe("helpers", () => {
  it("formats permissions, categories, pools and relative folders", async () => {
    expect(permissionString(0o755)).toBe("rwxr-xr-x")
    expect(permissionString(0o640)).toBe("rw-r-----")
    expect(permissionString(0o4755)).toBe("rwsr-xr-x")
    expect(fileCategory({ name: "a.JPG", kind: "file" })).toBe("image")
    expect(fileCategory({ name: "отчёт.xlsx", kind: "file" })).toBe("spreadsheet")
    expect(fileCategory({ name: "x", kind: "dir" })).toBe("folder")
    expect(fileCategory({ name: "x.unknown", kind: "file" })).toBe("other")
    let inFlight = 0, peak = 0
    const out = await mapPool([1, 2, 3, 4, 5, 6], 2, async (n) => { inFlight++; peak = Math.max(peak, inFlight); await new Promise((r) => setTimeout(r, 5)); inFlight--; return n * 2 })
    expect(out).toEqual([2, 4, 6, 8, 10, 12])
    expect(peak).toBe(2)
    expect(validateRelativeDir("Фото/2024//./лето/")).toEqual(["Фото", "2024", "лето"])
    expect(() => validateRelativeDir("a/../b")).toThrow()
    expect(() => validateRelativeDir("a/.gora-x")).toThrow()
  })
})

describe("list", () => {
  it("pages a sorted folder and reports the total", async () => {
    for (let i = 0; i < 25; i++) await writeFile(lib(`f${String(i).padStart(2, "0")}.txt`), "x".repeat(i))
    await mkdir(lib("Папка"))
    const first = await fm.list({ path: "library", limit: 10 })
    expect(first).toMatchObject({ total: 26, offset: 0, hasMore: true })
    expect(first.entries.map((e) => e.name).slice(0, 2)).toEqual(["Папка", "f00.txt"])
    const last = await fm.list({ path: "library", offset: 20, limit: 10 })
    expect(last.entries).toHaveLength(6)
    expect(last.hasMore).toBe(false)
    expect((await fm.list({ path: "library" })).entries).toHaveLength(26)
    expect(first.entries[1]!.mode).toBe((await stat(lib("f00.txt"))).mode & 0o7777)
  })

  it("shows symbolic links only on request, as read-only entries that are never walked through", async () => {
    await mkdir(lib("Цель"))
    await writeFile(lib("Цель", "a.txt"), "hello")
    await writeFile(join(base, "outside.txt"), "secret")
    await symlink(lib("Цель"), lib("ярлык"))
    await symlink(join(base, "outside.txt"), lib("наружу"))
    await symlink(lib("нет-такого"), lib("битая"))
    expect((await fm.list({ path: "library" })).entries.map((e) => e.name)).toEqual(["Цель"])
    const entries = (await fm.list({ path: "library", links: true })).entries
    const byName = Object.fromEntries(entries.map((e) => [e.name, e]))
    expect(byName["ярлык"]).toMatchObject({ kind: "dir", readOnly: true, link: { path: "library/Цель", broken: false } })
    expect(byName["наружу"]).toMatchObject({ kind: "file", size: 0, readOnly: true, link: { path: null, broken: false } })
    expect(byName["битая"]).toMatchObject({ link: { path: null, broken: true } })
    // The link's own path is refused; its target path works.
    await expect(fm.list({ path: "library/ярлык" })).rejects.toMatchObject({ code: "OUTSIDE_ROOT" })
    await expect(fm.openForRead("library/наружу")).rejects.toMatchObject({ code: "OUTSIDE_ROOT" })
    await expect(fm.trash({ paths: ["library/ярлык"] })).rejects.toMatchObject({ code: "OUTSIDE_ROOT" })
    expect((await fm.list({ path: "library/Цель" })).entries.map((e) => e.name)).toEqual(["a.txt"])
  })

  it("hides dotfiles unless asked", async () => {
    await writeFile(lib(".hidden"), "x")
    await writeFile(lib("shown"), "x")
    expect((await fm.list({ path: "library" })).entries.map((e) => e.name)).toEqual(["shown"])
    expect((await fm.list({ path: "library", showHidden: true })).entries.map((e) => e.name)).toEqual([".hidden", "shown"])
  })
})

describe("stat, mkdirp, chmod", () => {
  it("reports permissions, owner ids, dates and item counts", async () => {
    await mkdir(lib("Папка"))
    await writeFile(lib("Папка", "a.txt"), "a")
    await writeFile(lib("Папка", ".b"), "b")
    const details = await fm.stat("library/Папка")
    expect(details).toMatchObject({ kind: "dir", itemCount: 1, category: "folder", uid: process.getuid!(), gid: process.getgid!() })
    expect(details.permissions).toMatch(/^[r-][w-][xsS-]/)
    expect(details.changedMs).toBeGreaterThan(0)
    expect((await fm.stat("library/Папка/a.txt")).itemCount).toBeNull()
  })

  it("creates nested folders, reusing existing ones, and refuses files and links on the way", async () => {
    await mkdir(lib("Фото"))
    const made = await fm.mkdirp({ parent: "library", path: "Фото/2024/лето" })
    expect(made).toMatchObject({ path: "library/Фото/2024/лето", kind: "dir" })
    expect((await stat(lib("Фото", "2024", "лето"))).isDirectory()).toBe(true)
    expect(changed.at(-1)).toEqual(["library/Фото/2024/лето"])
    await expect(fm.mkdirp({ parent: "library", path: "Фото/2024/лето" })).resolves.toMatchObject({ path: "library/Фото/2024/лето" })
    await writeFile(lib("файл"), "x")
    await expect(fm.mkdirp({ parent: "library", path: "файл/x" })).rejects.toMatchObject({ code: "NOT_A_DIRECTORY" })
    await symlink(base, lib("наружу"))
    await expect(fm.mkdirp({ parent: "library", path: "наружу/x" })).rejects.toMatchObject({ code: "OUTSIDE_ROOT" })
    await expect(fm.mkdirp({ parent: "library", path: "../x" })).rejects.toMatchObject({ code: "INVALID_NAME" })
  })

  it("changes permission bits, recursively, without following links", async () => {
    await mkdir(lib("Папка", "вложенная"), { recursive: true })
    await writeFile(lib("Папка", "вложенная", "a.sh"), "#!/bin/sh")
    await writeFile(join(base, "outside.txt"), "secret")
    await chmod(join(base, "outside.txt"), 0o600)
    await symlink(join(base, "outside.txt"), lib("Папка", "ссылка"))
    const result = await fm.chmod({ paths: ["library/Папка"], mode: 0o750, recursive: true, filesMode: 0o640 })
    expect(result.failed).toBe(0)
    expect((await stat(lib("Папка"))).mode & 0o777).toBe(0o750)
    expect((await stat(lib("Папка", "вложенная"))).mode & 0o777).toBe(0o750)
    expect((await stat(lib("Папка", "вложенная", "a.sh"))).mode & 0o777).toBe(0o640)
    expect((await stat(join(base, "outside.txt"))).mode & 0o777).toBe(0o600)
    await fm.chmod({ paths: ["library/Папка/вложенная/a.sh"], mode: 0o755 })
    expect((await stat(lib("Папка", "вложенная", "a.sh"))).mode & 0o777).toBe(0o755)
    await expect(fm.chmod({ paths: ["library/Папка"], mode: 0o4755 })).rejects.toMatchObject({ code: "INVALID_NAME" })
    await expect(fm.chmod({ paths: ["library"], mode: 0o755 })).rejects.toMatchObject({ code: "OUTSIDE_ROOT" })
    await expect(fm.chmod({ paths: ["library/Папка/ссылка"], mode: 0o777 })).rejects.toMatchObject({ code: "OUTSIDE_ROOT" })
  })
})

describe("move and copy conflicts", () => {
  beforeEach(async () => {
    await mkdir(lib("A")); await mkdir(lib("B"))
    await writeFile(lib("A", "x.txt"), "new"); await writeFile(lib("B", "x.txt"), "old")
  })

  it("errors by default, keeps both, skips, or replaces with the old item in the trash", async () => {
    await expect(fm.copy({ paths: ["library/A/x.txt"], to: "library/B" })).rejects.toMatchObject({ code: "EXISTS" })
    const [both] = await fm.copy({ paths: ["library/A/x.txt"], to: "library/B", onConflict: "keepBoth" })
    expect(both!.path).toBe("library/B/x (2).txt")
    expect(await fm.copy({ paths: ["library/A/x.txt"], to: "library/B", onConflict: "skip" })).toEqual([])
    expect(await readFile(lib("B", "x.txt"), "utf8")).toBe("old")
    const [replaced] = await fm.move({ paths: ["library/A/x.txt"], to: "library/B", onConflict: "replace" })
    expect(replaced!.path).toBe("library/B/x.txt")
    expect(await readFile(lib("B", "x.txt"), "utf8")).toBe("new")
    const trash = await fm.trashList()
    expect(trash.map((t) => t.originalPath)).toEqual(["library/B/x.txt"])
    expect(relocations).toContainEqual(["library/A/x.txt", "library/B/x.txt"])
    expect(relocations).toContainEqual(["library/B/x.txt", null])
    expect(changed.flat()).toEqual(expect.arrayContaining(["library/A/x.txt", "library/B/x.txt"]))
  })

  it("checks every destination before moving anything, so a clash leaves the whole selection in place", async () => {
    await writeFile(lib("A", "a.txt"), "a"); await writeFile(lib("A", "z.txt"), "z"); await writeFile(lib("B", "z.txt"), "old z")
    await expect(fm.move({ paths: ["library/A/a.txt", "library/A/x.txt", "library/A/z.txt"], to: "library/B" }))
      .rejects.toMatchObject({ code: "EXISTS", message: expect.stringContaining("«x.txt», «z.txt»") })
    // Nothing moved: «a.txt» did not clash but stays where it was, so a retry per choice finds it.
    expect(await readdir(lib("A"))).toEqual(expect.arrayContaining(["a.txt", "x.txt", "z.txt"]))
    expect(await readdir(lib("B"))).toEqual(expect.arrayContaining(["x.txt", "z.txt"]))
    expect((await readdir(lib("B"))).includes("a.txt")).toBe(false)
    expect(changed).toEqual([])
    await expect(fm.copy({ paths: ["library/A/a.txt", "library/A/x.txt"], to: "library/B" })).rejects.toMatchObject({ code: "EXISTS" })
    expect((await readdir(lib("B"))).includes("a.txt")).toBe(false)
    // The retry the UI sends: non-clashing items with "error", the clashes with the owner's choice.
    await fm.move({ paths: ["library/A/a.txt"], to: "library/B" })
    await fm.move({ paths: ["library/A/x.txt", "library/A/z.txt"], to: "library/B", onConflict: "keepBoth" })
    expect((await readdir(lib("B"))).sort()).toEqual(["a.txt", "x (2).txt", "x.txt", "z (2).txt", "z.txt"])
    expect(await readdir(lib("A"))).toEqual([])
  })

  it("never replaces the folder that holds what is being moved", async () => {
    await mkdir(lib("A", "A"))
    await expect(fm.move({ paths: ["library/A/A"], to: "library", onConflict: "replace" })).rejects.toMatchObject({ code: "INTO_ITSELF" })
    expect((await stat(lib("A", "A"))).isDirectory()).toBe(true)
  })
})

describe("trash", () => {
  it("moves at once, sums big folders in the background, caches the list and empties itself after 30 days", async () => {
    await mkdir(lib("Папка"))
    await writeFile(lib("Папка", "a.bin"), "12345")
    await writeFile(lib("one.txt"), "abc")
    const [folder] = await fm.trash({ paths: ["library/Папка"] })
    const [file] = await fm.trash({ paths: ["library/one.txt"] })
    expect(file).toMatchObject({ kind: "file", size: 3 })
    expect(file!.expiresAt - file!.deletedAt).toBe(30 * 24 * 3600_000)
    await vi.waitFor(async () => expect((await fm.trashList()).find((t) => t.id === folder!.id)).toMatchObject({ size: 5 }))
    expect((await fm.trashList()).find((t) => t.id === folder!.id)?.sizePending).toBeUndefined()
    // A fresh manager reads the meta files once.
    const fresh = make()
    expect((await fresh.trashList()).map((t) => t.id).sort()).toEqual([folder!.id, file!.id].sort())
    expect(await fresh.purgeExpired(Date.now())).toEqual({ purged: 0 })
    expect(await fresh.purgeExpired(file!.deletedAt + 31 * 24 * 3600_000)).toEqual({ purged: 2 })
    expect(await fresh.trashList()).toEqual([])
    expect(await readdir(join(files, ".gora-trash"))).toEqual([])
  })
})

describe("search", () => {
  beforeEach(async () => {
    await mkdir(lib("Отчёты", "2024"), { recursive: true })
    await writeFile(lib("Отчёты", "2024", "Годовой отчёт.pdf"), "x".repeat(2000))
    await writeFile(lib("Отчёты", "заметка.md"), "x")
    await writeFile(lib("фото-отчёт.jpg"), "x".repeat(10))
    await writeFile(lib(".скрытый отчёт.txt"), "x")
    await utimes(lib("Отчёты", "заметка.md"), new Date(2020, 0, 1), new Date(2020, 0, 1))
  })

  it("walks with kind, category, size and date filters", async () => {
    const names = async (input: Parameters<FileManager["search"]>[0]) => (await fm.search(input)).map((e) => e.name).sort()
    expect(await names({ query: "ОТЧЁТ" })).toEqual(["Годовой отчёт.pdf", "Отчёты", "фото-отчёт.jpg"])
    expect(await names({ query: "отчёт", showHidden: true })).toContain(".скрытый отчёт.txt")
    expect(await names({ query: "отчёт", kind: "dir" })).toEqual(["Отчёты"])
    expect(await names({ query: "отчёт", categories: ["pdf"] })).toEqual(["Годовой отчёт.pdf"])
    expect(await names({ query: "отчёт", minSize: 100 })).toEqual(["Годовой отчёт.pdf"])
    expect(await names({ query: "", categories: ["text"], modifiedBefore: new Date(2021, 0, 1).getTime() })).toEqual(["заметка.md"])
    expect(await names({ query: "отчёт", path: "library/Отчёты" })).toEqual(["Годовой отчёт.pdf"])
    expect(await names({ query: "" })).toEqual([])
  })

  it("uses the name index when it is ready, dropping stale and hidden hits", async () => {
    const forgotten: string[] = []
    const catalog: NameCatalog = {
      ready: () => true,
      searchNames: vi.fn(() => [
        { rootId: "library", relativePath: "Отчёты", kind: "dir" as const },
        { rootId: "library", relativePath: "Отчёты/2024/Годовой отчёт.pdf", kind: "file" as const },
        { rootId: "library", relativePath: "Удалённые отчёты", kind: "dir" as const },
        { rootId: "library", relativePath: ".скрытый отчёт.txt", kind: "file" as const },
        { rootId: "library", relativePath: "Отчёты/2024", kind: "dir" as const },
      ]),
      forgetDirectory: (_root, rel) => { forgotten.push(rel) },
    }
    const indexed = make({ catalog })
    const found = await indexed.search({ query: "отчёт" })
    expect(found.map((e) => e.path)).toEqual(["library/Отчёты", "library/Отчёты/2024/Годовой отчёт.pdf"])
    expect(forgotten).toEqual(["Удалённые отчёты"])
    expect(catalog.searchNames).toHaveBeenCalledWith(expect.objectContaining({ needle: "отчёт" }))
    // Short queries and a catalog that is not ready walk instead.
    await indexed.search({ query: "фо" })
    expect(catalog.searchNames).toHaveBeenCalledTimes(1)
  })
})

describe("text files and versions", () => {
  it("creates any file, edits with a base revision and keeps the replaced bytes as versions", async () => {
    const empty = await fm.createFile({ dir: "library", name: "пусто.txt" })
    expect(empty).toMatchObject({ size: 0, name: "пусто.txt" })
    const again = await fm.createFile({ dir: "library", name: "пусто.txt", text: "x" })
    expect(again.name).toBe("пусто (2).txt")
    await writeFile(lib("код.ts"), "const a = 1\n")
    const opened = await fm.readText({ path: "library/код.ts" })
    expect(opened).toMatchObject({ text: "const a = 1\n", truncated: false, binary: false, name: "код.ts" })
    expect(opened.revision).toMatch(/^[0-9a-f]{64}$/)
    const saved = await fm.writeText({ path: "library/код.ts", text: "const a = 2\n", baseRevision: opened.revision! })
    await expect(fm.writeText({ path: "library/код.ts", text: "stale", baseRevision: opened.revision! })).rejects.toMatchObject({ code: "CONFLICT" })
    // Autosave within 10 minutes does not pile up versions.
    await fm.writeText({ path: "library/код.ts", text: "const a = 3\n", baseRevision: saved.revision })
    const versions = await fm.versions("library/код.ts")
    expect(versions).toHaveLength(1)
    expect((await fm.readVersion({ path: "library/код.ts", id: versions[0]!.id })).text).toBe("const a = 1\n")
    await fm.restoreVersion({ path: "library/код.ts", id: versions[0]!.id })
    expect(await readFile(lib("код.ts"), "utf8")).toBe("const a = 1\n")
    // The restore kept what it replaced.
    const after = await fm.versions("library/код.ts")
    expect(after).toHaveLength(2)
    expect((await fm.readVersion({ path: "library/код.ts", id: after[0]!.id })).text).toBe("const a = 3\n")
    // Versions live outside the roots and follow a rename.
    expect((await fm.list({ path: "library", showHidden: true })).entries.some((e) => e.name.includes("version"))).toBe(false)
    await fm.rename({ path: "library/код.ts", name: "main.ts" })
    await vi.waitFor(async () => expect(await fm.versions("library/main.ts")).toHaveLength(2))
    await expect(fm.readVersion({ path: "library/main.ts", id: "../../etc/passwd" })).rejects.toMatchObject({ code: "NOT_FOUND" })
    const preview = await fm.readText({ path: "library/main.ts", maxBytes: 3 })
    expect(preview).toMatchObject({ truncated: true, revision: null })
  })
})

describe("importFile", () => {
  it("creates the folders of a folder upload, links consumed sources and resolves conflicts", async () => {
    const source = join(base, "upload.bin")
    await writeFile(source, "data", { mode: 0o600 })
    const placed = await fm.importFile({ sourcePath: source, dir: "library", name: "a.txt", relativeDir: "Папка/вложенная", consume: true })
    expect(placed.path).toBe("library/Папка/вложенная/a.txt")
    // Same filesystem in the test: one inode until the caller drops the source.
    expect((await lstat(lib("Папка", "вложенная", "a.txt"))).ino).toBe((await lstat(source)).ino)
    await rm(source)
    await writeFile(source, "next")
    const skipped = await fm.importFile({ sourcePath: source, dir: "library/Папка/вложенная", name: "a.txt", onConflict: "skip" })
    expect(skipped).toMatchObject({ skipped: true, path: "library/Папка/вложенная/a.txt" })
    const replaced = await fm.importFile({ sourcePath: source, dir: "library/Папка/вложенная", name: "a.txt", onConflict: "replace" })
    expect(replaced.path).toBe("library/Папка/вложенная/a.txt")
    expect(await readFile(lib("Папка", "вложенная", "a.txt"), "utf8")).toBe("next")
    // Not consumed: a copy, never a shared inode.
    expect((await lstat(lib("Папка", "вложенная", "a.txt"))).ino).not.toBe((await lstat(source)).ino)
    expect((await fm.trashList()).map((t) => t.originalPath)).toEqual(["library/Папка/вложенная/a.txt"])
    const kept = await fm.importFile({ sourcePath: source, dir: "library/Папка/вложенная", name: "a.txt" })
    expect(kept.name).toBe("a (2).txt")
    await expect(fm.importFile({ sourcePath: source, dir: "library", name: "x", relativeDir: "../evil" })).rejects.toMatchObject({ code: "INVALID_NAME" })
    void link
  })
})
