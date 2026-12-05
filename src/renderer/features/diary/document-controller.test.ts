import { describe, expect, it, vi } from "vitest"
import { DocumentController } from "./document-controller"

const entry = { id: "a", title: "Заметка", contentMarkdown: "старый", revision: 1 }
const deps = () => ({ save: vi.fn(async (x: { title: string; contentMarkdown: string; expectedRevision: number }) => ({ ...x, revision: x.expectedRevision + 1 })),
  recover: vi.fn(async () => null), persistDraft: vi.fn(async () => {}), clearDraft: vi.fn(async () => {}) })
describe("document saving", () => {
  it("does not acknowledge text entered while a save is in flight", async () => {
    const io = deps()
    let resolve!: (value: {title: string; contentMarkdown: string; revision: number; expectedRevision: number}) => void
    io.save.mockImplementationOnce(() => new Promise(r => { resolve = r }))
    const c = new DocumentController(entry, io, 60000)
    c.edit({ markdown: "первая" })
    const pending = c.flush()
    await vi.waitFor(() => expect(io.save).toHaveBeenCalledTimes(1))
    c.edit({ markdown: "вторая" })
    resolve({ title: entry.title, contentMarkdown: "первая", revision: 2, expectedRevision: 1 })
    await pending
    expect(io.save).toHaveBeenCalledTimes(2)
    expect(c.getSnapshot()).toMatchObject({ markdown: "вторая", dirty: false, revision: 3 })
    c.dispose()
  })
  it("keeps the dirty draft when saving fails", async () => {
    const io = deps(); io.save.mockRejectedValue(new Error("offline"))
    const c = new DocumentController(entry, io, 60000)
    c.edit({ markdown: "не терять" })
    await expect(c.flush()).rejects.toThrow("offline")
    expect(c.getSnapshot()).toMatchObject({ markdown: "не терять", dirty: true, error: "offline" })
    expect(io.clearDraft).not.toHaveBeenCalled()
    c.dispose()
  })
  it("preserves both versions after an external edit", async () => {
    const c = new DocumentController(entry, deps(), 60000)
    c.edit({ markdown: "моё" })
    c.receive({ ...entry, contentMarkdown: "правка ИИ", revision: 2 })
    expect(c.getSnapshot()).toMatchObject({ markdown: "моё", conflict: true, external: { contentMarkdown: "правка ИИ" } })
    await expect(c.flush()).rejects.toThrow(/CONFLICT/)
    c.dispose()
  })
  it("detects a legacy client changing content without incrementing revision", () => {
    const c = new DocumentController(entry, deps(), 60000)
    c.receive({ ...entry, contentMarkdown: "старый клиент изменил текст" })
    expect(c.getSnapshot()).toMatchObject({ markdown: "старый", conflict: true })
    c.dispose()
  })
})

it("clears stale selection synchronously when an authoritative shorter revision arrives", () => {
  const c = new DocumentController({ ...entry, contentMarkdown: "0123456789" }, deps(), 60000)
  c.selection = { from: 6, to: 10 }
  c.receive({ ...entry, contentMarkdown: "new", revision: 2 })
  expect(c.getSnapshot().markdown).toBe("new")
  expect(c.selection).toEqual({ from: 0, to: 0 })
  c.dispose()
})

it("keeps selection snapshots detached from mutable editor callbacks", () => {
  const c = new DocumentController({ ...entry, contentMarkdown: "0123456789" }, deps(), 60000)
  const selection = { from: 2, to: 7 }
  c.selection = selection
  selection.to = 999
  expect(c.selection).toEqual({ from: 2, to: 7 })
  const sent = c.selection
  sent.to = 888
  expect(c.selection).toEqual({ from: 2, to: 7 })
  c.selection = { from: 5, to: 99 }
  expect(c.selection).toEqual({ from: 0, to: 0 })
  c.dispose()
})

it("clears selection when disk recovery replaces the document text", async () => {
  const io = {
    ...deps(),
    recover: vi.fn(async () => ({ title: entry.title, contentMarkdown: "a", baseRevision: 1 })),
  }
  const c = new DocumentController({ ...entry, contentMarkdown: "0123456789" }, io, 60000)
  c.selection = { from: 3, to: 9 }
  await c.hydrate()
  expect(c.selection).toEqual({ from: 0, to: 0 })
  c.dispose()
})
