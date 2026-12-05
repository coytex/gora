import { describe, expect, it } from "vitest"
import { entryFromHash, entryHash } from "../../phone-model"
import { filesEntry, isFilesEntry, readFilesStep } from "./files-steps"
import { swipeDirection } from "./phone-viewer-head"

describe("files steps", () => {
  it("a folder is the `files` screen (bar stays), a file in the viewer or an editor is `files-viewer` (full screen)", () => {
    const folder = filesEntry("services", { path: "library/Фото" })
    expect(folder).toMatchObject({ kind: "screen", tab: "services", id: "files", params: { path: "library/Фото" } })
    expect(readFilesStep(folder)).toEqual({ path: "library/Фото", open: null, mode: null })
    const file = filesEntry("services", { path: "library/Фото", open: "library/Фото/a.png" })
    expect(file.id).toBe("files-viewer")
    expect(readFilesStep(file)).toEqual({ path: "library/Фото", open: "library/Фото/a.png", mode: "view" })
    expect(readFilesStep(filesEntry("services", { path: "library", open: "library/n.md", mode: "note" }))?.mode).toBe("note")
  })

  it("ignores other screens and sections", () => {
    expect(readFilesStep({ kind: "screen", tab: "services", id: "search" })).toBeNull()
    expect(readFilesStep({ kind: "section", tab: "services", section: "files" })).toBeNull()
    expect(isFilesEntry({ kind: "tab", tab: "services" })).toBe(false)
    // a viewer param on the folder screen means nothing
    expect(readFilesStep({ kind: "screen", tab: "services", id: "files", params: { path: "library", open: "library/x" } })?.open).toBeNull()
  })

  it("survives a reload: the hash carries the folder and the open file", () => {
    const entry = filesEntry("services", { path: "library/Фото 2026", open: "library/Фото 2026/снимок.jpg", mode: "view" })
    const back = entryFromHash(entryHash(entry))
    expect(back).toMatchObject({ kind: "screen", id: "files-viewer", params: { path: "library/Фото 2026", open: "library/Фото 2026/снимок.jpg", mode: "view" } })
  })

  it("a clear horizontal swipe changes the file, a scroll or a short move does not", () => {
    expect(swipeDirection(-120, 10)).toBe(-1)
    expect(swipeDirection(120, 10)).toBe(1)
    expect(swipeDirection(-120, 100)).toBeNull()
    expect(swipeDirection(30, 0)).toBeNull()
  })
})
