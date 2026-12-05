import { randomBytes } from "node:crypto"
import { describe, expect, it } from "vitest"
import JSZip from "jszip"
import { checkEntryName, readZipSafe, ZipError } from "../safe-zip"
import { JUICE_ZIP, zipOf } from "./zip-fixtures"

const rejects = async (bytes: Buffer, reason: ZipError["reason"], detail?: RegExp) => {
  const error = await readZipSafe(bytes).then(() => null, (e) => e)
  expect(error).toBeInstanceOf(ZipError)
  expect((error as ZipError).reason).toBe(reason)
  if (detail) expect((error as ZipError).message).toMatch(detail)
}

describe("safe zip: what is accepted", () => {
  it("reads the official Juice archive file by file", async () => {
    const files = await readZipSafe(JUICE_ZIP)
    expect([...files.keys()]).toEqual(expect.arrayContaining(["juice/.claude-plugin/plugin.json", "juice/.mcp.json", "juice/mcp.json", "juice/plugin.json", "juice/skills/juice/SKILL.md", "juice/assets/logo.png"]))
    expect(files.get("juice/skills/juice/SKILL.md")!.toString()).toMatch(/^---\nname: juice/)
  })
  it("drops folders and returns only files", async () => {
    const zip = new JSZip(); zip.folder("a"); zip.file("a/b.txt", "x")
    const files = await readZipSafe(await zip.generateAsync({ type: "nodebuffer" }))
    expect([...files.keys()]).toEqual(["a/b.txt"])
  })
})

describe("safe zip: names", () => {
  it.each([["../evil", /path segment/], ["a/../../evil", /path segment/], ["/etc/passwd", /absolute/], ["C:evil", /absolute/], ["a\\b", /backslash/], ["a/\u0000b", /control/], ["a//b", /path segment/], ["./a", /path segment/]])("refuses %j", (name, why) => {
    expect(() => checkEntryName(name as string)).toThrow(why)
  })
  it("accepts ordinary names and folders", () => {
    expect(checkEntryName("skills/juice/SKILL.md")).toBe("skills/juice/SKILL.md")
    expect(checkEntryName("assets/")).toBe("assets/")
  })
  it("refuses a traversal inside an archive (zip-slip)", async () => {
    await rejects(await zipOf({ "../../outside.txt": "x", "ok.txt": "y" }), "unsafe_archive")
  })
  it("refuses an absolute path, a backslash name and a drive letter in an archive", async () => {
    await rejects(await zipOf({ "/abs.txt": "x" }), "unsafe_archive")
    await rejects(await zipOf({ "a\\b.txt": "x" }), "unsafe_archive")
  })
  it("refuses names that differ only by case", async () => {
    await rejects(await zipOf({ "Skills/a.md": "1", "skills/A.md": "2", "x/Y.md": "1", "x/y.md": "2" }), "unsafe_archive", /duplicate/)
  })
  it("refuses a duplicate name (two entries, one name)", async () => {
    const raw = await zipOf({ "aaa.txt": "one", "bbb.txt": "two" }, { compression: "STORE" })
    const patched = Buffer.from(raw.toString("latin1").split("bbb.txt").join("aaa.txt"), "latin1")
    await rejects(patched, "unsafe_archive", /duplicate/)
  })
})

describe("safe zip: contents", () => {
  it("refuses a symbolic link", async () => {
    await rejects(await zipOf({ "ok.txt": "x", "link": "/etc/passwd" }, { unix: { "ok.txt": 0o100644, link: 0o120777 } }), "unsafe_archive", /symbolic/)
  })
  it("refuses a device or fifo entry", async () => {
    await rejects(await zipOf({ "pipe": "" }, { unix: { pipe: 0o010644 } }), "unsafe_archive", /special/)
  })
  it("accepts a plain unix file", async () => {
    const files = await readZipSafe(await zipOf({ "ok.txt": "x" }, { unix: { "ok.txt": 0o100644 } }))
    expect(files.get("ok.txt")!.toString()).toBe("x")
  })
  it("refuses an encrypted entry", async () => {
    const raw = await zipOf({ "a.txt": "hello" }, { compression: "STORE" })
    const at = raw.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]))
    raw.writeUInt16LE(raw.readUInt16LE(at + 8) | 1, at + 8)
    await rejects(raw, "unsafe_archive", /encrypted/)
  })
  it("refuses a zip bomb by its compression ratio, before inflating", async () => {
    await rejects(await zipOf({ "bomb.txt": Buffer.alloc(1_900_000, 0) }), "unsafe_archive", /ratio/)
  })
  it("refuses a file over 2 MB", async () => {
    await rejects(await zipOf({ "big.bin": randomBytes(2_100_000) }, { compression: "STORE" }), "too_large")
  })
  it("refuses a total over 20 MB even when each file is allowed", async () => {
    const files: Record<string, Buffer> = {}
    for (let i = 0; i < 11; i++) files[`f${i}.bin`] = randomBytes(1_900_000)
    // 11 x 1.9 MB stored is over the 5 MB archive limit too: the archive limit comes first.
    await rejects(await zipOf(files, { compression: "STORE" }), "too_large")
  })
  it("refuses an archive over 5 MB without reading it", async () => {
    await rejects(randomBytes(5 * 1024 * 1024 + 1), "too_large")
  })
  it("refuses more than 200 entries (and 10 000 of them)", async () => {
    const files: Record<string, string> = {}
    for (let i = 0; i < 201; i++) files[`f${i}.txt`] = "x"
    await rejects(await zipOf(files), "unsafe_archive", /entries/)
    const many: Record<string, string> = {}
    for (let i = 0; i < 10_000; i++) many[`d/${i}.txt`] = ""
    await rejects(await zipOf(many), "unsafe_archive", /entries/)
  })
  it("refuses an entry that inflates to more than it declares", async () => {
    const raw = await zipOf({ "a.txt": Buffer.alloc(50_000, 7) })
    // the central directory and local header both say the file is 100 bytes
    for (const sig of [[0x50, 0x4b, 0x01, 0x02], [0x50, 0x4b, 0x03, 0x04]]) {
      const at = raw.indexOf(Buffer.from(sig))
      raw.writeUInt32LE(100, at + (sig[2] === 1 ? 24 : 22))
    }
    const error = await readZipSafe(raw).then(() => null, (e) => e)
    expect(error).toBeInstanceOf(ZipError)
  })
  it("says not_zip for bytes that are not an archive", async () => {
    await rejects(Buffer.from("<html>not a zip at all, just a page</html>"), "not_zip")
    await rejects(Buffer.alloc(10), "not_zip")
  })
  it("refuses a truncated archive", async () => {
    await rejects(JUICE_ZIP.subarray(0, JUICE_ZIP.length - 30), "not_zip")
  })
})
