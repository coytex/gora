import { describe, expect, it, vi } from "vitest"

vi.mock("../renderer/lib/i18n", () => ({ translate: (key: string) => key }))

import { createClientHandlers } from "./client-handlers"
import { WEB_ROUTE_DECISIONS } from "./route-decisions"

const target = { getStatus: () => ({}), subscribe: () => () => {}, probe: async () => {} } as never

type Table = ReturnType<typeof createClientHandlers>
const run = (table: Table, name: string, input?: unknown): Promise<unknown> => Promise.resolve((table[name] as unknown as { run: (input: unknown) => unknown }).run(input))

function handlers(call = vi.fn(async () => ({ id: "p1" }))) {
  const uploads = { upload: vi.fn(async () => ({ path: "lib/a.txt" })), progress: vi.fn(() => ({ k: { received: 1 } })), uploadStudioAudio: vi.fn(async () => ({ assetId: "a" })) }
  const previewTicket = vi.fn(async (port: number) => ({ mount: `/preview-t/TK/${port}` }))
  const table = createClientHandlers({ target, call: call as never, uploads: () => uploads as never, previewTicket, origin: () => "https://gora.example" })
  return { table, call, uploads, previewTicket }
}

describe("web client handlers for files, folders and preview", () => {
  it("every decision that points at a handler has one of the right type", () => {
    const { table } = handlers()
    for (const [path, decision] of Object.entries(WEB_ROUTE_DECISIONS)) {
      if (decision.kind === "client") expect(table[decision.handler], `${path} -> ${decision.handler}`).toBeDefined()
    }
  })

  it("the server folder picked in the directory dialog becomes a project through the server", async () => {
    const { table, call } = handlers()
    expect(await run(table, "projects.openFolder", { path: "/srv/projects/shop" })).toEqual({ id: "p1" })
    expect(call).toHaveBeenCalledWith("mutation", "projects.create", { path: "/srv/projects/shop" })
    await expect(run(table, "projects.openFolder", undefined)).rejects.toThrow("directoryRequired")
  })

  it("a clone destination is checked on the server, and the target is destination/name", async () => {
    const { table, call } = handlers()
    expect(await run(table, "projects.pickCloneDestination", { suggestedName: "repo", destination: "/srv/projects/" })).toEqual({ success: true, targetPath: "/srv/projects/repo" })
    expect(call).toHaveBeenCalledWith("query", "projects.listServerDirectories", { path: "/srv/projects/" })
    await expect(run(table, "projects.pickCloneDestination", { suggestedName: "repo" })).rejects.toThrow()
  })

  it("attachments, upload progress and Studio audio go to the page's uploader", async () => {
    const { table, uploads } = handlers()
    expect(await run(table, "fileManager.upload", { dir: "lib", localPath: "/web-upload/x/a.txt", key: "k" })).toEqual({ path: "lib/a.txt" })
    expect(uploads.upload).toHaveBeenCalledWith({ dir: "lib", localPath: "/web-upload/x/a.txt", key: "k" })
    expect(await run(table, "fileManager.uploadProgress", { keys: ["k"] })).toEqual({ k: { received: 1 } })
    expect(await run(table, "studio.uploadAudioInput", { localPath: "/web-upload/y/t.m4a" })).toEqual({ assetId: "a" })
  })

  it("the preview opens a ticket mount of Gora's own origin; release is a no-op", async () => {
    const { table, previewTicket } = handlers()
    expect(await run(table, "preview.open", { port: 3000, leaseId: "pv-1" })).toEqual({ port: 3000, url: "https://gora.example/preview-t/TK/3000" })
    expect(previewTicket).toHaveBeenCalledWith(3000)
    expect(await run(table, "preview.release", { port: 3000, leaseId: "pv-1" })).toEqual({ ok: true })
    await expect(run(table, "preview.open", {})).rejects.toThrow()
  })
})
