/**
 * The project archive format: what the Mac writes is what the server reads
 * back, and the server reader refuses or neutralises every escape (absolute
 * and `..` paths, symlinks out of the folder — also through a chain of
 * links —, hard links, bombs). GNU tar (when present) cross-checks the format.
 */
import { execFileSync } from "node:child_process"
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { gzipSync } from "node:zlib"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { extractTarGz, safeEntryPath, writeTarGz, type TarSourceEntry } from "../tar"

let tmp: string
beforeEach(() => { tmp = mkdtempSync(join(tmpdir(), "gora-tar-")) })
afterEach(() => { rmSync(tmp, { recursive: true, force: true }) })

function hasGnuTar(): boolean {
  try { return execFileSync("tar", ["--version"], { encoding: "utf8" }).includes("GNU tar") } catch { return false }
}

/** A raw ustar header for hostile archives the writer would never produce. */
function header(name: string, type: string, size = 0, linkname = ""): Buffer {
  const block = Buffer.alloc(512, 0)
  block.write(name.slice(0, 100), 0, "utf8")
  block.write("0000644\0", 100)
  block.write("0000000\0", 108)
  block.write("0000000\0", 116)
  block.write(size.toString(8).padStart(11, "0") + "\0", 124)
  block.write("00000000000\0", 136)
  block.write("        ", 148)
  block.write(type, 156)
  block.write(linkname, 157)
  block.write("ustar\0", 257)
  block.write("00", 263)
  let sum = 0
  for (const byte of block) sum += byte
  block.write(sum.toString(8).padStart(6, "0") + "\0 ", 148)
  return block
}
function body(text: string): Buffer {
  const data = Buffer.from(text)
  return Buffer.concat([data, Buffer.alloc((512 - (data.length % 512)) % 512)])
}
function archive(...parts: Buffer[]): string {
  const path = join(tmp, `hostile-${Math.random().toString(36).slice(2)}.tar.gz`)
  writeFileSync(path, gzipSync(Buffer.concat([...parts, Buffer.alloc(1024)])))
  return path
}
function freshDest(name = "dest"): string {
  const dest = join(tmp, name)
  mkdirSync(dest)
  return dest
}

describe("writeTarGz → extractTarGz", () => {
  it("round-trips files, empty dirs, long and non-ASCII names, the exec bit and inside symlinks", async () => {
    const src = join(tmp, "src")
    mkdirSync(join(src, "bin"), { recursive: true })
    writeFileSync(join(src, "README.md"), "# Привет\n")
    writeFileSync(join(src, "bin", "run.sh"), "#!/bin/sh\necho ok\n", { mode: 0o755 })
    const longName = `${"очень-длинная-папка/".repeat(8)}файл.txt`
    const big = Buffer.alloc(3 * 1024 * 1024 + 17, 7)
    const entries: TarSourceEntry[] = [
      { path: "README.md", kind: "file", abs: join(src, "README.md"), size: statSync(join(src, "README.md")).size },
      { path: "bin", kind: "dir" },
      { path: "bin/run.sh", kind: "file", abs: join(src, "bin", "run.sh"), size: statSync(join(src, "bin", "run.sh")).size, mode: 0o755 },
      { path: "empty", kind: "dir" },
      { path: "link-to-readme", kind: "symlink", target: "README.md" },
    ]
    writeFileSync(join(src, "big.bin"), big)
    entries.push({ path: "big.bin", kind: "file", abs: join(src, "big.bin"), size: big.length })
    mkdirSync(join(src, "deep"), { recursive: true })
    writeFileSync(join(src, "deep", "x"), "long")
    entries.push({ path: longName, kind: "file", abs: join(src, "deep", "x"), size: 4 })
    const out = join(tmp, "a.tar.gz")
    const written = await writeTarGz(entries, out)
    expect(written.entries).toBe(entries.length)

    const dest = freshDest()
    const result = await extractTarGz(out, dest)
    expect(result).toMatchObject({ files: 4, dirs: 2, symlinks: 1, skipped: 0 })
    expect(readFileSync(join(dest, "README.md"), "utf8")).toBe("# Привет\n")
    expect(statSync(join(dest, "bin", "run.sh")).mode & 0o111).not.toBe(0)
    expect(statSync(join(dest, "README.md")).mode & 0o111).toBe(0)
    expect(statSync(join(dest, "empty")).isDirectory()).toBe(true)
    expect(readlinkSync(join(dest, "link-to-readme"))).toBe("README.md")
    expect(readFileSync(join(dest, "big.bin")).equals(big)).toBe(true)
    expect(readFileSync(join(dest, ...longName.split("/")), "utf8")).toBe("long")
  })

  it.runIf(hasGnuTar())("writes archives GNU tar reads, and reads archives GNU tar writes", async () => {
    const src = join(tmp, "gnu-src")
    mkdirSync(join(src, "nested", "deeper"), { recursive: true })
    writeFileSync(join(src, "nested", "deeper", `${"длинное-имя-".repeat(6)}.md`), "content")
    writeFileSync(join(src, "top.txt"), "top")
    const gnuArchive = join(tmp, "gnu.tar.gz")
    execFileSync("tar", ["-czf", gnuArchive, "-C", src, "."])
    const dest = freshDest("from-gnu")
    const result = await extractTarGz(gnuArchive, dest)
    expect(result.files).toBe(2)
    expect(readFileSync(join(dest, "top.txt"), "utf8")).toBe("top")

    const ours = join(tmp, "ours.tar.gz")
    await writeTarGz([
      { path: "top.txt", kind: "file", abs: join(src, "top.txt"), size: 3 },
      { path: `${"п".repeat(150)}.txt`, kind: "file", abs: join(src, "top.txt"), size: 3 },
    ], ours)
    const listing = execFileSync("tar", ["--quoting-style=literal", "-tzf", ours], { encoding: "utf8" }).trim().split("\n")
    expect(listing).toEqual(["top.txt", `${"п".repeat(150)}.txt`])
  })
})

