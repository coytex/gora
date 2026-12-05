// @vitest-environment jsdom
/**
 * «Файлы» on a phone: tap opens (no double-tap), long press selects, «…» is a sheet, «+» is a sheet, and every folder and the
 * viewer are steps of the phone stack, so Back walks them. Against a fake tRPC client, like files-workspace.test.tsx.
 */
import { Provider } from "jotai"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { appStore } from "../../../lib/jotai-store"
import { phoneNav, resetPhoneNav } from "../../mobile-shell/phone/phone-nav"
import { refreshViewportClass } from "../../mobile-shell/viewport"

const calls: Array<{ path: string; input: unknown }> = []
const root0 = [
  { name: "Договоры", path: "library/Договоры", kind: "dir", size: 0, mtimeMs: 1_700_000_000_000, mime: null, starred: false },
  { name: "Бюджет.xlsx", path: "library/Бюджет.xlsx", kind: "file", size: 62_000, mtimeMs: 1_700_000_000_000, mime: null, starred: true },
  { name: "снимок.jpg", path: "library/снимок.jpg", kind: "file", size: 2_100_000, mtimeMs: 1_700_000_000_000, mime: "image/jpeg", starred: false },
  { name: "снимок2.jpg", path: "library/снимок2.jpg", kind: "file", size: 2_100_000, mtimeMs: 1_700_000_000_000, mime: "image/jpeg", starred: false },
]
const fixtures: Record<string, (input: { path?: string } | undefined) => unknown> = {
  roots: () => [{ id: "library", label: "Библиотека" }, { id: "workspaces", label: "Проекты" }],
  usage: () => ({ total: 100 * 2 ** 30, free: 60 * 2 ** 30, used: 40 * 2 ** 30, roots: [] }),
  list: (input) => ({ path: input?.path, entries: input?.path === "library" ? root0 : [], total: input?.path === "library" ? root0.length : 0, offset: 0, hasMore: false }),
  stat: (input) => ({ ...root0.find((e) => e.path === input?.path), mode: 0o644, uid: 1, gid: 1, owner: "gora", group: "gora", createdMs: null, changedMs: 0, itemCount: null }),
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
  get: (_t, key) => (key === "fetch" ? async (input: { path?: string }) => fixtures.list!(input) : key === "invalidate" ? async () => {} : utilsProxy),
  apply: () => utilsProxy,
})
vi.mock("../../../lib/trpc", () => ({ trpc: { useUtils: () => utilsProxy, fileManager: new Proxy({}, { get: (_t, name) => procedure(String(name)) }) } }))
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), loading: vi.fn(), dismiss: vi.fn() }) }))

beforeAll(async () => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", { configurable: true, get() { return this.classList?.contains("gora-pf-scroll") ? 600 : 60 } })
  Object.defineProperty(HTMLElement.prototype, "offsetWidth", { configurable: true, get() { return this.classList?.contains("gora-pf-scroll") ? 390 : 100 } })
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get() { return this.classList?.contains("gora-pf-scroll") ? 390 : 100 } })
  window.matchMedia ??= ((query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false })) as unknown as typeof window.matchMedia
  await import("../files-workspace")
  await import("../../../components/ui/tooltip")
}, 60_000)

let root: Root | null = null
let container: HTMLDivElement | null = null
const setWidth = (width: number) => { Object.defineProperty(window, "innerWidth", { value: width, configurable: true, writable: true }); refreshViewportClass() }
beforeEach(() => {
  setWidth(390)
  window.history.replaceState(null, "", "/")
  resetPhoneNav({ stack: [{ kind: "tab", tab: "services" }, { kind: "screen", tab: "services", id: "files", params: { path: "library" } }], sheets: 0 })
})
afterEach(() => { act(() => root?.unmount()); container?.remove(); root = null; container = null; calls.length = 0; document.body.innerHTML = ""; setWidth(1024) })

