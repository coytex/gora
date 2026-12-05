import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { inboxPath, inboxStamp, writeInboxChunk } from "../design-import-inbox"

const dirs: string[] = []
const project = () => { const d = mkdtempSync(join(tmpdir(), "inbox-")); dirs.push(d); return d }
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })
const b64 = (s: string) => Buffer.from(s).toString("base64")

describe("design import inbox", () => {
  it("writes chunks in order into .gora/design/import/<stamp>/", async () => {
    const dir = project()
    const stamp = "20261204-101500"
    expect(await writeInboxChunk(dir, { stamp, path: "export.json", offset: 0, base64: b64("hello ") })).toEqual({ size: 6 })
    expect(await writeInboxChunk(dir, { stamp, path: "export.json", offset: 6, base64: b64("world") })).toEqual({ size: 11 })
    expect(readFileSync(join(dir, ".gora/design/import", stamp, "export.json"), "utf8")).toBe("hello world")
    await writeInboxChunk(dir, { stamp, path: "media/abc.png", offset: 0, base64: b64("png") })
    expect(existsSync(join(dir, ".gora/design/import", stamp, "media/abc.png"))).toBe(true)
  })
  it("refuses an out-of-order chunk and a restart overwrites", async () => {
    const dir = project()
    const base = { stamp: "20261204-101500", path: "export.json" }
    await writeInboxChunk(dir, { ...base, offset: 0, base64: b64("abc") })
    await expect(writeInboxChunk(dir, { ...base, offset: 10, base64: b64("x") })).rejects.toThrow(/out of order/)
    await writeInboxChunk(dir, { ...base, offset: 0, base64: b64("z") })
    expect(readFileSync(join(dir, ".gora/design/import", base.stamp, "export.json"), "utf8")).toBe("z")
  })
  it("names are a fixed shape: nothing climbs out of the folder", () => {
    for (const bad of ["../x.json", "media/../../x.png", "/etc/passwd", "media/a b.png", "media/x.exe", "export.json/../a", "media/.png"]) expect(inboxPath.safeParse(bad).success, bad).toBe(false)
    for (const ok of ["export.json", "media/AbC_-1.png", "renders/1-2.png"]) expect(inboxPath.safeParse(ok).success, ok).toBe(true)
    expect(inboxStamp.safeParse("../../x").success).toBe(false)
    expect(inboxStamp.safeParse("20261204-101500").success).toBe(true)
  })
})
