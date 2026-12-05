import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ChatFileError, chatFileName, createChatFilesDesktop } from "../desktop-files"

let root: string
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "chat-files-")) })
afterEach(() => rmSync(root, { recursive: true, force: true }))

function setup(over: Partial<Parameters<typeof createChatFilesDesktop>[0]> = {}) {
  const fetchAsset = vi.fn(async (_id: string) => new Response("hello bytes"))
  const deps = {
    cacheDir: join(root, "cache"),
    downloadsDir: join(root, "Downloads"),
    fetchAsset,
    openPath: vi.fn(async () => ""),
    showItemInFolder: vi.fn(),
    showSaveDialog: vi.fn(async (_o: { defaultPath: string }) => join(root, "saved", "out.txt") as string | null),
    isRunnableName: (name: string) => /\.(command|app|sh)$/i.test(name),
    markQuarantined: vi.fn(async () => {}),
    freeName: vi.fn(async (_dir: string, name: string) => name),
    ...over,
  }
  return { deps, files: createChatFilesDesktop(deps) }
}

describe("open", () => {
  it("downloads into the cache under the asset id, quarantines it and opens that copy", async () => {
    const { deps, files } = setup()
    const result = await files.open({ assetId: "abcd1234", name: "отчёт.txt" })
    const path = join(root, "cache", "abcd1234", "отчёт.txt")
    expect(result).toEqual({ opened: true, path })
    expect(readFileSync(path, "utf8")).toBe("hello bytes")
    expect(deps.openPath).toHaveBeenCalledWith(path)
    expect(deps.markQuarantined).toHaveBeenCalledWith(`${path}.part`)
    expect(existsSync(`${path}.part`)).toBe(false)
  })

  it("reuses the cached copy when its size matches and downloads again when it does not", async () => {
    const { deps, files } = setup()
    await files.open({ assetId: "abcd1234", name: "a.txt", size: 11 })
    await files.open({ assetId: "abcd1234", name: "a.txt", size: 11 })
    expect(deps.fetchAsset).toHaveBeenCalledTimes(1)
    await files.open({ assetId: "abcd1234", name: "a.txt", size: 99 })
    expect(deps.fetchAsset).toHaveBeenCalledTimes(2)
  })

  it("reveals a program instead of opening it", async () => {
    const { deps, files } = setup()
    const result = await files.open({ assetId: "abcd1234", name: "run.command" })
    expect(result).toMatchObject({ opened: false, reason: "runnable" })
    expect(deps.openPath).not.toHaveBeenCalled()
    expect(deps.showItemInFolder).toHaveBeenCalledWith(join(root, "cache", "abcd1234", "run.command"))
  })

  it("reveals the copy when no app opens it", async () => {
    const { deps, files } = setup({ openPath: vi.fn(async () => "No application knows how to open") })
    expect(await files.open({ assetId: "abcd1234", name: "a.xyz" })).toMatchObject({ opened: false, reason: "no_app" })
    expect(deps.showItemInFolder).toHaveBeenCalled()
  })

  it("keeps a name with slashes or dots inside the asset's folder", async () => {
    const { files } = setup()
    const result = await files.open({ assetId: "abcd1234", name: "../../evil.txt" })
    expect(result.path).toBe(join(root, "cache", "abcd1234", "evil.txt"))
    expect(chatFileName("..")).toBe("file")
    expect(chatFileName(undefined)).toBe("file")
    expect(chatFileName("a:b\u0000c.txt")).toBe("a_b_c.txt")
    expect(chatFileName("отчёт 2026.pdf")).toBe("отчёт 2026.pdf")
    const long = chatFileName(`${"x".repeat(300)}.pdf`)
    expect(long.length).toBe(120)
    expect(long.endsWith(".pdf")).toBe(true)
  })

  it("refuses an id that is not an asset id", async () => {
    const { deps, files } = setup()
    for (const assetId of ["../x", "a/b", "AB", "", "x".repeat(65)])
      await expect(files.open({ assetId, name: "a.txt" })).rejects.toMatchObject({ code: "invalid_asset" })
    expect(deps.fetchAsset).not.toHaveBeenCalled()
  })

  it("maps a 404, a failing server and a broken connection to codes and leaves no half file", async () => {
    const missing = setup({ fetchAsset: vi.fn(async () => new Response("{}", { status: 404 })) })
    await expect(missing.files.open({ assetId: "abcd1234", name: "a.txt" })).rejects.toMatchObject({ code: "not_found" })
    const broken = setup({ fetchAsset: vi.fn(async () => new Response("x", { status: 500 })) })
    await expect(broken.files.open({ assetId: "abcd1234", name: "a.txt" })).rejects.toMatchObject({ code: "download_failed" })
    const offline = setup({ fetchAsset: vi.fn(async () => { throw new Error("ECONNREFUSED") }) })
    await expect(offline.files.open({ assetId: "abcd1234", name: "a.txt" })).rejects.toBeInstanceOf(ChatFileError)
    await expect(offline.files.open({ assetId: "abcd1234", name: "a.txt" })).rejects.toMatchObject({ code: "no_connection" })
    expect(existsSync(join(root, "cache", "abcd1234", "a.txt"))).toBe(false)
  })

  it("removes the .part file when the stream fails midway", async () => {
    const stream = new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode("half")); c.error(new Error("reset")) } })
    const { files } = setup({ fetchAsset: vi.fn(async () => new Response(stream)) })
    await expect(files.open({ assetId: "abcd1234", name: "a.txt" })).rejects.toThrow()
    expect(existsSync(join(root, "cache", "abcd1234", "a.txt.part"))).toBe(false)
    expect(existsSync(join(root, "cache", "abcd1234", "a.txt"))).toBe(false)
  })
})

