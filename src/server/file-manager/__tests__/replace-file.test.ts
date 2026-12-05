/**
 * `replaceFile` (a file opened on the Mac and saved there): base-version
 * guard, idempotent retries, versions for text and throttled trash copies for
 * other files, the shared-file index commit path, and a file swapped under
 * the save. `node:fs/promises` is wrapped only to run a hook at one moment.
 */
import { link, lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, stat, utimes, writeFile, chmod } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createSharedFileIndex } from "../../finder/shared-files"
import { createFileManager, fileVersion, type FileManager } from "../core"
import { createIndexNoteCommit } from "../index-commit"

const hooks = vi.hoisted(() => ({
  onSourceStat: null as null | (() => Promise<void>),
  copyError: null as null | Error,
  freeBytes: null as null | number,
}))
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>()
  return {
    ...actual,
    stat: async (...args: Parameters<typeof actual.stat>) => {
      const hook = hooks.onSourceStat
      if (hook && String(args[0]).endsWith("upload.bin")) { hooks.onSourceStat = null; await hook() }
      return actual.stat(...args)
    },
    copyFile: async (...args: Parameters<typeof actual.copyFile>) => {
      if (hooks.copyError && String(args[1]).includes(".gora-trash")) throw hooks.copyError
      return actual.copyFile(...args)
    },
    statfs: async (...args: Parameters<typeof actual.statfs>) => {
      const info = await actual.statfs(...args)
      return hooks.freeBytes === null ? info : { ...info, bavail: hooks.freeBytes, bsize: 1 }
    },
  }
})

let base: string
let files: string
let fm: FileManager
let relocations: Array<[string, string | null]>
const lib = (...parts: string[]) => join(files, "library", ...parts)
const make = (extra: Partial<Parameters<typeof createFileManager>[0]> = {}) => createFileManager({
  filesRoot: files, roots: [{ id: "library", label: "Библиотека" }], onRelocate: (from, to) => relocations.push([from, to]), ...extra,
})
const versionOf = async (path: string) => { const info = await fm.stat(path); return fileVersion(info.size, info.mtimeMs) }
async function upload(text: string) { const source = join(base, "upload.bin"); await rm(source, { force: true }); await writeFile(source, text); return source }

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), "gora-fm-replace-"))
  files = join(base, "files")
  await mkdir(join(files, "library"), { recursive: true })
  relocations = []
  fm = make()
})
afterEach(async () => { Object.assign(hooks, { onSourceStat: null, copyError: null, freeBytes: null }); await rm(base, { recursive: true, force: true }) })

/** posix-commit.py: hard-link the old inode as `Gora-conflict-<id>--<first 120 UTF-8 bytes of the name>`, then replace. */
function posixCommit(replaced: string[]) {
  return async ({ root, relativePath, stageName }: { root: string; relativePath: string; stageName: string }) => {
    const target = join(root, relativePath), parent = join(target, "..")
    const suffix = new TextDecoder("utf-8", { fatal: false }).decode(Buffer.from(relativePath.split("/").pop()!, "utf8").subarray(0, 120)).replace(/\uFFFD+$/, "")
    const retainedName = `Gora-conflict-${Math.random().toString(16).slice(2)}--${suffix}`
    await link(target, join(parent, retainedName))
    await rename(join(parent, stageName), target)
    replaced.push(relativePath)
    return { retainedName }
  }
}
async function indexed() {
  const replaced: string[] = []
  const index = createSharedFileIndex({ roots: [{ id: "library", path: join(files, "library"), writable: true }], commitReplacement: posixCommit(replaced) })
  await index.reconcile()
  const commit = createIndexNoteCommit({ index, rootPath: () => join(files, "library"), graceMs: 30 })
  fm = make({ commitExisting: commit.commitExisting, commitExistingFile: commit.commitExistingFile, hiddenPaths: commit.hiddenPaths })
  return replaced
}
const leftovers = async () => (await readdir(lib())).filter((name) => name.startsWith("Gora-conflict-") || name.startsWith(".gora-"))

