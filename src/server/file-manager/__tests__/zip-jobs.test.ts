import { createWriteStream } from "node:fs"
import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Readable } from "node:stream"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createFileManager, type FileManager } from "../core"
import { createFileJobs, type FileJob } from "../jobs"
import { crc32, createZipWriter, openZipEntry, readZipDirectory, safeEntryPath } from "../zip"

let base: string
let files: string
let fm: FileManager
const lib = (...parts: string[]) => join(files, "library", ...parts)

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), "gora-fm-zip-"))
  files = join(base, "files")
  await mkdir(join(files, "library"), { recursive: true })
  fm = createFileManager({ filesRoot: files, roots: [{ id: "library", label: "Библиотека" }] })
})
afterEach(async () => { await rm(base, { recursive: true, force: true }) })

/** Build a zip with the writer; `entries` are written in order (names unchecked: hostile archives). */
async function makeZip(path: string, entries: Array<{ name: string; data?: Buffer | string; dir?: boolean; store?: boolean }>) {
  const out = createWriteStream(path)
  const zip = createZipWriter(out)
  for (const entry of entries) {
    if (entry.dir) { await zip.addDirectory(entry.name); continue }
    const data = Buffer.from(entry.data ?? "")
    await zip.addFile(entry.name, Readable.from([data]), { size: data.length, store: entry.store })
  }
  await zip.finish()
}

/** Patch one central-directory record (found by its name) of a zip on disk. */
async function patchCentral(path: string, name: string, patch: (record: Buffer, at: number) => void) {
  const bytes = await readFile(path)
  const nameBytes = Buffer.from(name)
  for (let i = 0; i < bytes.length - 46; i++) {
    if (bytes.readUInt32LE(i) === 0x02014b50 && bytes.subarray(i + 46, i + 46 + nameBytes.length).equals(nameBytes)) { patch(bytes, i); break }
  }
  await writeFile(path, bytes)
}

const finished = (jobs: ReturnType<typeof createFileJobs>, job: FileJob) =>
  vi.waitFor(() => { const current = jobs.get(job.id)!; if (current.state === "running") throw new Error("running"); return current }, { timeout: 10_000 })

const readAll = async (stream: Readable) => { const chunks: Buffer[] = []; for await (const chunk of stream) chunks.push(chunk as Buffer); return Buffer.concat(chunks) }

describe("zip format", () => {
  it("round-trips deflated, stored, empty and unicode entries with CRC checks", async () => {
    expect(crc32(Buffer.from("123456789"))).toBe(0xcbf43926)
    const path = join(base, "t.zip")
    const big = Buffer.alloc(300_000, "абв")
    await makeZip(path, [
      { name: "Папка", dir: true }, { name: "Папка/текст.txt", data: big }, { name: "фото.jpg", data: "jpeg", store: true }, { name: "пусто.txt" },
    ])
    const entries = await readZipDirectory(path)
    expect(entries.map((e) => [e.name, e.directory, e.method, e.size])).toEqual([
      ["Папка/", true, 0, 0], ["Папка/текст.txt", false, 8, big.length], ["фото.jpg", false, 0, 4], ["пусто.txt", false, 8, 0],
    ])
    expect(entries[1]!.compressedSize).toBeLessThan(big.length / 10)
    expect((await readAll(await openZipEntry(path, entries[1]!))).equals(big)).toBe(true)
    expect((await readAll(await openZipEntry(path, entries[2]!))).toString()).toBe("jpeg")
    expect((await readAll(await openZipEntry(path, entries[3]!))).length).toBe(0)
  })

  it("refuses unsafe entry names", () => {
    expect(safeEntryPath("a/./b//c.txt")).toEqual(["a", "b", "c.txt"])
    expect(safeEntryPath("dir\\file.txt")).toEqual(["dir", "file.txt"])
    for (const bad of ["../evil", "a/../../evil", "/etc/passwd", "C:\\windows", "a\u0000b", "", "./"]) expect(safeEntryPath(bad), bad).toBeNull()
  })

  it("stops an entry that inflates past its declared size", async () => {
    const path = join(base, "lie.zip")
    await makeZip(path, [{ name: "zeros.bin", data: Buffer.alloc(100_000) }])
    await patchCentral(path, "zeros.bin", (bytes, at) => bytes.writeUInt32LE(1000, at + 24))
    const [entry] = await readZipDirectory(path)
    await expect(readAll(await openZipEntry(path, entry!))).rejects.toThrow(/повреждён|сжат/)
  })
})

