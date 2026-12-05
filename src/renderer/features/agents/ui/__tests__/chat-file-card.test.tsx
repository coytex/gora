// @vitest-environment jsdom
/**
 * Files in chat text on the desktop (contract C2): `[name](gora-asset://id)` is a file card, `![](gora-asset://id)`
 * a zoomable image, an absolute server path (link or inline code) a chip that resolves on click, and a user's
 * attached document the same card. A `gora-asset://` link never reaches openExternal.
 */
import { Provider, createStore } from "jotai"
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const assets = vi.hoisted(() => ({ byId: {} as Record<string, unknown>, loading: false }))
const mutation = vi.hoisted(() => vi.fn())
const dock = vi.hoisted(() => ({ openPanel: vi.fn(), exists: {} as Record<string, boolean> }))
const toast = vi.hoisted(() => Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }))

vi.mock("../../../../lib/trpc", () => ({
  trpc: {
    chatFiles: {
      check: {
        useQuery: (input: { path: string }, options?: { enabled?: boolean }) => ({
          data: options?.enabled === false ? undefined : { exists: Boolean(dock.exists[input.path]), name: "", size: 0 },
        }),
      },
    },
    assets: {
      get: {
        useQuery: (input: { id: string }, options?: { enabled?: boolean }) => {
          if (options?.enabled === false) return { data: undefined, isLoading: false }
          return { data: assets.byId[input.id] ?? null, isLoading: assets.loading }
        },
      },
    },
  },
  trpcUntypedClient: { mutation },
}))
vi.mock("sonner", () => ({ toast }))
vi.mock("../../../dock/use-dock", () => ({ useDock: () => ({ openPanel: dock.openPanel }) }))
vi.mock("../../../../components/mermaid-block", () => ({ MermaidBlock: () => null }))
vi.mock("../../../../lib/hooks/use-code-theme", () => ({ useCodeTheme: () => "github-light" }))
vi.mock("../../../../lib/themes/shiki-theme-loader", () => ({ highlightCode: async () => "" }))

import { TooltipProvider } from "../../../../components/ui/tooltip"
import { ChatMarkdownRenderer } from "../../../../components/chat-markdown-renderer"
import { ChatAttachedFile, ChatFilesProvider, formatFileSize } from "../chat-file-card"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const bridge = { open: vi.fn(), saveAs: vi.fn(), reveal: vi.fn() }
const openExternal = vi.fn()
let root: Root | null = null

const REPORT = { id: "abcd1234", name: "отчёт.md", mime: "text/markdown", size: 2048, kind: "chat-file" }
const ARCHIVE = { id: "zip12345", name: "build.zip", mime: "application/zip", size: 5 * 1024 * 1024, kind: "chat-file" }
const SHOT = { id: "img12345", name: "screen.png", mime: "image/png", size: 100, kind: "chat-image" }

beforeEach(() => {
  assets.byId = { abcd1234: REPORT, zip12345: ARCHIVE, img12345: SHOT }
  assets.loading = false
  dock.openPanel.mockReset()
  dock.openPanel.mockReturnValue({ changed: false, shown: false })
  dock.exists = {}
  for (const fn of [bridge.open, bridge.saveAs, bridge.reveal, openExternal, mutation, toast, toast.error, toast.success]) fn.mockReset()
  bridge.open.mockResolvedValue({ opened: true, path: "/cache/abcd1234/report.md" })
  bridge.saveAs.mockResolvedValue({ saved: true, path: "/Users/me/Downloads/report.md" })
  bridge.reveal.mockResolvedValue({ revealed: true })
  ;(window as unknown as Record<string, unknown>).goraChatFiles = bridge
  ;(window as unknown as Record<string, unknown>).desktopApi = { openExternal }
})
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ""
  delete (window as unknown as Record<string, unknown>).goraChatFiles
})

async function render(node: React.ReactNode) {
  root = createRoot(document.body.appendChild(document.createElement("div")))
  await act(async () => root!.render(<Provider store={createStore()}><TooltipProvider>{node}</TooltipProvider></Provider>))
  await act(async () => { await new Promise((r) => setTimeout(r, 20)) })
}
const markdown = (content: string, chatId: string | null = "chat-1") =>
  render(<ChatFilesProvider chatId={chatId}><ChatMarkdownRenderer content={content} /></ChatFilesProvider>)