async function mount(mountAs: "legacy" | "screen" = "screen") {
  const { FilesWorkspace } = await import("../files-workspace")
  const { TooltipProvider } = await import("../../../components/ui/tooltip")
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => { root!.render(<Provider store={appStore}><TooltipProvider><FilesWorkspace mount={mountAs} /></TooltipProvider></Provider>) })
  return container
}
const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
const top = () => phoneNav.top() as { kind: string; id?: string; params?: Record<string, string> }
const row = (view: HTMLElement, path: string) => view.querySelector(`[data-path="${path}"]`) as HTMLElement

describe("Files on a phone", () => {
  it("draws the phone header and rows, not the desktop header, sidebar or double-click rows", async () => {
    const view = await mount()
    expect(view.querySelector(".gora-pf-root")).not.toBeNull()
    expect(view.querySelector(".gora-pf-title")!.textContent).toBe("Файлы")
    expect(view.querySelector(".dash-header")).toBeNull()
    expect(view.querySelector(".files-side")).toBeNull()
    expect(view.querySelectorAll(".gora-pf-row").length).toBe(4)
    expect(row(view, "library/Договоры").textContent).toContain("Папка")
    expect(row(view, "library/Бюджет.xlsx").textContent).toContain("61")
    // the crumb row: the root name and «Список · по имени»
    expect(view.querySelector(".gora-pf-crumbs")!.textContent).toContain("Библиотека")
    expect(view.querySelector(".gora-pf-viewbtn")!.textContent).toContain("Список")
  })

  it("opens a folder with ONE tap, as a step of the phone stack that Back undoes", async () => {
    const view = await mount()
    act(() => { row(view, "library/Договоры").click() })
    expect(top().id).toBe("files")
    expect(top().params).toEqual({ path: "library/Договоры" })
    expect(view.querySelector(".gora-pf-crumbs")!.textContent).toContain("Договоры")
    act(() => phoneNav.back())
    await flush()
    expect(top().params).toEqual({ path: "library" })
    expect(view.querySelector(".gora-pf-crumbs")!.textContent).not.toContain("Договоры")
    expect(row(view, "library/Бюджет.xlsx")).not.toBeNull()
  })

  it("opens a picture in the full-screen viewer with one tap; Back returns to the folder with nothing ticked", async () => {
    const view = await mount()
    act(() => { row(view, "library/снимок.jpg").click() })
    expect(top().id).toBe("files-viewer")
    expect(top().params).toMatchObject({ path: "library", open: "library/снимок.jpg", mode: "view" })
    await flush()
    const viewer = view.querySelector(".files-viewer")!
    expect(viewer).not.toBeNull()
    expect(viewer.querySelector(".gora-pf-vhead")!.textContent).toContain("снимок.jpg")
    expect(viewer.querySelector(".gora-pf-vhead")!.textContent).toContain("2 из 3")
    // ›: the next file replaces the viewer step instead of stacking another one
    const depth = phoneNav.get().stack.length
    act(() => { (viewer.querySelector('button[aria-label="Далее"], button[aria-label="Следующий"]') as HTMLElement | null)?.click() })
    await flush()
    expect(phoneNav.get().stack.length).toBe(depth)
    act(() => phoneNav.back())
    await flush()
    expect(top().id).toBe("files")
    expect(view.querySelector(".files-viewer")).toBeNull()
    expect(view.querySelector(".gora-pf-head")!.textContent).toContain("Файлы")
    expect(view.querySelectorAll('[aria-selected="true"]').length).toBe(0)
  })

  it("selects with a long press (the open is swallowed), then a tap toggles and the header shows the count", async () => {
    vi.useFakeTimers()
    try {
      const view = await mount()
      const target = row(view, "library/Бюджет.xlsx")
      act(() => { target.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0, clientX: 10, clientY: 10 })) })
      act(() => { vi.advanceTimersByTime(500) })
      act(() => { target.dispatchEvent(new MouseEvent("pointerup", { bubbles: true })); target.click() })
      expect(top().id).toBe("files")
      expect(view.querySelector(".gora-pf-head")!.textContent).toContain("1 выбрано")
      act(() => { row(view, "library/Договоры").click() })
      expect(top().params).toEqual({ path: "library" }) // selecting: a tap toggles, it does not open
      expect(view.querySelector(".gora-pf-head")!.textContent).toContain("2 выбрано")
      expect(view.querySelector(".gora-pf-more")).toBeNull()
    } finally { vi.useRealTimers() }
  })

  it("a scroll (finger moved) is not a long press", async () => {
    vi.useFakeTimers()
    try {
      const view = await mount()
      const target = row(view, "library/Бюджет.xlsx")
      act(() => { target.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0, clientX: 10, clientY: 10 })) })
      act(() => { target.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, clientX: 10, clientY: 60 })) })
      act(() => { vi.advanceTimersByTime(600) })
      expect(view.querySelector(".gora-pf-head")!.textContent).not.toContain("выбрано")
    } finally { vi.useRealTimers() }
  })

  it("«…» opens the row's actions as a sheet; Back closes the sheet before anything else", async () => {
    const view = await mount()
    act(() => { (row(view, "library/Бюджет.xlsx").querySelector(".gora-pf-more") as HTMLElement).click() })
    const sheet = document.querySelector("[data-phone-sheet]")!
    expect(sheet).not.toBeNull()
    expect(sheet.textContent).toContain("Бюджет.xlsx")
    for (const label of ["Скачать", "Переименовать", "Переместить в…", "В корзину"]) expect(sheet.textContent).toContain(label)
    expect(sheet.textContent).not.toContain("⌘")
    expect(phoneNav.get().sheets).toBe(1)
    act(() => phoneNav.back())
    await flush()
    expect(document.querySelector("[data-phone-sheet]")).toBeNull()
    expect(top().id).toBe("files")
    // a sheet action runs, then the sheet closes
    act(() => { (row(view, "library/Бюджет.xlsx").querySelector(".gora-pf-more") as HTMLElement).click() })
    const trash = Array.from(document.querySelectorAll(".gora-ps-row")).find((el) => el.textContent === "В корзину") as HTMLElement
    act(() => { trash.click() })
    await flush()
    expect(calls.find((call) => call.path === "trash")?.input).toEqual({ paths: ["library/Бюджет.xlsx"] })
    expect(document.querySelector("[data-phone-sheet]")).toBeNull()
  })

  it("«+» offers upload and new items in a sheet", async () => {
    const view = await mount()
    act(() => { (view.querySelector('button[aria-label="Добавить"]') as HTMLElement).click() })
    const sheet = document.querySelector("[data-phone-sheet]")!
    for (const label of ["Загрузить файлы", "Новая папка", "Новая заметка"]) expect(sheet.textContent).toContain(label)
  })

  it("the header never overflows: icon buttons of 44px, no sidebar toggle, no Upload text button", async () => {
    const view = await mount()
    expect(view.querySelector(".files-upload-btn")).toBeNull()
    expect(view.querySelectorAll(".gora-pf-head .gora-pf-ib").length).toBe(3) // ‹ 🔍 ＋
  })

  it("the old section page hands over to the files screen on a phone", async () => {
    resetPhoneNav({ stack: [{ kind: "tab", tab: "services" }, { kind: "section", tab: "services", section: "files" }], sheets: 0 })
    localStorage.setItem("files:path", "library/Договоры")
    await mount("legacy")
    await flush()
    expect(top()).toMatchObject({ kind: "screen", id: "files", params: { path: "library/Договоры" } })
    expect(phoneNav.get().stack.length).toBe(2) // replaced in place: Back still lands on Сервисы
    localStorage.setItem("files:path", "library")
  })

  it("keeps the desktop file manager on a tablet or desktop width", async () => {
    setWidth(1280)
    const view = await mount("legacy")
    expect(view.querySelector(".gora-pf-root")).toBeNull()
    expect(view.querySelector(".files-side")).not.toBeNull()
    expect(top().id).toBe("files")
  })
})
