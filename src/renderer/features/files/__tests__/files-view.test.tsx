// @vitest-environment jsdom
import { act, createRef } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import type { FileEntryLike } from "../files-format"
import { FilesView, type FilesViewHandle, type FilesViewProps } from "../files-list"

beforeAll(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver
  // jsdom has no layout: give the scroller a viewport so the virtualiser draws rows.
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", { configurable: true, get() { return this.classList?.contains("files-scroll") ? 600 : 32 } })
  Object.defineProperty(HTMLElement.prototype, "offsetWidth", { configurable: true, get() { return this.classList?.contains("files-scroll") ? 900 : 100 } })
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get() { return this.classList?.contains("files-scroll") ? 900 : 100 } })
})

let container: HTMLDivElement | null = null
afterEach(() => { container?.remove(); container = null })

const entries: FileEntryLike[] = Array.from({ length: 5000 }, (_, i) => ({
  name: i === 0 ? "Папка" : `файл-${i}.txt`, path: `library/${i === 0 ? "Папка" : `файл-${i}.txt`}`, kind: i === 0 ? "dir" : "file", size: i * 10, mtimeMs: 1_700_000_000_000, mime: null, starred: i === 2,
}))

function mount(props: Partial<FilesViewProps> = {}) {
  container = document.createElement("div")
  document.body.appendChild(container)
  const handlers = {
    onSort: vi.fn(), onRowClick: vi.fn(), onCheck: vi.fn(), onCheckAll: vi.fn(), onOpen: vi.fn(), onRowPointerDown: vi.fn(),
    onRowDragStart: vi.fn(), onRowDragOver: vi.fn(), onRowDragLeave: vi.fn(), onRowDrop: vi.fn(), onBackgroundClick: vi.fn(),
  }
  const ref = createRef<FilesViewHandle>()
  const root = createRoot(container)
  act(() => {
    root.render(<FilesView ref={ref} entries={entries} view="list" selected={new Set(["library/файл-1.txt"])} focused={null} cut={new Set()} sort={{ key: "name", dir: "asc" }} dropTarget={null} {...handlers} {...props} />)
  })
  return { handlers, ref, root }
}

describe("FilesView", () => {
  it("draws only the visible rows of a big folder, each with its path for the shared menu", () => {
    const { handlers, root } = mount()
    const rows = container!.querySelectorAll("[data-path]")
    expect(rows.length).toBeGreaterThan(5)
    expect(rows.length).toBeLessThan(200)
    expect(rows[0]!.getAttribute("data-path")).toBe("library/Папка")
    expect(container!.textContent).toContain("Имя")
    expect(container!.textContent).toContain("Тип")
    expect(container!.querySelector('[aria-selected="true"]')?.getAttribute("data-path")).toBe("library/файл-1.txt")
    act(() => { (rows[1] as HTMLElement).click() })
    expect(handlers.onRowClick).toHaveBeenCalledWith(expect.objectContaining({ path: "library/файл-1.txt" }), expect.anything())
    act(() => { rows[0]!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })) })
    expect(handlers.onOpen).toHaveBeenCalledWith(expect.objectContaining({ kind: "dir" }))
    act(() => root.unmount())
  })

  it("lays tiles out in rows in the grid", () => {
    const { ref, root } = mount({ view: "grid" })
    expect(ref.current!.columns()).toBeGreaterThan(1)
    expect(container!.querySelectorAll(".files-tile").length).toBeGreaterThan(ref.current!.columns())
    expect(container!.querySelectorAll(".files-grid-row").length).toBeLessThan(100)
    act(() => root.unmount())
  })
})