const button = (label: string) => Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find((b) => b.textContent?.trim() === label || b.getAttribute("aria-label") === label)
const click = async (el: Element | undefined) => { expect(el).toBeTruthy(); await act(async () => { el!.dispatchEvent(new MouseEvent("click", { bubbles: true })) }) }
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 10)) })

describe("file link in agent text", () => {
  it("shows a gora-asset file link as a card with name, size and actions, not as a link", async () => {
    await markdown("Готово:\n[отчёт.md](gora-asset://abcd1234)")
    const card = document.querySelector("[data-chat-file-card]")!
    expect(card.textContent).toContain("отчёт.md")
    expect(card.textContent).toContain("2 КБ")
    expect(document.querySelector("a")).toBeNull()
    expect(button("Открыть")).toBeTruthy()
    expect(button("Сохранить как…")).toBeTruthy()
    expect(button("Показать в Finder")).toBeUndefined()
  })

  it("opens through the main process, then offers «Показать в Finder» and never calls openExternal", async () => {
    await markdown("[отчёт.md](gora-asset://abcd1234)")
    await click(button("Открыть на компьютере"))
    expect(bridge.open).toHaveBeenCalledWith({ assetId: "abcd1234", name: "отчёт.md", size: 2048 })
    await click(button("Показать в Finder"))
    expect(bridge.reveal).toHaveBeenCalledWith("/cache/abcd1234/report.md")
    expect(openExternal).not.toHaveBeenCalled()
  })

  it("saves with the Save As dialog and tells the owner", async () => {
    await markdown("[отчёт.md](gora-asset://abcd1234)")
    await click(button("Сохранить как…"))
    expect(bridge.saveAs).toHaveBeenCalledWith({ assetId: "abcd1234", name: "отчёт.md" })
    expect(toast.success).toHaveBeenCalledWith("Файл сохранён")
    expect(button("Показать в Finder")).toBeTruthy()
  })

  it("keeps quiet when the owner cancels the dialog", async () => {
    bridge.saveAs.mockResolvedValue({ saved: false })
    await markdown("[отчёт.md](gora-asset://abcd1234)")
    await click(button("Сохранить как…"))
    expect(toast.success).not.toHaveBeenCalled()
    expect(button("Показать в Finder")).toBeUndefined()
  })

  it("says where a program was put instead of running it", async () => {
    bridge.open.mockResolvedValue({ opened: false, reason: "runnable", path: "/cache/x/run.command" })
    await markdown("[build.zip](gora-asset://zip12345)")
    await click(button("Открыть на компьютере"))
    expect(toast).toHaveBeenCalledWith(expect.stringContaining("не запускается"))
    expect(button("Показать в Finder")).toBeTruthy()
  })

  it("maps a missing file and a lost connection to messages", async () => {
    bridge.open.mockRejectedValueOnce(new Error("Error invoking remote method 'chat-files:open': Error: not_found"))
    await markdown("[отчёт.md](gora-asset://abcd1234)")
    await click(button("Открыть на компьютере"))
    expect(toast.error).toHaveBeenCalledWith("Файл не найден на сервере")
    bridge.open.mockRejectedValueOnce(new Error("no_connection"))
    await click(button("Открыть на компьютере"))
    expect(toast.error).toHaveBeenLastCalledWith("Нет связи с сервером")
  })

  it("shows the label and «Файл недоступен» when the asset is gone", async () => {
    assets.byId = {}
    await markdown("[пропал.pdf](gora-asset://abcd1234)")
    expect(document.querySelector("[data-chat-file-state=unavailable]")?.textContent).toContain("пропал.pdf")
    expect(document.querySelector("[data-chat-file-state=unavailable]")?.textContent).toContain("Файл недоступен")
    expect(button("Открыть")).toBeUndefined()
  })

  it("shows a loading state while the metadata arrives", async () => {
    assets.loading = true
    await markdown("[отчёт.md](gora-asset://abcd1234)")
    expect(document.querySelector("[data-chat-file-state=loading]")).toBeTruthy()
  })

  it("renders a malformed gora-asset link as plain text, never as a link", async () => {
    await markdown("[bad](gora-asset://../etc/passwd)")
    expect(document.querySelector("a")).toBeNull()
    expect(document.body.textContent).toContain("bad")
    expect(openExternal).not.toHaveBeenCalled()
  })

  it("previews a text file in the app", async () => {
    const fetchMock = vi.fn(async () => new Response("# Итог\nвсё хорошо"))
    vi.stubGlobal("fetch", fetchMock)
    try {
      await markdown("[отчёт.md](gora-asset://abcd1234)")
      await click(button("Открыть"))
      await settle()
      expect(fetchMock).toHaveBeenCalledWith("gora-asset://abcd1234", expect.anything())
      expect(document.body.textContent).toContain("всё хорошо")
    } finally { vi.unstubAllGlobals() }
  })

  it("«Открыть» shows the file in the dock «Файлы» (no window) when the chat has that tab", async () => {
    dock.openPanel.mockReturnValue({ changed: true, shown: true })
    await markdown("[отчёт.md](gora-asset://abcd1234)")
    await click(button("Открыть"))
    expect(dock.openPanel).toHaveBeenCalledWith("files", { reveal: { kind: "asset", asset: { assetId: "abcd1234", name: "отчёт.md", mime: "text/markdown", size: 2048 } } })
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(bridge.open).not.toHaveBeenCalled()
  })

  it("«Открыть» falls back to the same viewer in a window where the dock has no «Файлы» (Hub)", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("текст")))
    try {
      await markdown("[отчёт.md](gora-asset://abcd1234)")
      await click(button("Открыть"))
      await settle()
      expect(dock.openPanel).toHaveBeenCalled()
      expect(document.querySelector('[role="dialog"] [data-asset-viewer]')).toBeTruthy()
    } finally { vi.unstubAllGlobals() }
  })

  it("an HTML page is previewable: its text goes into a sandboxed srcdoc frame with a CSP, never the attachment URL", async () => {
    assets.byId.page1234 = { id: "page1234", name: "сайт.html", mime: "text/html", size: 400, kind: "chat-file" }
    vi.stubGlobal("fetch", vi.fn(async () => new Response("<!doctype html><html><head><title>x</title></head><body><h1>Пекарня</h1></body></html>")))
    try {
      await markdown("[сайт.html](gora-asset://page1234)")
      await click(button("Открыть"))
      await settle()
      const frame = document.querySelector<HTMLIFrameElement>('[role="dialog"] iframe')!
      expect(frame.getAttribute("src")).toBeNull()
      expect(frame.getAttribute("sandbox")).toBe("")
      const doc = frame.getAttribute("srcdoc")!
      expect(doc).toContain("<h1>Пекарня</h1>")
      expect(doc).toContain("Content-Security-Policy")
      expect(doc.startsWith("<!doctype html>")).toBe(true)
      // two-segment toggle: the page segment is the pressed one, the code segment shows the source
      const toggle = document.querySelector('[role="dialog"] [data-asset-html-toggle]')!
      expect(toggle.querySelectorAll("button")[0]!.getAttribute("aria-pressed")).toBe("true")
      await click(toggle.querySelectorAll("button")[1]!)
      expect(document.querySelector('[role="dialog"] iframe')).toBeNull()
      expect(toggle.querySelectorAll("button")[1]!.getAttribute("aria-pressed")).toBe("true")
    } finally { vi.unstubAllGlobals() }
  })

  it("the dialog's header has its own ✕ and no second corner button", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("текст")))
    try {
      await markdown("[отчёт.md](gora-asset://abcd1234)")
      await click(button("Открыть"))
      await settle()
      const dialog = document.querySelector('[role="dialog"]')!
      expect(dialog.querySelectorAll("button[aria-label='Закрыть файл']").length).toBe(1)
      expect(dialog.querySelectorAll(":scope > button").length).toBe(0)
    } finally { vi.unstubAllGlobals() }
  })

  it("a file the app cannot show gets one icon button «Открыть на компьютере» that opens it on the computer", async () => {
    await markdown("[build.zip](gora-asset://zip12345)")
    expect(button("Открыть")).toBeUndefined()
    await click(button("Открыть на компьютере"))
    expect(bridge.open).toHaveBeenCalledWith({ assetId: "zip12345", name: "build.zip", size: 5 * 1024 * 1024 })
    expect(dock.openPanel).not.toHaveBeenCalled()
  })

  it("still opens web links in the browser", async () => {
    await markdown("[сайт](https://example.com/page)")
    await click(document.querySelector("a")!)
    expect(openExternal).toHaveBeenCalledWith("https://example.com/page")
  })
})