describe("archive jobs", () => {
  it("compresses a folder and a file, then extracts it back next to the archive", async () => {
    await mkdir(lib("Проект", "src"), { recursive: true })
    await writeFile(lib("Проект", "src", "main.ts"), "console.log(1)\n".repeat(1000))
    await writeFile(lib("Проект", "README.md"), "# Привет")
    await writeFile(lib("Проект", "secrets.key"), "never")
    await symlink(join(base), lib("Проект", "наружу"))
    await writeFile(lib("отдельно.txt"), "один")
    const jobs = createFileJobs(fm)
    const job = await jobs.compress({ paths: ["library/Проект", "library/отдельно.txt"] })
    expect(job).toMatchObject({ kind: "compress", state: "running", title: "Архив.zip" })
    const done = await finished(jobs, job)
    expect(done).toMatchObject({ state: "done", files: 3, result: { path: "library/Архив.zip" } })
    expect(done.done).toBe(done.total)
    const names = (await readZipDirectory(lib("Архив.zip"))).map((e) => e.name).sort()
    expect(names).toEqual(["Проект/", "Проект/README.md", "Проект/src/", "Проект/src/main.ts", "отдельно.txt"])
    expect((await fm.list({ path: "library", showHidden: true })).entries.some((e) => e.name.startsWith(".gora-"))).toBe(false)

    const unpack = await finished(jobs, await jobs.extract({ path: "library/Архив.zip" }))
    expect(unpack).toMatchObject({ state: "done", files: 3, skipped: 0, result: { path: "library/Архив", kind: "dir" } })
    expect(await readFile(lib("Архив", "Проект", "src", "main.ts"), "utf8")).toBe("console.log(1)\n".repeat(1000))
    expect(await readdir(lib())).not.toContain(expect.stringMatching(/^\.gora-/))

    // One top folder becomes that folder (numbered, since «Проект» exists).
    const single = await finished(jobs, await jobs.compress({ paths: ["library/Проект"], name: "проект" }))
    expect(single.result!.path).toBe("library/проект.zip")
    const unpacked = await finished(jobs, await jobs.extract({ path: "library/проект.zip" }))
    expect(unpacked.result!.path).toBe("library/Проект (2)")
    expect(await readFile(lib("Проект (2)", "README.md"), "utf8")).toBe("# Привет")
  })

  it("skips zip-slip names, links and duplicates; nothing lands outside the new folder", async () => {
    const path = lib("evil.zip")
    await makeZip(path, [
      { name: "../outside.txt", data: "x" }, { name: "/abs.txt", data: "x" }, { name: "a/../../up.txt", data: "x" },
      { name: "ok/fine.txt", data: "fine" }, { name: "ok/fine.txt", data: "second" }, { name: "vault/key.txt", data: "x" },
      { name: "link", data: "/etc/passwd" }, { name: ".gora-write-x", data: "x" },
    ])
    await patchCentral(path, "link", (bytes, at) => bytes.writeUInt32LE((0o120777 << 16) >>> 0, at + 38))
    const jobs = createFileJobs(fm)
    const done = await finished(jobs, await jobs.extract({ path: "library/evil.zip" }))
    expect(done).toMatchObject({ state: "done", files: 1, skipped: 7 })
    expect(await readdir(base)).toEqual(["files"])
    expect(await readdir(lib())).toEqual(["evil.zip", "ok"])
    expect(await readFile(lib("ok", "fine.txt"), "utf8")).toBe("fine")
  })

  it("refuses zip bombs and archives that would not fit", async () => {
    const path = lib("bomb.zip")
    await makeZip(path, [{ name: "zeros.bin", data: Buffer.alloc(4 * 1024 * 1024) }])
    const strict = createFileJobs(fm, { maxRatio: 50, bombMinBytes: 1024 * 1024 })
    const bomb = await finished(strict, await strict.extract({ path: "library/bomb.zip" }))
    expect(bomb).toMatchObject({ state: "failed", error: "Архив подозрительно сильно сжат, распаковка отменена" })
    const tiny = createFileJobs(fm, { freeBytes: async () => 1024 ** 3 + 1000 })
    expect(await finished(tiny, await tiny.extract({ path: "library/bomb.zip" }))).toMatchObject({ state: "failed", error: "Распакованный архив не поместится на диск" })
    expect((await readdir(lib())).filter((name) => name !== "bomb.zip")).toEqual([])
    await writeFile(lib("not.zip"), "plain text")
    const broken = await finished(strict, await strict.extract({ path: "library/not.zip" }))
    expect(broken).toMatchObject({ state: "failed", error: "Это не zip-архив" })
    await expect(strict.extract({ path: "library/../x.zip" })).rejects.toMatchObject({ code: "OUTSIDE_ROOT" })
  })

  it("cancels a running job and leaves no staging files", async () => {
    await writeFile(lib("big.bin"), Buffer.alloc(30 * 1024 * 1024, 7))
    const jobs = createFileJobs(fm)
    const job = await jobs.compress({ paths: ["library/big.bin"] })
    expect(jobs.cancel(job.id)).toBe(true)
    expect((await finished(jobs, job)).state).toBe("cancelled")
    expect((await readdir(lib())).sort()).toEqual(["big.bin"])
  })
})

describe("folder sizes", () => {
  it("counts in the background and caches the result", async () => {
    await mkdir(lib("Папка", "в"), { recursive: true })
    await writeFile(lib("Папка", "a"), "12345")
    await writeFile(lib("Папка", "в", "b"), "123")
    await symlink(join(base), lib("Папка", "наружу"))
    const jobs = createFileJobs(fm)
    const first = await jobs.du({ path: "library/Папка" })
    expect(["running", "done"]).toContain(first.state)
    const done = await vi.waitFor(async () => { const r = await jobs.du({ path: "library/Папка" }); if (r.state !== "done") throw new Error("running"); return r })
    expect(done).toMatchObject({ size: 8, files: 2, dirs: 1 })
    expect(await jobs.du({ path: "library/Папка/a" })).toMatchObject({ state: "done", size: 5, files: 1 })
    expect((await stat(lib("Папка"))).isDirectory()).toBe(true)
  })
})
