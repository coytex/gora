import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const readdirCalls: string[] = []
vi.mock("node:fs/promises", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:fs/promises")>()
  return { ...original, readdir: vi.fn((path: any, options: any) => { readdirCalls.push(String(path)); return (original.readdir as any)(path, options) }) }
})

import { filesRouter, filterEntries, getEntryList, invalidateFileList, scanDirectory } from "../files"

let root: string
beforeEach(async () => {
  readdirCalls.length = 0
  invalidateFileList()
  root = await mkdtemp(join(tmpdir(), "gora-files-scan-"))
})
afterEach(async () => {
  vi.useRealTimers()
  await rm(root, { recursive: true, force: true })
})

const touch = async (rel: string) => {
  await mkdir(join(root, rel, ".."), { recursive: true })
  await writeFile(join(root, rel), "x")
}

describe("scanDirectory", () => {
  it("lists shallow entries first, skips ignored, hidden and generated folders", async () => {
    await touch("src/deep/a.ts")
    await touch("b.ts")
    await touch("node_modules/x/y.js")
    await touch(".secret/z.txt")
    await touch("audits/run1/r.json")
    await touch("outputs/o.txt")
    await touch("tmp/t.txt")
    const { entries, truncated } = await scanDirectory(root)
    expect(truncated).toBe(false)
    expect(entries.map((e) => e.path)).toEqual(["src", "b.ts", "src/deep", "src/deep/a.ts"])
  })

  it("stops at the entry cap and says so", async () => {
    for (let i = 0; i < 30; i++) await touch(`f${String(i).padStart(2, "0")}.txt`)
    const { entries, truncated } = await scanDirectory(root, { maxEntries: 10 })
    expect(entries).toHaveLength(10)
    expect(truncated).toBe(true)
  })

  it("ignores an unreadable folder without logging a stack", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const { entries } = await scanDirectory(join(root, "missing"))
    expect(entries).toEqual([])
    expect(warn).not.toHaveBeenCalled()
    warn.mockRestore()
  })
})

describe("getEntryList", () => {
  it("shares one scan between concurrent callers and reuses it for the TTL", async () => {
    await touch("a.txt")
    const [one, two, three] = await Promise.all([getEntryList(root), getEntryList(root), getEntryList(root)])
    expect(two).toBe(one)
    expect(three).toBe(one)
    expect(readdirCalls.filter((p) => p === root)).toHaveLength(1)
    expect(await getEntryList(root)).toBe(one)
    expect(readdirCalls.filter((p) => p === root)).toHaveLength(1)
  })

  it("rescans after an invalidation for a file inside the project, not for another project", async () => {
    await touch("a.txt")
    const first = await getEntryList(root)
    invalidateFileList("/somewhere/else/file.txt")
    expect(await getEntryList(root)).toBe(first)
    invalidateFileList(join(root, "a.txt"))
    const second = await getEntryList(root)
    expect(second).not.toBe(first)
  })

  it("a scan that was running when a file changed is not cached (it may have missed the file)", async () => {
    await touch("a.txt")
    const running = getEntryList(root)
    invalidateFileList(join(root, "b.txt"))
    await touch("b.txt")
    const stale = await running
    const fresh = await getEntryList(root)
    expect(fresh).not.toBe(stale)
    expect(fresh.entries.map((e) => e.path)).toContain("b.txt")
    expect(await getEntryList(root)).toBe(fresh)
  })

  it("a scan that started after the invalidation is cached as usual", async () => {
    await touch("a.txt")
    invalidateFileList(join(root, "a.txt"))
    const first = await getEntryList(root)
    expect(await getEntryList(root)).toBe(first)
  })

  it("rescans once the 60 s TTL has passed", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    await touch("a.txt")
    const first = await getEntryList(root)
    vi.setSystemTime(Date.now() + 59_000)
    expect(await getEntryList(root)).toBe(first)
    vi.setSystemTime(Date.now() + 2_000)
    expect(await getEntryList(root)).not.toBe(first)
  })

  it("measurement: a 4 s poll for one minute scans once now (it scanned about every second poll before: 5 s TTL)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    await touch("a.txt")
    const start = Date.now()
    for (let t = 0; t < 60_000; t += 4_000) {
      vi.setSystemTime(start + t)
      await getEntryList(root)
    }
    expect(readdirCalls.filter((p) => p === root).length).toBe(1)
  })
})

describe("filterEntries", () => {
  const entries = [
    { path: "z/readme.md", type: "file" as const },
    { path: "a.txt", type: "file" as const },
    { path: "docs", type: "folder" as const },
    { path: "docs/read.md", type: "file" as const },
  ]
  it("keeps scan order for an empty query and applies the type filter and limit", () => {
    expect(filterEntries(entries, "", 10).map((r) => r.path)).toEqual(["z/readme.md", "a.txt", "docs", "docs/read.md"])
    expect(filterEntries(entries, "", 10, "folder").map((r) => r.path)).toEqual(["docs"])
    expect(filterEntries(entries, "", 2).map((r) => r.path)).toEqual(["z/readme.md", "a.txt"])
  })
  it("ranks exact, then starts-with (shorter first), then contains", () => {
    expect(filterEntries(entries, "read", 10).map((r) => r.path)).toEqual(["docs/read.md", "z/readme.md"])
    expect(filterEntries(entries, "read.md", 10)[0]!.path).toBe("docs/read.md")
  })
})

describe("files.listDir", () => {
  const caller = filesRouter.createCaller({ getWindow: () => null, identity: { kind: "local-renderer", windowId: null } } as any)
  it("lists one level, folders first, without recursing or scanning", async () => {
    await touch("src/a.ts")
    await touch("b.ts")
    await touch("audits/x/y.json")
    await touch("node_modules/n/i.js")
    const top = await caller.listDir({ projectPath: root })
    expect(top.entries.map((e) => `${e.type}:${e.path}`)).toEqual(["folder:audits", "folder:node_modules", "folder:src", "file:b.ts"])
    const sub = await caller.listDir({ projectPath: root, dir: "src" })
    expect(sub.entries).toEqual([{ name: "a.ts", path: "src/a.ts", type: "file" }])
    expect(readdirCalls).not.toContain(join(root, "audits", "x"))
  })
  it("refuses a path that leaves the project", async () => {
    await expect(caller.listDir({ projectPath: root, dir: "../etc" })).rejects.toMatchObject({ code: "BAD_REQUEST" })
    await expect(caller.listDir({ projectPath: root, dir: "/etc" })).rejects.toMatchObject({ code: "BAD_REQUEST" })
  })
  it("returns nothing for a folder that is gone", async () => {
    expect(await caller.listDir({ projectPath: root, dir: "nope" })).toEqual({ entries: [], truncated: false })
  })
})