describe("images", () => {
  it("shows the image and opens a lightbox with «Сохранить» on click", async () => {
    await markdown("![screen](gora-asset://img12345)")
    const img = document.querySelector<HTMLImageElement>("img")!
    expect(img.getAttribute("src")).toBe("gora-asset://img12345")
    await click(img)
    expect(document.querySelectorAll("img").length).toBe(2)
    await click(button("Сохранить"))
    expect(bridge.saveAs).toHaveBeenCalledWith({ assetId: "img12345", name: "screen.png" })
  })

  it("has no Save for a picture from the web", async () => {
    await markdown("![x](https://example.com/a.png)")
    await click(document.querySelector("img")!)
    expect(button("Сохранить")).toBeUndefined()
  })
})

describe("server paths", () => {
  it("turns a path link into a chip that resolves on click, then into the card", async () => {
    mutation.mockResolvedValue({ assetId: "res12345", name: "app-debug.apk", mime: "application/vnd.android.package-archive", size: 3 * 1024 * 1024 })
    await markdown("[APK](/srv/gora/files/workspaces/app/build/app-debug.apk)")
    const chip = document.querySelector<HTMLButtonElement>("[data-path-chip]")!
    expect(chip.textContent).toBe("APK")
    expect(document.querySelector("a")).toBeNull()
    await click(chip)
    expect(mutation).toHaveBeenCalledWith("chatFiles.resolvePath", { chatId: "chat-1", path: "/srv/gora/files/workspaces/app/build/app-debug.apk" })
    expect(dock.openPanel).not.toHaveBeenCalled()
    expect(document.querySelector("[data-chat-file-card]")?.textContent).toContain("app-debug.apk")
    await click(button("Открыть на компьютере"))
    expect(bridge.open).toHaveBeenCalledWith({ assetId: "res12345", name: "app-debug.apk", size: 3 * 1024 * 1024 })
    expect(openExternal).not.toHaveBeenCalled()
  })

  it("does the same for inline code, and shows the path's file name", async () => {
    mutation.mockResolvedValue({ assetId: "res12345", name: "notes.md", mime: "text/markdown", size: 10 })
    await markdown("Файл: `/Users/me/Desktop/notes.md`")
    const chip = document.querySelector<HTMLElement>("[data-path-chip]")!
    expect(chip.textContent).toBe("notes.md")
    expect(chip.title).toBe("/Users/me/Desktop/notes.md")
    dock.openPanel.mockReturnValue({ changed: true, shown: true })
    await click(chip)
    expect(mutation).toHaveBeenCalledWith("chatFiles.resolvePath", { chatId: "chat-1", path: "/Users/me/Desktop/notes.md" })
    // a file the viewer can show opens in the dock at once
    expect(dock.openPanel).toHaveBeenCalledWith("files", { reveal: { kind: "asset", asset: { assetId: "res12345", name: "notes.md", mime: "text/markdown", size: 10 } } })
  })

  it("a plain path in prose, a relative path in code become chips only for files that exist", async () => {
    dock.exists = { "src/main/a.ts": true, "README.md": true }
    await markdown("Смотри src/main/a.ts и src/main/gone.ts, ещё `README.md`, `nothing.md`. Сайт example.com/a/b.html")
    await act(async () => { await new Promise((r) => setTimeout(r, 650)) })
    const chips = Array.from(document.querySelectorAll<HTMLElement>("[data-path-chip]")).map((chip) => chip.title)
    expect(chips.sort()).toEqual(["README.md", "src/main/a.ts"])
    expect(document.body.textContent).toContain("src/main/gone.ts")
    expect(document.body.textContent).toContain("nothing.md")
    expect(document.querySelector("a")).toBeNull()
    mutation.mockResolvedValueOnce({ assetId: "res12345", name: "a.ts", mime: "text/plain", size: 10 })
    dock.openPanel.mockReturnValue({ changed: true, shown: true })
    await click(document.querySelector('[data-path-chip][title="src/main/a.ts"]')!)
    expect(mutation).toHaveBeenCalledWith("chatFiles.resolvePath", { chatId: "chat-1", path: "src/main/a.ts" })
  })

  it("makes no chips for prose paths without a chat", async () => {
    dock.exists = { "src/main/a.ts": true }
    await markdown("Смотри src/main/a.ts", null)
    await act(async () => { await new Promise((r) => setTimeout(r, 650)) })
    expect(document.querySelector("[data-path-chip]")).toBeNull()
  })

  it("accepts ~/ paths", async () => {
    await markdown("`~/out/report.pdf`")
    expect(document.querySelector("[data-path-chip]")).toBeTruthy()
  })

  it.each([
    ["not_found", "не найден"],
    ["outside", "вне проекта"],
    ["too_large", "слишком большой"],
  ])("shows %s and lets the owner try again", async (error, text) => {
    mutation.mockResolvedValueOnce({ error })
    await markdown("`/srv/gora/x/file.txt`")
    await click(document.querySelector("[data-path-chip]")!)
    expect(document.querySelector("[data-path-chip]")?.textContent).toContain(text)
    mutation.mockResolvedValueOnce({ assetId: "res12345", name: "file.txt", mime: "text/plain", size: 1 })
    await click(document.querySelector("[data-path-chip]")!)
    // it opens in the viewer (a window here: the dock has no «Файлы»)
    expect(document.querySelector('[role="dialog"] [data-asset-viewer]')).toBeTruthy()
  })

  it("shows a failed request as an error on the chip", async () => {
    mutation.mockRejectedValueOnce(new Error("offline"))
    await markdown("`/srv/gora/x/file.txt`")
    await click(document.querySelector("[data-path-chip]")!)
    expect(document.querySelector("[data-path-chip]")?.getAttribute("data-path-state")).toBe("failed")
  })

  it("shows a loading chip while the server answers", async () => {
    let finish!: (v: unknown) => void
    mutation.mockReturnValueOnce(new Promise((r) => { finish = r }))
    await markdown("`/srv/gora/x/file.txt`")
    await click(document.querySelector("[data-path-chip]")!)
    expect(document.querySelector("[data-path-chip]")?.getAttribute("data-path-state")).toBe("loading")
    await act(async () => finish({ error: "not_found" }))
  })

  it("leaves a folder path, a command and prose alone", async () => {
    await markdown("`/srv/gora/files` и `npm run build` и `/usr/bin/env node`")
    expect(document.querySelector("[data-path-chip]")).toBeNull()
  })

  it("does not make chips where no chat is known (a plain document)", async () => {
    await markdown("`/srv/gora/x/file.txt` [a](/srv/gora/x/file.txt)", null)
    expect(document.querySelector("[data-path-chip]")).toBeNull()
    await click(document.querySelector("code, span.font-mono, span")!)
    expect(openExternal).not.toHaveBeenCalled()
  })

  it("never hands a bare path to the browser", async () => {
    await markdown("[a](/some/other/place)")
    const link = document.querySelector("a")
    if (link) await click(link)
    expect(openExternal).not.toHaveBeenCalled()
  })
})

