import { mkdtemp, mkdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createFileManager, numberedName, validateName, type FileManager } from "../core"
import { tm, withLocale } from "../../../main/lib/i18n"

let base: string
let files: string
let fm: FileManager
let onMutation: ReturnType<typeof vi.fn<() => void>>

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), "gora-fm-"))
  files = join(base, "files")
  await mkdir(join(files, "library"), { recursive: true })
  await mkdir(join(files, "workspaces"), { recursive: true })
  onMutation = vi.fn<() => void>()
  fm = createFileManager({
    filesRoot: files,
    roots: [{ id: "library", label: "Библиотека" }, { id: "workspaces", label: "Проекты" }],
    onMutation,
  })
})
afterEach(async () => { await rm(base, { recursive: true, force: true }) })

describe("names", () => {
  it("accepts unicode names and refuses separators, dot names and reserved names", () => {
    expect(validateName("  Фото отпуска.jpg ")).toBe("Фото отпуска.jpg")
    for (const bad of ["", ".", "..", "a/b", "a\\b", "a\0b", "vault", "secrets", "db.sqlite", ".gora-write-x", "x".repeat(300)])
      expect(() => validateName(bad), bad).toThrow()
    expect(numberedName("photo.jpg", 2)).toBe("photo (2).jpg")
    expect(numberedName("README", 3)).toBe("README (3)")
  })
})

describe("confinement", () => {
  it("refuses paths that leave the drive", async () => {
    await writeFile(join(base, "outside.txt"), "secret")
    await symlink(join(base, "outside.txt"), join(files, "library", "link.txt"))
    await symlink(base, join(files, "library", "up"))
    await expect(fm.list({ path: "library/.." })).rejects.toMatchObject({ code: "OUTSIDE_ROOT" })
    await expect(fm.list({ path: "../files/library" })).rejects.toMatchObject({ code: "OUTSIDE_ROOT" })
    await expect(fm.list({ path: "vault" })).rejects.toMatchObject({ code: "OUTSIDE_ROOT" })
    await expect(fm.readText({ path: "library/link.txt" })).rejects.toMatchObject({ code: "OUTSIDE_ROOT" })
    await expect(fm.list({ path: "library/up" })).rejects.toMatchObject({ code: "OUTSIDE_ROOT" })
    await expect(fm.openForRead("library/up/outside.txt")).rejects.toMatchObject({ code: "OUTSIDE_ROOT" })
    await expect(fm.mkdir({ parent: "library", name: "../evil" })).rejects.toMatchObject({ code: "INVALID_NAME" })
    await expect(fm.rename({ path: "library", name: "x" })).rejects.toMatchObject({ code: "OUTSIDE_ROOT" })
    // Symlinks are never listed.
    expect((await fm.list({ path: "library" })).entries).toEqual([])
  })
})

describe("lifecycle", () => {
  it("upload → list → rename → move → trash → restore", async () => {
    const source = join(base, "upload.bin")
    await writeFile(source, "hello", { mode: 0o600 })
    const first = await fm.importFile({ sourcePath: source, dir: "library", name: "заметка.txt" })
    const second = await fm.importFile({ sourcePath: source, dir: "library", name: "заметка.txt" })
    expect([first.path, second.path]).toEqual(["library/заметка.txt", "library/заметка (2).txt"])
    expect(first).toMatchObject({ kind: "file", size: 5, mime: "text/plain" })
    // Uploads are staged 0600 in the asset store; published files are 0644 like notes.
    expect((await stat(join(files, "library", "заметка.txt"))).mode & 0o777).toBe(0o644)

    await fm.mkdir({ parent: "library", name: "Папка" })
    const listed = await fm.list({ path: "library" })
    expect(listed.entries.map((e) => e.name)).toEqual(["Папка", "заметка (2).txt", "заметка.txt"])
    expect(listed.entries.some((e) => e.name.startsWith(".gora-write-"))).toBe(false)

    const renamed = await fm.rename({ path: "library/заметка (2).txt", name: "итог.md" })
    expect(renamed.path).toBe("library/итог.md")
    await expect(fm.rename({ path: "library/итог.md", name: "заметка.txt" })).rejects.toMatchObject({ code: "EXISTS" })

    const [moved] = await fm.move({ paths: ["library/итог.md"], to: "library/Папка" })
    expect(moved!.path).toBe("library/Папка/итог.md")
    await expect(fm.move({ paths: ["library/Папка"], to: "library/Папка" })).rejects.toMatchObject({ code: "INTO_ITSELF" })

    const [copied] = await fm.copy({ paths: ["library/заметка.txt"], to: "library" })
    expect(copied!.path).toBe("library/заметка (2).txt")

    const trashed = await fm.trash({ paths: ["library/Папка"] })
    expect(trashed[0]).toMatchObject({ name: "Папка", originalPath: "library/Папка", kind: "dir", size: 5 })
    expect((await fm.list({ path: "library" })).entries.map((e) => e.name)).not.toContain("Папка")
    expect((await fm.trashList()).map((t) => t.id)).toEqual([trashed[0]!.id])

    const [restored] = await fm.restore({ ids: [trashed[0]!.id] })
    expect(restored!.path).toBe("library/Папка")
    expect(await readFile(join(files, "library", "Папка", "итог.md"), "utf8")).toBe("hello")
    expect(await fm.trashList()).toEqual([])

    // Restoring into a recreated parent and onto a taken name.
    const [t2] = await fm.trash({ paths: ["library/Папка/итог.md"] })
    await fm.trash({ paths: ["library/Папка"] })
    const [back] = await fm.restore({ ids: [t2!.id] })
    expect(back!.path).toBe("library/Папка/итог.md")
    expect((await fm.purge({})).purged).toBe(1)

    expect((await fm.search({ query: "ЗАМЕТ" })).map((e) => e.path).sort()).toEqual(["library/заметка (2).txt", "library/заметка.txt"])
    expect(onMutation).toHaveBeenCalled()
  })

  it("previews text and flags binary content", async () => {
    await writeFile(join(files, "library", "a.md"), "# Заголовок")
    await writeFile(join(files, "library", "b.bin"), Buffer.from([1, 0, 2]))
    expect(await fm.readText({ path: "library/a.md" })).toMatchObject({ text: "# Заголовок", binary: false, truncated: false })
    expect(await fm.readText({ path: "library/b.bin" })).toMatchObject({ binary: true })
  })
})

describe("root labels", () => {
  it("resolves a label getter on every call, so the names follow a language change after startup", async () => {
    const labelled = createFileManager({
      filesRoot: files,
      roots: [{ id: "library", label: () => tm("srvConnection.roots.library") }, { id: "workspaces", label: () => tm("srvConnection.roots.projects") }],
    })
    expect(labelled.roots()).toEqual([{ id: "library", label: "Библиотека" }, { id: "workspaces", label: "Проекты" }])
    expect(withLocale("en", () => labelled.roots())).toEqual([{ id: "library", label: "Library" }, { id: "workspaces", label: "Projects" }])
    expect((await withLocale("en", () => labelled.rootPaths())).map((root) => root.label)).toEqual(["Library", "Projects"])
    // A plain string still works (tests, a root without a translation).
    expect(fm.roots()[0]).toEqual({ id: "library", label: "Библиотека" })
  })
})