describe("extractTarGz refuses escapes", () => {
  it("refuses absolute and .. paths as a whole", async () => {
    for (const name of ["/etc/cron.d/x", "../outside.txt", "a/../../outside.txt", "./../x"]) {
      const dest = freshDest(`d-${Math.random().toString(36).slice(2)}`)
      await expect(extractTarGz(archive(header(name, "0", 2), body("hi")), dest), name).rejects.toThrow(/за пределами папки/)
      expect(existsSync(join(tmp, "outside.txt"))).toBe(false)
    }
    expect(() => safeEntryPath("a\0b")).toThrow()
    expect(safeEntryPath("./a/./b/")).toBe("a/b")
  })

  it("drops symlinks that point outside, absolute ones, and chains that resolve outside", async () => {
    const dest = freshDest()
    writeFileSync(join(tmp, "secret"), "secret")
    const result = await extractTarGz(archive(
      header("abs", "2", 0, "/etc/passwd"),
      header("up", "2", 0, "../secret"),
      header("self", "2", 0, "."),
      header("via-self", "2", 0, "self/.."), // lexically "dest", physically the parent of dest
      header("ok", "2", 0, "file.txt"),
      header("file.txt", "0", 2), body("ok"),
    ), dest)
    expect(existsSync(join(dest, "abs"))).toBe(false)
    expect(existsSync(join(dest, "up"))).toBe(false)
    expect(() => lstatSync(join(dest, "via-self"))).toThrow()
    expect(readlinkSync(join(dest, "ok"))).toBe("file.txt")
    expect(result.symlinks).toBeGreaterThanOrEqual(1)
    expect(result.skipped).toBeGreaterThanOrEqual(3)
  })

  it("never writes a file through a symlink from the archive", async () => {
    const dest = freshDest()
    const outside = join(tmp, "outside-dir")
    mkdirSync(outside)
    // The link is listed first, then a file "through" it: files are written before links exist.
    await extractTarGz(archive(header("evil", "2", 0, "../outside-dir"), header("evil/planted.txt", "0", 4), body("evil")), dest)
    expect(existsSync(join(outside, "planted.txt"))).toBe(false)
    expect(readFileSync(join(dest, "evil", "planted.txt"), "utf8")).toBe("evil")
    expect(lstatSync(join(dest, "evil")).isDirectory()).toBe(true)
  })

  it("skips hard links and devices, enforces entry and size limits, rejects corrupt data", async () => {
    const dest = freshDest()
    const skipped = await extractTarGz(archive(header("hard", "1", 0, "/etc/shadow"), header("dev", "3"), header("a.txt", "0", 1), body("a")), dest)
    expect(skipped).toMatchObject({ files: 1, skipped: 2 })
    expect(existsSync(join(dest, "hard"))).toBe(false)

    await expect(extractTarGz(archive(header("x", "0", 1), body("x"), header("y", "0", 1), body("y")), freshDest("limit"), { limits: { maxEntries: 1 } })).rejects.toThrow(/слишком много/)
    await expect(extractTarGz(archive(header("big", "0", 2048), body("z".repeat(2048))), freshDest("bytes"), { limits: { maxBytes: 1024 } })).rejects.toThrow(/слишком большой/)

    const garbage = join(tmp, "garbage.tar.gz")
    writeFileSync(garbage, Buffer.from("not a gzip at all"))
    await expect(extractTarGz(garbage, freshDest("garbage"))).rejects.toThrow(/повреждён/)
    const badSum = header("a", "0", 1)
    badSum[0] = "b".charCodeAt(0)
    await expect(extractTarGz(archive(badSum, body("a")), freshDest("sum"))).rejects.toThrow(/повреждён/)
  })
})