describe("saveAs", () => {
  it("asks where, starting in Downloads with a free name, and writes the file there", async () => {
    const { deps, files } = setup({ freeName: vi.fn(async () => "report (2).txt") })
    const result = await files.saveAs({ assetId: "abcd1234", name: "report.txt" })
    expect(deps.showSaveDialog).toHaveBeenCalledWith({ defaultPath: join(root, "Downloads", "report (2).txt") })
    expect(result).toEqual({ saved: true, path: join(root, "saved", "out.txt") })
    expect(readFileSync(join(root, "saved", "out.txt"), "utf8")).toBe("hello bytes")
  })

  it("downloads nothing when the owner cancels", async () => {
    const { deps, files } = setup({ showSaveDialog: vi.fn(async () => null) })
    expect(await files.saveAs({ assetId: "abcd1234", name: "a.txt" })).toEqual({ saved: false })
    expect(deps.fetchAsset).not.toHaveBeenCalled()
  })

  it("saves a program too (it is only opening that is refused)", async () => {
    const { files } = setup()
    expect(await files.saveAs({ assetId: "abcd1234", name: "run.command" })).toMatchObject({ saved: true })
  })

  it("refuses a bad id before showing the dialog", async () => {
    const { deps, files } = setup()
    await expect(files.saveAs({ assetId: "../x", name: "a.txt" })).rejects.toMatchObject({ code: "invalid_asset" })
    expect(deps.showSaveDialog).not.toHaveBeenCalled()
  })
})

describe("reveal", () => {
  it("shows only paths this module opened or saved", async () => {
    const { deps, files } = setup()
    mkdirSync(join(root, "elsewhere"))
    writeFileSync(join(root, "elsewhere", "secret.txt"), "x")
    expect(files.reveal(join(root, "elsewhere", "secret.txt"))).toBe(false)
    expect(files.reveal("/etc/passwd")).toBe(false)
    expect(files.reveal(42)).toBe(false)
    expect(deps.showItemInFolder).not.toHaveBeenCalled()
    const opened = await files.open({ assetId: "abcd1234", name: "a.txt" })
    expect(files.reveal(opened.path)).toBe(true)
    const saved = await files.saveAs({ assetId: "abcd1234", name: "a.txt" })
    expect(files.reveal((saved as { path: string }).path)).toBe(true)
    expect(deps.showItemInFolder).toHaveBeenCalledTimes(2)
  })
})
