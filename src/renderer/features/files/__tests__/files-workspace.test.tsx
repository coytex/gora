// @vitest-environment jsdom
/**
 * The whole «Файлы» screen against a fake tRPC client: it renders the tree,
 * the list, the storage meter and the selection bar, opens the details panel
 * and answers keyboard and clipboard shortcuts without crashing.
 */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"

const calls: Array<{ path: string; input: unknown }> = []
const entries = [
  { name: "Фото", path: "library/Фото", kind: "dir", size: 0, mtimeMs: 1_700_000_000_000, mime: null, starred: false },
  { name: "план.md", path: "library/план.md", kind: "file", size: 120, mtimeMs: 1_700_000_000_000, mime: "text/markdown", starred: true },
  { name: "скрипт.py", path: "library/скрипт.py", kind: "file", size: 300, mtimeMs: 1_700_000_000_000, mime: null, starred: false },
]
// A folder of 2500 items, served in pages like the server does (2000 first).
const big = Array.from({ length: 2500 }, (_, i) => ({ name: `IMG_${String(i).padStart(4, "0")}.jpg`, path: `library/Камера/IMG_${String(i).padStart(4, "0")}.jpg`, kind: "file", size: 10, mtimeMs: 1_700_000_000_000, mime: "image/jpeg", starred: false }))
const docs = [
  { name: "отчёт.docx", path: "library/Архивы/отчёт.docx", kind: "file", size: 12_000, mtimeMs: 1_700_000_000_000, mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", starred: false },
  { name: "фото.zip", path: "library/Архивы/фото.zip", kind: "file", size: 50_000, mtimeMs: 1_700_000_000_000, mime: "application/zip", starred: false },
]
const fixtures: Record<string, (input: { path?: string; offset?: number; limit?: number } | undefined) => unknown> = {
  roots: () => [{ id: "library", label: "Библиотека" }, { id: "workspaces", label: "Проекты" }],
  usage: () => ({ total: 100 * 2 ** 30, free: 60 * 2 ** 30, used: 40 * 2 ** 30, roots: [{ id: "library", label: "Библиотека", files: 3, bytes: 420 }] }),
  list: (input) => {
    if (input?.path === "library/Камера") {
      const offset = input.offset ?? 0, page = big.slice(offset, offset + (input.limit ?? big.length))
      return { path: input.path, entries: page, total: big.length, offset, hasMore: offset + page.length < big.length }
    }
    if (input?.path === "library/Архивы") return { path: input.path, entries: docs, total: docs.length, offset: 0, hasMore: false }
    return { path: input?.path, entries: input?.path === "library" ? entries : [], total: input?.path === "library" ? 3 : 0, offset: 0, hasMore: false }
  },
  stat: (input) => ({ ...entries.find((e) => e.path === input?.path), permissions: "rw-r--r--", mode: 0o644, uid: 999, gid: 999, owner: "gora", group: "gora", createdMs: null, changedMs: 0, itemCount: 0, category: "text" }),
  versions: () => [],
}
const mutation = (path: string) => ({ mutate: (input: unknown) => calls.push({ path, input }), mutateAsync: async (input: unknown) => { calls.push({ path, input }); return {} }, isPending: false })
const procedure = (name: string) => ({
  useQuery: (input: { path?: string } | undefined, options?: { enabled?: boolean }) => {
    if (options?.enabled === false) return { data: undefined, isLoading: false, error: null, dataUpdatedAt: 0 }
    return { data: fixtures[name]?.(input), isLoading: false, error: null, dataUpdatedAt: 1 }
  },
  useMutation: () => mutation(name),
})
const utilsProxy: unknown = new Proxy(() => {}, {
  get: (_t, key) => (key === "fetch" ? async (input: { path?: string }) => { calls.push({ path: "list.fetch", input }); return fixtures.list!(input) } : key === "invalidate" ? async () => {} : utilsProxy),
  apply: () => utilsProxy,
})
vi.mock("../../../lib/trpc", () => ({
  trpc: {
    useUtils: () => utilsProxy,
    fileManager: new Proxy({}, { get: (_t, name) => procedure(String(name)) }),
  },
}))
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), loading: vi.fn(), dismiss: vi.fn() }) }))

beforeAll(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", { configurable: true, get() { return this.classList?.contains("files-scroll") ? 600 : 32 } })
  Object.defineProperty(HTMLElement.prototype, "offsetWidth", { configurable: true, get() { return this.classList?.contains("files-scroll") ? 900 : 100 } })
  window.matchMedia ??= ((query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false })) as unknown as typeof window.matchMedia
  localStorage.setItem("files:path", "library")
})
// The workspace module is big: load it once up front, so a busy full run does not spend the first test's 5 s on the import
beforeAll(async () => {
  await import("../files-workspace")
  await import("../../../components/ui/tooltip")
}, 60_000)

