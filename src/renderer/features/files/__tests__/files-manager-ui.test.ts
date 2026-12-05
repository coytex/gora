import { StringStream } from "@codemirror/language"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import {
  arrowTarget, breadcrumbs, conflictHint, EMPTY_FILTERS, fileCategory, formatEta, freeName, isEditable, itemsLabel, modeString, nextSort, numberedName, octal,
  parseOctal, parseSort, permissionBit, planUploads, previewKind, RECENT_PATH, searchInput, STARRED_PATH, typeAheadMatch, typeLabel, uploadConflicts,
} from "../files-format"

import { languageOf, simpleParser } from "../files-languages"
import { FilesUploadTray } from "../files-upload-tray"
import type { TransferSnapshot } from "../use-files-upload"

describe("previews and editing", () => {
  it("knows SVG, server-converted images and text files without extensions", () => {
    expect(previewKind({ name: "logo.svg", mime: "image/svg+xml", kind: "file" })).toBe("svg")
    expect(previewKind({ name: "scan.TIFF", mime: "image/tiff", kind: "file" })).toBe("serverImage")
    expect(previewKind({ name: "IMG_1.heic", mime: null, kind: "file" })).toBe("serverImage")
    expect(previewKind({ name: "Dockerfile", mime: null, kind: "file" })).toBe("text")
    expect(previewKind({ name: ".zshrc", mime: null, kind: "file" })).toBe("text")
    expect(previewKind({ name: "main.go", mime: "application/octet-stream", kind: "file" })).toBe("text")
  })

  it("opens text, code and SVG under 4 MiB in the editor, never links or binaries", () => {
    expect(isEditable({ name: "a.py", mime: null, kind: "file", size: 10 })).toBe(true)
    expect(isEditable({ name: "a.svg", mime: "image/svg+xml", kind: "file", size: 10 })).toBe(true)
    expect(isEditable({ name: "a.py", mime: null, kind: "file", size: 5 * 1024 * 1024 })).toBe(false)
    expect(isEditable({ name: "a.jpg", mime: "image/jpeg", kind: "file", size: 10 })).toBe(false)
    expect(isEditable({ name: "a.py", mime: null, kind: "file", size: 10, link: { target: "x", path: null, broken: false } })).toBe(false)
  })

  it("names types in Russian", () => {
    expect(typeLabel({ name: "a.png", kind: "file" })).toBe("Изображение PNG")
    expect(typeLabel({ name: "Фото", kind: "dir" })).toBe("Папка")
    expect(typeLabel({ name: "отчёт.pdf", kind: "file" })).toBe("Документ PDF")
    expect(typeLabel({ name: "x", kind: "dir", link: { target: "../y", path: "library/y", broken: false } })).toBe("Ссылка на папку")
    expect(fileCategory({ name: "a.tar.gz", kind: "file" })).toBe("archive")
    expect(breadcrumbs(STARRED_PATH, {})).toEqual([{ label: "Помеченные", path: STARRED_PATH }])
    expect(breadcrumbs(RECENT_PATH, {})[0]!.label).toBe("Недавние")
  })
})

describe("sorting and search", () => {
  it("remembers a sort and starts a new column in its natural order", () => {
    expect(parseSort(JSON.stringify({ key: "kind", dir: "desc" }))).toEqual({ key: "kind", dir: "desc" })
    expect(parseSort("{bad")).toEqual({ key: "name", dir: "asc" })
    expect(parseSort(JSON.stringify({ key: "owner", dir: "asc" }))).toEqual({ key: "name", dir: "asc" })
    expect(nextSort({ key: "name", dir: "asc" }, "size")).toEqual({ key: "size", dir: "desc" })
    expect(nextSort({ key: "size", dir: "desc" }, "size")).toEqual({ key: "size", dir: "asc" })
    expect(nextSort({ key: "name", dir: "asc" }, "kind")).toEqual({ key: "kind", dir: "asc" })
  })

  it("turns filters into the server's search input", () => {
    const now = new Date(2026, 10, 5, 15, 0).getTime()
    expect(searchInput("  ", EMPTY_FILTERS)).toBeNull()
    expect(searchInput("отчёт", EMPTY_FILTERS, { path: "library" })).toEqual({ query: "отчёт", limit: 500, path: "library" })
    const filtered = searchInput("", { ...EMPTY_FILTERS, categories: ["image"], size: "huge", date: "today" }, { now, showHidden: true })
    expect(filtered).toEqual({ query: "", limit: 500, categories: ["image"], minSize: 1024 * 1024 * 1024, modifiedAfter: new Date(2026, 10, 5).getTime(), showHidden: true })
    expect(searchInput("a", { ...EMPTY_FILTERS, size: "medium" })).toMatchObject({ minSize: 1024 * 1024, maxSize: 100 * 1024 * 1024 - 1 })
  })
})