describe("replaceFile", () => {
  it("runs overlapping saves of one file one after another: a retry of the same bytes is done, one trash copy", async () => {
    await writeFile(lib("отчёт.docx"), "word-v1")
    const seen = await versionOf("library/отчёт.docx")
    const a = join(base, "a.bin"), b = join(base, "b.bin")
    await writeFile(a, "word-v2"); await writeFile(b, "word-v2")
    const [first, second] = await Promise.all([
      fm.replaceFile({ sourcePath: a, path: "library/отчёт.docx", base: seen }),
      fm.replaceFile({ sourcePath: b, path: "library/отчёт.docx", base: seen }),
    ])
    expect(fileVersion(second.size, second.mtimeMs)).toBe(fileVersion(first.size, first.mtimeMs))
    expect(await fm.trashList()).toHaveLength(1)
  })

  it("answers done when the file swapped under the save already holds the same bytes", async () => {
    await writeFile(lib("видео.mov"), "old")
    const seen = await versionOf("library/видео.mov")
    hooks.onSourceStat = async () => { await writeFile(lib(".x"), "mine"); await rename(lib(".x"), lib("видео.mov")) }
    const entry = await fm.replaceFile({ sourcePath: await upload("mine"), path: "library/видео.mov", base: seen })
    expect(entry.size).toBe(4)
    expect(await fm.trashList()).toEqual([])
  })

  it("saves without the trash copy when the disk is full or has no room for it", async () => {
    await writeFile(lib("a.mov"), "old-a")
    hooks.copyError = Object.assign(new Error("no space"), { code: "ENOSPC" })
    await fm.replaceFile({ sourcePath: await upload("new-a"), path: "library/a.mov", base: await versionOf("library/a.mov") })
    expect(await readFile(lib("a.mov"), "utf8")).toBe("new-a")
    hooks.copyError = null
    hooks.freeBytes = 5
    await writeFile(lib("b.mov"), "old-b")
    await fm.replaceFile({ sourcePath: await upload("new-b"), path: "library/b.mov", base: await versionOf("library/b.mov") })
    expect(await readFile(lib("b.mov"), "utf8")).toBe("new-b")
    expect(await fm.trashList()).toEqual([])
  })

  it("replaces text from the version the writer saw, keeps the mode and a version, and answers a retried save as done", async () => {
    await writeFile(lib("план.md"), "v1")
    await chmod(lib("план.md"), 0o640)
    await utimes(lib("план.md"), new Date(Date.now() - 60_000), new Date(Date.now() - 60_000))
    const seen = await versionOf("library/план.md")
    const saved = await fm.replaceFile({ sourcePath: await upload("v2 longer"), path: "library/план.md", base: seen, consume: true })
    expect(saved).toMatchObject({ path: "library/план.md", size: 9 })
    expect(fileVersion(saved.size, saved.mtimeMs)).not.toBe(seen)
    expect(await readFile(lib("план.md"), "utf8")).toBe("v2 longer")
    expect((await stat(lib("план.md"))).mode & 0o777).toBe(0o640)
    const versions = await fm.versions("library/план.md")
    expect(versions).toHaveLength(1)
    expect((await fm.readVersion({ path: "library/план.md", id: versions[0]!.id })).text).toBe("v1")
    // The answer was lost and the Mac sends the same bytes with the old base: done, not a conflict.
    const again = await fm.replaceFile({ sourcePath: await upload("v2 longer"), path: "library/план.md", base: seen })
    expect(fileVersion(again.size, again.mtimeMs)).toBe(fileVersion(saved.size, saved.mtimeMs))
    // Other bytes on the old base: CONFLICT, nothing changes.
    await expect(fm.replaceFile({ sourcePath: await upload("stale"), path: "library/план.md", base: seen })).rejects.toMatchObject({ code: "CONFLICT" })
    expect(await readFile(lib("план.md"), "utf8")).toBe("v2 longer")
    expect((await readdir(lib())).filter((name) => name.startsWith(".gora-"))).toEqual([])
    await mkdir(lib("Папка"))
    await expect(fm.replaceFile({ sourcePath: await upload("x"), path: "library/Папка", base: "0-0" })).rejects.toMatchObject({ code: "NOT_A_FILE" })
  })

  it("keeps a binary file's old bytes in the trash at most every 30 minutes, not as versions, with its marks", async () => {
    await writeFile(lib("отчёт.docx"), "word-v1")
    const first = await fm.replaceFile({ sourcePath: await upload("word-v2"), path: "library/отчёт.docx", base: await versionOf("library/отчёт.docx") })
    await fm.replaceFile({ sourcePath: await upload("word-v3"), path: "library/отчёт.docx", base: fileVersion(first.size, first.mtimeMs) })
    expect(await readFile(lib("отчёт.docx"), "utf8")).toBe("word-v3")
    const trash = await fm.trashList()
    expect(trash.map((item) => [item.originalPath, item.size])).toEqual([["library/отчёт.docx", 7]])
    expect(await fm.versions("library/отчёт.docx")).toEqual([])
    expect(relocations).toEqual([])
    // The kept copy is a copy: the file stays unlinked (the index commits only those).
    expect((await lstat(lib("отчёт.docx"))).nlink).toBe(1)
  })

  it("refuses to keep or replace a file swapped under the save", async () => {
    await writeFile(lib("видео.mov"), "old")
    const seen = await versionOf("library/видео.mov")
    // Another writer renames a new file over it right after the base check.
    hooks.onSourceStat = async () => { await writeFile(lib(".x"), "theirs"); await rename(lib(".x"), lib("видео.mov")) }
    await expect(fm.replaceFile({ sourcePath: await upload("mine"), path: "library/видео.mov", base: seen })).rejects.toMatchObject({ code: "CONFLICT" })
    expect(await readFile(lib("видео.mov"), "utf8")).toBe("theirs")
    expect(await fm.trashList()).toEqual([])
  })

  it("commits indexed files through the shared-file index, also a file the index has not seen yet", async () => {
    await writeFile(lib("таблица.xlsx"), "xl-v1")
    const replaced = await indexed()
    // A write the index has not seen yet, and a file it has no record of: the commit refreshes first.
    await writeFile(lib("таблица.xlsx"), "xl-v1b")
    await writeFile(lib("новый.xlsx"), "new-v1")
    const saved = await fm.replaceFile({ sourcePath: await upload("xl-v2"), path: "library/таблица.xlsx", base: await versionOf("library/таблица.xlsx"), consume: true })
    await fm.replaceFile({ sourcePath: await upload("new-v2"), path: "library/новый.xlsx", base: await versionOf("library/новый.xlsx") })
    expect(replaced).toEqual(["таблица.xlsx", "новый.xlsx"])
    expect(saved.size).toBe(5)
    expect(await readFile(lib("таблица.xlsx"), "utf8")).toBe("xl-v2")
    await new Promise((done) => setTimeout(done, 80))
    expect(await leftovers()).toEqual([])
    await expect(fm.replaceFile({ sourcePath: await upload("other"), path: "library/таблица.xlsx", base: "5-1" })).rejects.toMatchObject({ code: "CONFLICT" })
  })

  it("drops the retained copy of a long Cyrillic name (posix-commit keeps 120 bytes of it)", async () => {
    const long = `${"Ж".repeat(115)}.xlsx`, note = `${"Я".repeat(110)}.md`
    await writeFile(lib(long), "v1")
    await writeFile(lib(note), "текст")
    await indexed()
    await fm.replaceFile({ sourcePath: await upload("v2"), path: `library/${long}`, base: await versionOf(`library/${long}`) })
    const opened = await fm.readText({ path: `library/${note}` })
    await fm.writeText({ path: `library/${note}`, text: "новый текст", baseRevision: opened.revision! })
    expect((await readdir(lib())).filter((name) => name.startsWith("Gora-conflict-"))).toHaveLength(2)
    expect((await fm.list({ path: "library" })).entries.map((e) => e.name).sort()).toEqual([long, note].sort())
    await new Promise((done) => setTimeout(done, 80))
    expect(await leftovers()).toEqual([])
  })
})