describe("documents the user attached", () => {
  it("shows a data-file part as the same card", async () => {
    await render(<ChatAttachedFile part={{ type: "data-file", data: { assetId: "up123456", filename: "Договор.pdf", mediaType: "application/pdf", size: 1536 } }} />)
    const card = document.querySelector("[data-chat-file-card]")!
    expect(card.textContent).toContain("Договор.pdf")
    expect(card.textContent).toContain("1,5 КБ")
    expect(button("Открыть")).toBeTruthy()
    await click(button("Открыть на компьютере"))
    expect(bridge.open).toHaveBeenCalledWith({ assetId: "up123456", name: "Договор.pdf", size: 1536 })
  })

  it("shows a document without an asset as a name only", async () => {
    await render(<ChatAttachedFile part={{ type: "data-file", data: { filename: "old.docx" } }} />)
    expect(document.querySelector("[data-chat-file-state=unavailable]")?.textContent).toContain("old.docx")
    expect(button("Открыть")).toBeUndefined()
  })
})

describe("formatFileSize", () => {
  it("writes bytes, KB, MB and GB in the language of the app", () => {
    expect(formatFileSize(12)).toBe("12 Б")
    expect(formatFileSize(2048)).toBe("2 КБ")
    expect(formatFileSize(5 * 1024 * 1024)).toBe("5 МБ")
    expect(formatFileSize(3 * 1024 ** 3)).toBe("3 ГБ")
    expect(formatFileSize(-1)).toBe("")
  })
})