describe("names and conflicts", () => {
  it("says a folder «Заменить» merges only for uploads; a move or copy trashes the old folder whole", () => {
    expect(conflictHint(true, "upload")).toContain("объединит папки")
    for (const action of ["move", "copy"] as const) {
      expect(conflictHint(true, action)).not.toContain("объединит")
      expect(conflictHint(true, action)).toContain("целиком в корзину")
    }
    expect(conflictHint(false, "move")).toContain("прежний файл попадёт в корзину")
  })

  it("numbers names like the server", () => {
    expect(numberedName("Отчёт.pdf", 2)).toBe("Отчёт (2).pdf")
    expect(numberedName("Фото", 3)).toBe("Фото (3)")
    expect(numberedName(".env", 2)).toBe(".env (2)")
    expect(freeName("a.txt", new Set(["a.txt", "a (2).txt"]))).toBe("a (3).txt")
  })

  it("plans uploads after the owner's choices", () => {
    const existing = new Set(["Фото", "a.txt", "b.txt"])
    const items = [
      { localPath: "/m/Фото", name: "Фото", kind: "dir" as const },
      { localPath: "/m/a.txt", name: "a.txt", kind: "file" as const },
      { localPath: "/m/b.txt", name: "b.txt", kind: "file" as const },
      { localPath: "/m/new.txt", name: "new.txt", kind: "file" as const },
    ]
    expect(uploadConflicts(items.map((i) => i.name), existing)).toEqual(["Фото", "a.txt", "b.txt"])
    const choices: Record<string, "replace" | "keepBoth" | "skip"> = { "Фото": "keepBoth", "a.txt": "replace", "b.txt": "skip" }
    expect(planUploads(items, "library", existing, (name) => choices[name])).toEqual([
      { localPath: "/m/Фото", dir: "library", as: "Фото (2)" },
      { localPath: "/m/a.txt", dir: "library", onConflict: "replace" },
      { localPath: "/m/new.txt", dir: "library" },
    ])
    // A merged folder: its files replace the old ones.
    expect(planUploads(items.slice(0, 1), "library", existing, () => "replace")).toEqual([{ localPath: "/m/Фото", dir: "library", onConflict: "replace" }])
  })
})

describe("permissions", () => {
  it("shows and edits rwx bits", () => {
    expect(modeString(0o755)).toBe("rwxr-xr-x")
    expect(modeString(0o640)).toBe("rw-r-----")
    expect(octal(0o644)).toBe("644")
    expect(parseOctal("750")).toBe(0o750)
    expect(parseOctal("9")).toBeNull()
    expect(parseOctal("7777")).toBeNull()
    expect(permissionBit(0, 0)).toBe(0o400)
    expect(permissionBit(2, 2)).toBe(0o001)
    expect(permissionBit(1, 1)).toBe(0o020)
  })
})

describe("keyboard", () => {
  it("moves with arrows in a list and a grid", () => {
    expect(arrowTarget(-1, "ArrowDown", 1, 5)).toBe(0)
    expect(arrowTarget(-1, "ArrowUp", 1, 5)).toBe(4)
    expect(arrowTarget(2, "ArrowDown", 1, 5)).toBe(3)
    expect(arrowTarget(4, "ArrowDown", 1, 5)).toBe(4)
    expect(arrowTarget(1, "ArrowDown", 4, 10)).toBe(5)
    expect(arrowTarget(5, "ArrowUp", 4, 10)).toBe(1)
    expect(arrowTarget(5, "ArrowRight", 4, 10)).toBe(6)
    expect(arrowTarget(5, "ArrowLeft", 1, 10)).toBeNull()
    expect(arrowTarget(5, "Home", 4, 10)).toBe(0)
    expect(arrowTarget(5, "End", 4, 10)).toBe(9)
    expect(arrowTarget(0, "ArrowDown", 1, 0)).toBeNull()
  })

  it("jumps to a name by its first letters, wrapping around", () => {
    const names = ["Архив", "банк", "Бюджет", "Цели"]
    expect(typeAheadMatch(names, "б", 0)).toBe(1)
    expect(typeAheadMatch(names, "б", 2)).toBe(2)
    expect(typeAheadMatch(names, "бю", 0)).toBe(2)
    expect(typeAheadMatch(names, "а", 3)).toBe(0)
    expect(typeAheadMatch(names, "я", 0)).toBe(-1)
  })

  it("speaks Russian counts and times", () => {
    expect(itemsLabel(1)).toBe("1 объект")
    expect(itemsLabel(3)).toBe("3 объекта")
    expect(itemsLabel(11)).toBe("11 объектов")
    expect(itemsLabel(21)).toBe("21 объект")
    expect(formatEta(30 * 1024 * 1024, 1024 * 1024)).toBe("≈ 30 с")
    expect(formatEta(600 * 1024 * 1024, 1024 * 1024)).toBe("≈ 10 мин")
    expect(formatEta(100, 0)).toBeNull()
  })
})

