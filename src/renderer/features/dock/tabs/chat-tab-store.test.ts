import { describe, expect, it } from "vitest"
import { applyReveal, stepFilesHistory, type DockChatContent } from "../dock-model"
import { canStepBack, canStepForward, filesCursor, patchChanges, patchPreviewUrl, stepTarget } from "./chat-tab-store"

describe("patchChanges", () => {
  it("writes the patched fields and keeps the others", () => {
    const next = patchChanges({ changes: { selectedFile: "a.ts", commitDraft: "x" } }, { segment: "history" })
    expect(next.changes).toEqual({ selectedFile: "a.ts", commitDraft: "x", segment: "history" })
  })

  it("starts from nothing", () => {
    expect(patchChanges({}, { selectedFile: "src/a.ts" }).changes).toEqual({ selectedFile: "src/a.ts" })
  })

  it("returns the same object when nothing changes, so a repeated write is free", () => {
    const prev: DockChatContent = { changes: { selectedFile: "a.ts", segment: "changes" } }
    expect(patchChanges(prev, { selectedFile: "a.ts" })).toBe(prev)
    expect(patchChanges(prev, { selectedFile: "a.ts", segment: "changes" })).toBe(prev)
  })

  it("leaves the rest of the record alone", () => {
    const prev: DockChatContent = { files: { openFile: "/w/a.ts" }, preview: { url: "http://localhost:3000" } }
    const next = patchChanges(prev, { commitDraft: "x" })
    expect(next.files).toBe(prev.files)
    expect(next.preview).toBe(prev.preview)
  })
})

describe("patchPreviewUrl", () => {
  it("writes the address and keeps the same object when it is the same", () => {
    const written = patchPreviewUrl({}, "http://localhost:5173/a")
    expect(written.preview?.url).toBe("http://localhost:5173/a")
    expect(patchPreviewUrl(written, "http://localhost:5173/a")).toBe(written)
  })

  it("nothing saved is the same as null", () => {
    const empty: DockChatContent = {}
    expect(patchPreviewUrl(empty, null)).toBe(empty)
  })
})

describe("the file history of dock-model, as the tab reads it", () => {
  const visit = (paths: string[]) => paths.reduce<DockChatContent>((content, path) => applyReveal(content, { kind: "file", path }), {})

  it("with nothing opened there is nowhere to step", () => {
    expect(canStepBack({})).toBe(false)
    expect(canStepForward({})).toBe(false)
    expect(stepTarget({}, -1)).toBeNull()
  })

  it("one file: no steps", () => {
    const content = visit(["/w/a"])
    expect(canStepBack(content)).toBe(false)
    expect(canStepForward(content)).toBe(false)
  })

  it("the cursor is the last file until the owner steps back", () => {
    const content = visit(["/w/a", "/w/b", "/w/c"])
    expect(filesCursor(content)).toEqual({ index: 2, count: 3 })
    expect(canStepBack(content)).toBe(true)
    expect(canStepForward(content)).toBe(false)
    expect(stepTarget(content, -1)).toBe("/w/b")
  })

  it("stepping back makes › possible and names the file it leads to", () => {
    const content = stepFilesHistory(visit(["/w/a", "/w/b", "/w/c"]), -1)
    expect(content.files?.openFile).toBe("/w/b")
    expect(canStepBack(content)).toBe(true)
    expect(canStepForward(content)).toBe(true)
    expect(stepTarget(content, 1)).toBe("/w/c")
    expect(stepTarget(content, -1)).toBe("/w/a")
  })

  it("at the first file ‹ is off", () => {
    const content = stepFilesHistory(stepFilesHistory(visit(["/w/a", "/w/b"]), -1), -1)
    expect(canStepBack(content)).toBe(false)
    expect(canStepForward(content)).toBe(true)
  })
})
