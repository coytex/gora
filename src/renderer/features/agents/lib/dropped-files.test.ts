/**
 * #12 of the Nov 8-9 usage review: a file dropped from the Mac reached the
 * server agent as "@[file:external:/Users/…/report.md]" with no content,
 * because the composer read it through `files.readFile` (which on a server
 * target looks on the server). The content now comes from the File itself;
 * larger and binary files are uploaded and mentioned by their server path;
 * a file that cannot be delivered yields no path at all.
 */
import { describe, expect, it, vi } from "vitest"
import { MAX_FILE_SIZE_FOR_CONTENT, prepareDroppedFile, routeDroppedFile } from "./dropped-files"

const MAC_PATH = "/Users/owner/Downloads/report.md"
const SERVER_PATH = "/srv/gora/files/library/chat-attachments/report.pdf"

function fakeFile(name: string, content: string | Uint8Array, options: { size?: number; unreadable?: boolean } = {}) {
  const bytes = typeof content === "string" ? new TextEncoder().encode(content) : content
  return {
    name,
    size: options.size ?? bytes.length,
    text: vi.fn(async () => {
      if (options.unreadable) throw new DOMException("The requested file could not be read", "NotReadableError")
      return new TextDecoder().decode(bytes)
    }),
  }
}
const server = (upload = vi.fn(async () => SERVER_PATH)) => ({ serverTarget: true, upload })
const local = (upload = vi.fn(async () => SERVER_PATH)) => ({ serverTarget: false, upload })

describe("a file dropped into the composer, agent on a server", () => {
  it("reads a small text file in the renderer and mentions it by name, never by its Mac path", async () => {
    const deps = server()
    const file = fakeFile("report.md", "# Справка\nтекст справки")
    const result = await prepareDroppedFile({ file, localPath: MAC_PATH }, deps)
    expect(result).toEqual({ ok: true, path: "report.md", content: "# Справка\nтекст справки" })
    expect(file.text).toHaveBeenCalledOnce()
    expect(deps.upload).not.toHaveBeenCalled()
  })

  it("uploads a binary file and mentions its server path", async () => {
    const deps = server()
    const file = fakeFile("report.pdf", new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x00, 0xff]))
    const result = await prepareDroppedFile({ file, localPath: "/Users/owner/Downloads/report.pdf" }, deps)
    expect(result).toEqual({ ok: true, path: SERVER_PATH })
    expect(deps.upload).toHaveBeenCalledWith("/Users/owner/Downloads/report.pdf")
    expect(file.text).not.toHaveBeenCalled()
  })

  it("uploads a text file that is too large to inline", async () => {
    const deps = server(vi.fn(async () => "/srv/gora/files/library/chat-attachments/big.log.txt"))
    const file = fakeFile("big.log.txt", "x", { size: MAX_FILE_SIZE_FOR_CONTENT + 1 })
    const result = await prepareDroppedFile({ file, localPath: "/Users/owner/big.log.txt" }, deps)
    expect(result).toEqual({ ok: true, path: "/srv/gora/files/library/chat-attachments/big.log.txt" })
    expect(file.text).not.toHaveBeenCalled()
  })

  it("falls back to the upload when a small text file cannot be read here", async () => {
    const deps = server(vi.fn(async () => "/srv/gora/files/library/chat-attachments/notes.txt"))
    const result = await prepareDroppedFile({ file: fakeFile("notes.txt", "x", { unreadable: true }), localPath: "/Users/owner/notes.txt" }, deps)
    expect(result).toEqual({ ok: true, path: "/srv/gora/files/library/chat-attachments/notes.txt" })
  })

  it("gives no path when the upload fails", async () => {
    const deps = server(vi.fn(async () => { throw new Error("Server unreachable: fetch failed") }))
    const result = await prepareDroppedFile({ file: fakeFile("scan.png.zip", new Uint8Array(10)), localPath: "/Users/owner/scan.png.zip" }, deps)
    expect(result).toEqual({ ok: false, reason: "upload-failed", detail: "Server unreachable: fetch failed" })
    expect(JSON.stringify(result)).not.toContain("/Users/")
  })

  it("gives no path for a folder or a file without a path", async () => {
    const deps = server()
    expect(await prepareDroppedFile({ file: fakeFile("Documents", new Uint8Array(0)), localPath: "/Users/owner/Documents", isDirectory: true }, deps))
      .toEqual({ ok: false, reason: "folder" })
    // A folder whose name looks like a text file is still a folder.
    expect(await prepareDroppedFile({ file: fakeFile("notes.md", new Uint8Array(0)), localPath: "/Users/owner/notes.md", isDirectory: true }, deps))
      .toEqual({ ok: false, reason: "folder" })
    expect(await prepareDroppedFile({ file: fakeFile("blob.bin", new Uint8Array(4)) }, deps)).toEqual({ ok: false, reason: "no-path" })
    expect(deps.upload).not.toHaveBeenCalled()
  })
})

describe("a file dropped into the composer, agent on this Mac", () => {
  it("inlines a small text file and keeps its path, which the agent can open", async () => {
    const deps = local()
    const result = await prepareDroppedFile({ file: fakeFile("report.md", "текст"), localPath: MAC_PATH }, deps)
    expect(result).toEqual({ ok: true, path: MAC_PATH, content: "текст" })
  })

  it("mentions larger files, binaries and folders by path without uploading anything", async () => {
    const deps = local()
    expect(await prepareDroppedFile({ file: fakeFile("report.pdf", new Uint8Array(8)), localPath: "/Users/owner/report.pdf" }, deps))
      .toEqual({ ok: true, path: "/Users/owner/report.pdf" })
    expect(await prepareDroppedFile({ file: fakeFile("src", new Uint8Array(0)), localPath: "/Users/owner/project/src", isDirectory: true }, deps))
      .toEqual({ ok: true, path: "/Users/owner/project/src" })
    expect(deps.upload).not.toHaveBeenCalled()
  })
})

describe("routeDroppedFile", () => {
  const server = { serverTarget: true, isDirectory: false }
  it("sends a PDF or zip to the asset upload when the agent is on a server", () => {
    expect(routeDroppedFile({ name: "report.pdf", size: 10 }, server)).toBe("document")
    expect(routeDroppedFile({ name: "build.zip", size: 10 }, server)).toBe("document")
    expect(routeDroppedFile({ name: "huge.log.txt", size: MAX_FILE_SIZE_FOR_CONTENT + 1 }, server)).toBe("document")
  })
  it("keeps images as attachments and small text as a chip with content", () => {
    expect(routeDroppedFile({ name: "shot.PNG", size: 10 }, server)).toBe("image")
    expect(routeDroppedFile({ name: "notes.md", size: 10 }, server)).toBe("chip")
  })
  it("keeps the chip for folders and for the local runtime", () => {
    expect(routeDroppedFile({ name: "Docs", size: 0 }, { serverTarget: true, isDirectory: true })).toBe("chip")
    expect(routeDroppedFile({ name: "report.pdf", size: 10 }, { serverTarget: false, isDirectory: false })).toBe("chip")
  })
})