describe("editor languages", () => {
  it("chooses a mode by file name", () => {
    expect(languageOf("app.tsx").id).toBe("typescript")
    expect(languageOf("docker-compose.yml").id).toBe("yaml")
    expect(languageOf("Dockerfile").id).toBe("dockerfile")
    expect(languageOf(".gitignore").id).toBe("shell")
    expect(languageOf("notes").id).toBe("text")
  })

  it("tokenizes comments, strings, keywords and numbers", () => {
    const parser = simpleParser({ line: ["#"], keywords: "def return", triple: true })
    const state = parser.startState!(2)
    const tokens: Array<[string, string | null]> = []
    const stream = new StringStream('def f(x): return "hi" + 42 # done', 2, 2)
    while (!stream.eol()) {
      stream.start = stream.pos
      const token = parser.token(stream, state)
      if (stream.current().trim()) tokens.push([stream.current(), token])
    }
    expect(tokens).toEqual(expect.arrayContaining([["def", "keyword"], ["return", "keyword"], ['"hi"', "string"], ["42", "number"], ["# done", "comment"]]))
    // An unterminated """ string continues on the next line.
    const multi = parser.startState!(2)
    parser.token(new StringStream('"""start', 2, 2), multi)
    const next = new StringStream("still inside", 2, 2)
    expect(parser.token(next, multi)).toBe("string")
  })
})

describe("transfer tray", () => {
  const snapshot = (rows: TransferSnapshot["rows"], totals: Partial<TransferSnapshot["totals"]> = {}): TransferSnapshot => ({
    rows, completed: 0, totals: { items: rows.length, finished: 0, failed: 0, active: 0, size: 0, received: 0, ...totals },
  })
  const row = (patch: Partial<TransferSnapshot["rows"][number]>): TransferSnapshot["rows"][number] => ({
    id: "r", kind: "upload", name: "a.txt", dir: "library", folder: false, files: 1, filesDone: 0, filesFailed: 0, size: 100, received: 0,
    state: "queued", error: null, savedAs: null, localPath: null, ...patch,
  })
  const render = (snap: TransferSnapshot) => renderToStaticMarkup(createElement(FilesUploadTray, {
    snapshot: snap, speed: 1024, jobs: [], onCancel: () => {}, onRetry: () => {}, onClear: () => {}, onReveal: () => {}, onCancelJob: () => {}, onOpenJob: () => {}, onDismissJobs: () => {},
  }))

  it("shows overall progress, a folder as one row and a cancel for everything", () => {
    const html = render(snapshot([
      row({ id: "g", name: "Проект", folder: true, files: 40, filesDone: 12, size: 4096, received: 1024, state: "uploading" }),
      row({ id: "f", name: "b.txt", state: "failed", error: "Сервер не принял файл" }),
    ], { active: 1, size: 4196, received: 1024 }))
    expect(html).toContain("Отменить всё")
    expect(html).toContain("Проект")
    expect(html).toContain("12 из 40 файлов")
    expect(html).toContain("Сервер не принял файл")
    expect(html).toContain("Повторить")
  })

  it("offers to show a finished download in Finder and hides itself when empty", () => {
    expect(render(snapshot([row({ kind: "download", state: "done", name: "Фото.zip", localPath: "/Users/o/Downloads/Фото.zip" })]))).toContain("В Finder")
    expect(render(snapshot([]))).toBe("")
  })
})
