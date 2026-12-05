import { describe, expect, it } from "vitest"
import { breadcrumbs, formatSize, isBlendPreviewOf, knownRootId, nextSelection, parentPath, previewKind, rawUrl, rootLabel, TRASH_PATH } from "../files-format"
import { catalogs } from "../../../../shared/i18n/catalogs"
import { createTranslator } from "../../../../shared/i18n"

describe("isBlendPreviewOf", () => {
  it("matches only the previews of that scene, not of a scene whose name starts with it", () => {
    expect(isBlendPreviewOf("chair-2026-11-11T02-33-44-123Z.png", "chair")).toBe(true)
    expect(isBlendPreviewOf("chair-red-2026-11-11T02-33-44-123Z.png", "chair")).toBe(false)
    expect(isBlendPreviewOf("chair-red-2026-11-11T02-33-44-123Z.png", "chair-red")).toBe(true)
    expect(isBlendPreviewOf("chair-2026-11-11T02-33-44-123Z.jpg", "chair")).toBe(false)
    expect(isBlendPreviewOf("chair-notes.png", "chair")).toBe(false)
  })
})

describe("files-format", () => {
  it("formats sizes in Russian units", () => {
    expect(formatSize(512)).toBe("512 Б")
    expect(formatSize(1536)).toBe("1,5 КБ")
    expect(formatSize(42 * 1024 * 1024)).toBe("42 МБ")
  })

  it("builds breadcrumbs with root labels and parents", () => {
    expect(breadcrumbs("library/Фото/2026", { library: "Библиотека" })).toEqual([
      { label: "Библиотека", path: "library" },
      { label: "Фото", path: "library/Фото" },
      { label: "2026", path: "library/Фото/2026" },
    ])
    expect(breadcrumbs(TRASH_PATH, {})).toEqual([{ label: "Корзина", path: TRASH_PATH }])
    expect(parentPath("library/Фото")).toBe("library")
    expect(parentPath("library")).toBeNull()
  })

  it("chooses a preview by type", () => {
    expect(previewKind({ name: "a.jpg", mime: "image/jpeg", kind: "file" })).toBe("image")
    expect(previewKind({ name: "a.heic", mime: "image/heic", kind: "file" })).toBe("serverImage")
    expect(previewKind({ name: "notes.ts", mime: "application/octet-stream", kind: "file" })).toBe("text")
    expect(previewKind({ name: "doc.pdf", mime: "application/pdf", kind: "file" })).toBe("pdf")
    expect(previewKind({ name: "Фото", mime: null, kind: "dir" })).toBe("none")
    expect(rawUrl("library/a b.jpg")).toBe("gora-asset://files/raw?path=library%2Fa%20b.jpg")
  })

  it("selects with click, ⌘ toggle and ⇧ range", () => {
    const order = ["a", "b", "c", "d"]
    const one = nextSelection(order, new Set(), null, "b", {})
    expect([...one.selected]).toEqual(["b"])
    const toggled = nextSelection(order, one.selected, one.anchor, "d", { toggle: true })
    expect([...toggled.selected].sort()).toEqual(["b", "d"])
    const range = nextSelection(order, toggled.selected, "b", "d", { range: true })
    expect([...range.selected]).toEqual(["b", "c", "d"])
    expect([...nextSelection(order, range.selected, "d", "a", { range: true }).selected]).toEqual(["a", "b", "c", "d"])
  })

  it("names the known roots in the interface language and keeps the server's name for others", () => {
    const translateIn = createTranslator(catalogs)
    const en = (key: string) => translateIn("en", key)
    expect(rootLabel({ id: "library", label: "Библиотека" }, en)).toBe("Library")
    expect(rootLabel({ id: "workspaces", label: "Проекты" }, en)).toBe("Projects")
    expect(rootLabel({ id: "library", label: "Library" })).toBe("Библиотека")
    expect(rootLabel({ id: "archive", label: "Архив" }, en)).toBe("Архив")
    // «Go to folder» accepts a root typed in either language.
    expect(["Library", "library", "Библиотека", "Projects", "Проекты", "Archive"].map(knownRootId)).toEqual(["library", "library", "library", "workspaces", "workspaces", null])
  })
})