let root: Root | null = null
let container: HTMLDivElement | null = null
afterEach(() => { act(() => root?.unmount()); container?.remove(); root = null; container = null; calls.length = 0; localStorage.setItem("files:path", "library") })

async function mount() {
  const { FilesWorkspace } = await import("../files-workspace")
  const { TooltipProvider } = await import("../../../components/ui/tooltip")
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => { root!.render(<TooltipProvider><FilesWorkspace /></TooltipProvider>) })
  return container
}

const key = (target: Element, init: KeyboardEventInit) => act(() => { target.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, ...init })) })

describe("FilesWorkspace", () => {
  it("shows the tree, the folder, the storage meter and the selection bar", async () => {
    const view = await mount()
    expect(view.textContent).toContain("Библиотека")
    expect(view.textContent).toContain("Проекты")
    expect(view.textContent).toContain("Помеченные")
    expect(view.textContent).toContain("Недавние")
    // The storage figure left the header: it sits at the top of the «Ещё» menu.
    expect(view.textContent).not.toContain("60 ГБ свободно")
    await act(async () => { (view.querySelector('button[aria-label="Ещё"]') as HTMLElement).dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0 })) })
    expect(document.body.textContent).toContain("60 ГБ свободно")
    await act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })) })
    expect(view.querySelectorAll("[data-path]").length).toBe(3)
    const row = view.querySelector('[data-path="library/скрипт.py"]') as HTMLElement
    act(() => { row.click() })
    expect(view.textContent).toContain("Выбрано: 1")
    // Icons only: the names are in tooltips and aria-labels.
    for (const action of ["Скачать", "Переместить в…", "Копировать в…", "Сжать в zip", "Отметить", "В корзину"]) expect(view.querySelector(`.files-selection-bar [aria-label="${action}"]`)).not.toBeNull()
    expect(view.querySelector(".files-selection-bar")!.textContent).toBe("Выбрано: 1")
  })

  it("answers Finder's keys: ⌘A, Space for details, ⌘L to mark, ⌘⌫ to trash", async () => {
    const view = await mount()
    const rootElement = view.querySelector(".files-root")!
    key(rootElement, { key: "a", metaKey: true })
    expect(view.textContent).toContain("Выбрано: 3")
    key(rootElement, { key: "ArrowDown" })
    expect(view.textContent).toContain("Выбрано: 1")
    key(rootElement, { key: " " })
    expect(view.querySelector('[aria-label="Сведения"]')).not.toBeNull()
    expect(view.textContent).toContain("Права")
    key(rootElement, { key: "l", metaKey: true })
    expect(calls.some((call) => call.path === "star")).toBe(true)
    key(rootElement, { key: "Backspace", metaKey: true })
    expect(calls.find((call) => call.path === "trash")?.input).toEqual({ paths: ["library/Фото"] })
  })

  it("copies with ⌘C and pastes as a copy into the folder", async () => {
    const view = await mount()
    const rootElement = view.querySelector(".files-root")!
    act(() => { (view.querySelector('[data-path="library/план.md"]') as HTMLElement).click() })
    const data = new Map<string, string>()
    const clipboardData = { setData: (type: string, value: string) => data.set(type, value), getData: (type: string) => data.get(type) ?? "", files: [] }
    const copy = new Event("copy", { bubbles: true, cancelable: true }) as Event & { clipboardData: unknown }
    copy.clipboardData = clipboardData
    act(() => { rootElement.dispatchEvent(copy) })
    expect(data.get("text/plain")).toBe("план.md")
    const paste = new Event("paste", { bubbles: true, cancelable: true }) as Event & { clipboardData: unknown }
    paste.clipboardData = clipboardData
    await act(async () => { rootElement.dispatchEvent(paste); await new Promise((resolve) => setTimeout(resolve, 0)) })
    expect(calls.find((call) => call.path === "copy")?.input).toEqual({ paths: ["library/план.md"], to: "library", onConflict: "keepBoth" })
  })

  it("filters the whole of a big folder, not just the first page", async () => {
    localStorage.setItem("files:path", "library/Камера")
    const view = await mount()
    expect(view.textContent).toContain("показано 2")
    const input = view.querySelector('input[aria-label="Поиск"]') as HTMLInputElement
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "IMG_2400")
      input.dispatchEvent(new Event("input", { bubbles: true }))
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
    expect(calls.some((call) => call.path === "list.fetch" && (call.input as { offset: number }).offset === 2000)).toBe(true)
    expect(view.querySelector('[data-path="library/Камера/IMG_2400.jpg"]')).not.toBeNull()
    expect(view.textContent).not.toContain("Ничего не найдено")
  })

  it("opens a document in its Mac app, but an archive only in the details panel", async () => {
    localStorage.setItem("files:path", "library/Архивы")
    const open = vi.fn(async () => ({ opened: true, copy: true, syncing: true }))
    const bridge = new Proxy({ open }, { get: (target, key) => (key in target ? (target as Record<string, unknown>)[key as string] : key === "onWriteback" || key === "onTransfers" ? () => () => {} : async () => ({ rows: [], totals: { items: 0, finished: 0, failed: 0, active: 0, size: 0, received: 0 }, completed: 0 })) })
    ;(window as unknown as { goraFiles?: unknown }).goraFiles = bridge
    try {
      const view = await mount()
      const dbl = (path: string) => act(() => { view.querySelector(`[data-path="${path}"]`)!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })) })
      dbl("library/Архивы/отчёт.docx")
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
      expect(open).toHaveBeenCalledWith(expect.objectContaining({ path: "library/Архивы/отчёт.docx", readOnly: false }))
      expect(view.querySelector(".files-viewer")).toBeNull()
      dbl("library/Архивы/фото.zip")
      expect(open).toHaveBeenCalledTimes(1)
      expect(view.querySelector('aside[aria-label="Сведения"]')).not.toBeNull()
    } finally { delete (window as unknown as { goraFiles?: unknown }).goraFiles }
  })

  it("opens a picture on the whole page and goes through the folder with ← →", async () => {
    localStorage.setItem("files:path", "library/Камера")
    const view = await mount()
    const row = view.querySelector('[data-path="library/Камера/IMG_0000.jpg"]') as HTMLElement
    act(() => { row.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })) })
    const viewer = () => view.querySelector(".files-viewer")
    expect(viewer()).not.toBeNull()
    expect(viewer()!.textContent).toContain("IMG_0000.jpg")
    expect(viewer()!.textContent).toContain("1 из 2000+")
    expect(viewer()!.querySelector("img")!.getAttribute("src")).toContain("files/raw?path=library%2F%D0%9A")
    expect(calls.some((call) => call.path === "markRecent")).toBe(true)
    act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })) })
    expect(viewer()!.textContent).toContain("IMG_0001.jpg")
    expect(viewer()!.textContent).toContain("2 из 2000+")
    // Keys typed elsewhere (a chat over the kept-mounted «Файлы») never reach the viewer.
    const outside = document.createElement("button")
    document.body.appendChild(outside)
    outside.focus()
    act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", metaKey: true, bubbles: true })) })
    expect(calls.some((call) => call.path === "trash")).toBe(false)
    outside.remove()
    ;(viewer()!.querySelector(".files-viewer-stage") as HTMLElement).focus()
    // ← → are not opens: «Недавние» gets only the first one.
    expect(calls.filter((call) => call.path === "markRecent").length).toBe(1)
    act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })) })
    expect(viewer()).toBeNull()
    expect(view.textContent).toContain("Выбрано: 1")
    expect(view.querySelector('[aria-selected="true"]')!.getAttribute("data-path")).toBe("library/Камера/IMG_0001.jpg")
  })

  it("names the roots in this device's language in the sidebar, breadcrumbs and storage, whatever the server called them", async () => {
    const { appStore } = await import("../../../lib/jotai-store")
    const { localePreferenceAtom } = await import("../../../lib/i18n")
    const roots = fixtures.roots
    fixtures.roots = () => [{ id: "library", label: "Библиотека" }, { id: "workspaces", label: "Проекты" }, { id: "archive", label: "Архив" }]
    appStore.set(localePreferenceAtom, "en")
    try {
      const view = await mount()
      const sidebar = view.querySelector(".files-side")!
      expect(sidebar.textContent).toContain("Library")
      expect(sidebar.textContent).toContain("Projects")
      expect(sidebar.textContent).toContain("Архив") // unknown root: the server's name
      // With the sidebar open the header does not repeat the root; closing the sidebar brings it back.
      expect(view.querySelector(".files-crumb.is-root")).toBeNull()
      await act(async () => { (view.querySelector('button[aria-label="Скрыть боковую панель"], button[aria-label="Hide sidebar"]') as HTMLElement).click() })
      expect(view.querySelector(".files-crumb.is-root")?.textContent).toContain("Library")
      expect(view.textContent).not.toContain("Библиотека")
      expect(view.textContent).not.toContain("Проекты")
    } finally {
      fixtures.roots = roots
      appStore.set(localePreferenceAtom, "ru")
    }
  })
})
