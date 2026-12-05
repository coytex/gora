// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { ScannerGapView, ScannerGapsUpstreamView } from "../../../shared/structure-gaps"

const h = vi.hoisted(() => ({
  gaps: [] as unknown[],
  upstream: null as unknown,
  gapInputs: [] as unknown[],
  setStatus: vi.fn(async (_i: unknown) => ({ ok: true })),
  send: vi.fn(async (_i: unknown) => ({ ok: true })),
  setUpstream: vi.fn(async (_i: unknown) => ({})),
  report: vi.fn(async (_i: unknown) => ({ markdown: "# Scanner gap\nroute.register(<str>)" })),
  invalidateGaps: vi.fn(),
  invalidateUpstream: vi.fn(),
  toastOk: vi.fn(),
  toastErr: vi.fn(),
}))
vi.mock("sonner", () => ({ toast: { success: h.toastOk, error: h.toastErr } }))
vi.mock("../../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({ structure: { scannerGaps: { invalidate: h.invalidateGaps }, scannerGapsUpstream: { invalidate: h.invalidateUpstream }, scannerGapReport: { fetch: h.report } } }),
    structure: {
      scannerGaps: { useQuery: (input: unknown) => { h.gapInputs.push(input); return { data: { gaps: h.gaps, open: 0 }, isLoading: false } } },
      scannerGapsUpstream: { useQuery: () => ({ data: h.upstream, isLoading: false }) },
      setScannerGapStatus: { useMutation: () => ({ mutateAsync: h.setStatus, isPending: false }) },
      sendScannerGapExample: { useMutation: () => ({ mutateAsync: h.send, isPending: false }) },
      setScannerGapsUpstream: { useMutation: () => ({ mutateAsync: h.setUpstream, isPending: false }) },
    },
  },
}))

import { baseName, sortGaps, StructureGaps } from "./structure-gaps"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const HOUR = 3_600_000
const gap = (id: string, over: Partial<ScannerGapView> = {}): ScannerGapView => ({
  id, kind: "endpoint", language: "python", stacks: ["fastapi"], signature: "@router.<ident>(<str>)", count: 4, projects: 2,
  firstSeen: Date.now() - 72 * HOUR, lastSeen: Date.now() - 2 * HOUR, status: "open", sentAt: null, exampleSentAt: null,
  examples: [{ projectId: "p1", projectName: "Shop", file: "services/reports/app/routes.py", line: 14, snippet: '@router.get("<str>")', key: "endpoint:GET /x", name: "GET /x" }],
  ...over,
})
const upstream = (over: Partial<ScannerGapsUpstreamView> = {}): ScannerGapsUpstreamView => ({ enabled: true, endpoint: "https://vendor.example", installId: "i", lastSentAt: Date.now() - HOUR, pending: 2, lastError: null, ...over })

let root: Root | null = null
const onClose = vi.fn()
async function mount() {
  root = createRoot(document.body.appendChild(document.createElement("div")))
  await act(async () => root!.render(<StructureGaps projectId="p1" onClose={onClose} />))
}
const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)
const all = (id: string) => Array.from(document.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`))
const click = async (el: Element | null) => { expect(el).not.toBeNull(); await act(async () => void (el as HTMLElement).click()) }
const row = (id: string) => document.querySelector<HTMLElement>(`[data-testid="gap-row"][data-id="${id}"]`)!
const openRow = async (id: string) => click(row(id).querySelector('[data-testid="gap-toggle"]'))

beforeEach(() => {
  h.gaps = [
    gap("a000000000000001", { status: "ignored", count: 50 }),
    gap("a000000000000002", { count: 4 }),
    gap("a000000000000003", { count: 9, kind: "table", language: "go", stacks: [], signature: "db.<ident>(<str>)", installs: 7, examples: [] }),
    gap("a000000000000004", { status: "fixed", count: 1 }),
  ]
  h.upstream = upstream()
  h.gapInputs = []
  for (const f of [h.setStatus, h.send, h.setUpstream, h.report, h.invalidateGaps, h.invalidateUpstream, h.toastOk, h.toastErr, onClose]) f.mockClear()
})
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ""
  vi.unstubAllGlobals()
})

describe("StructureGaps", () => {
  it("sorts open patterns first, then by count; the base name drops the folders", () => {
    expect(sortGaps(h.gaps as ScannerGapView[]).map((g) => g.id.slice(-1))).toEqual(["3", "2", "1", "4"])
    expect(baseName("services/reports/app/routes.py")).toBe("routes.py")
    expect(baseName("C:\\src\\a.go")).toBe("a.go")
  })

  it("shows one row per pattern: kind, language and framework chips, signature, counts, when seen and the status", async () => {
    await mount()
    expect(all("gap-row").map((r) => r.dataset.id!.slice(-1))).toEqual(["3", "2", "1", "4"])
    expect(all("gap-status").map((s) => s.textContent)).toEqual(["Открыт", "Открыт", "Скрыт", "Исправлен"])
    const second = row("a000000000000002")
    expect(second.textContent).toContain("Действие")
    expect(second.textContent).toContain("python")
    expect(second.textContent).toContain("fastapi")
    expect(second.querySelector('[data-testid="gap-signature"]')!.textContent).toBe("@router.<ident>(<str>)")
    const meta = second.querySelector('[data-testid="gap-meta"]')!.textContent!
    expect(meta).toContain("4 случая · 2 проекта · впервые")
    expect(meta).toContain("последний раз")
    expect(meta).not.toContain("установ")
    expect(row("a000000000000003").querySelector('[data-testid="gap-meta"]')!.textContent).toContain("7 установок")
    expect(row("a000000000000003").textContent).toContain("Таблица")
    // closed until asked
    expect(q("gap-body")).toBeNull()
  })

  it("asks for this project by default and for all projects on the toggle; the back arrow closes", async () => {
    await mount()
    expect(h.gapInputs.at(-1)).toEqual({ projectId: "p1" })
    await click(document.querySelector('[data-value="all"]'))
    expect(h.gapInputs.at(-1)).toEqual({})
    await click(q("gaps-back"))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it("an open row shows up to five examples with file:line and the masked snippet", async () => {
    const examples = Array.from({ length: 7 }, (_, i) => ({ projectId: "p1", projectName: "Shop", file: `src/f${i}.py`, line: i + 1, snippet: `call_${i}(<str>)`, key: "k", name: "n" }))
    h.gaps = [gap("a000000000000002", { examples })]
    await mount()
    await openRow("a000000000000002")
    expect(all("gap-example")).toHaveLength(5)
    expect(all("gap-example")[0]!.textContent).toContain("src/f0.py:1")
    expect(all("gap-example")[0]!.querySelector("pre")!.textContent).toBe("call_0(<str>)")
  })

  it("hides an open pattern and brings a hidden one back; a fixed one has neither action", async () => {
    await mount()
    await openRow("a000000000000002")
    await click(row("a000000000000002").querySelector('[data-testid="gap-hide"]'))
    expect(h.setStatus).toHaveBeenLastCalledWith({ id: "a000000000000002", status: "ignored" })
    expect(h.invalidateGaps).toHaveBeenCalled()
    await openRow("a000000000000001")
    await click(row("a000000000000001").querySelector('[data-testid="gap-restore"]'))
    expect(h.setStatus).toHaveBeenLastCalledWith({ id: "a000000000000001", status: "open" })
    await openRow("a000000000000004")
    expect(row("a000000000000004").querySelector('[data-testid="gap-hide"]')).toBeNull()
    expect(row("a000000000000004").querySelector('[data-testid="gap-restore"]')).toBeNull()
  })

  it("«Скопировать для задачи» puts the report on the clipboard", async () => {
    const writeText = vi.fn(async (_t: string) => undefined)
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } })
    await mount()
    await openRow("a000000000000002")
    await click(row("a000000000000002").querySelector('[data-testid="gap-copy"]'))
    expect(h.report).toHaveBeenCalledWith({ id: "a000000000000002" })
    expect(writeText).toHaveBeenCalledWith("# Scanner gap\nroute.register(<str>)")
    expect(h.toastOk).toHaveBeenCalled()
    expect(q("gap-manual-copy")).toBeNull()
  })

  it("without a clipboard the report shows as text to copy by hand", async () => {
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText: async () => { throw new Error("denied") } } })
    await mount()
    await openRow("a000000000000002")
    await click(row("a000000000000002").querySelector('[data-testid="gap-copy"]'))
    const area = q("gap-manual-copy")!.querySelector("textarea")!
    expect(area.value).toBe("# Scanner gap\nroute.register(<str>)")
    expect(area.readOnly).toBe(true)
    expect(h.toastOk).not.toHaveBeenCalled()
  })

  it("sending an example asks first and shows exactly what goes out: the base name and the snippet", async () => {
    await mount()
    await openRow("a000000000000002")
    await click(row("a000000000000002").querySelector('[data-testid="gap-send"]'))
    expect(h.send).not.toHaveBeenCalled()
    expect(q("gap-confirm-file")!.textContent).toBe("routes.py")
    expect(q("gap-confirm-snippet")!.textContent).toBe('@router.get("<str>")')
    expect(q("gap-confirm")!.textContent).not.toContain("services/reports")
    // cancel sends nothing
    await click(q("gap-confirm-cancel"))
    expect(q("gap-confirm")).toBeNull()
    expect(h.send).not.toHaveBeenCalled()
    await click(row("a000000000000002").querySelector('[data-testid="gap-send"]'))
    await click(q("gap-confirm-send"))
    expect(h.send).toHaveBeenCalledWith({ id: "a000000000000002", exampleIndex: 0 })
    expect(q("gap-confirm")).toBeNull()
    expect(h.toastOk).toHaveBeenCalled()
  })

  it("a failed send keeps the confirm open and says why", async () => {
    h.send.mockRejectedValueOnce(new Error("HTTP 502"))
    await mount()
    await openRow("a000000000000002")
    await click(row("a000000000000002").querySelector('[data-testid="gap-send"]'))
    await click(q("gap-confirm-send"))
    expect(q("gap-confirm")).not.toBeNull()
    expect(String(h.toastErr.mock.calls[0]![0])).toContain("HTTP 502")
  })

  it("sending is off while the vendor has no address", async () => {
    h.upstream = upstream({ endpoint: null, lastSentAt: null })
    await mount()
    await openRow("a000000000000002")
    const send = row("a000000000000002").querySelector<HTMLButtonElement>('[data-testid="gap-send"]')!
    expect(send.disabled).toBe(true)
    expect(q("gaps-upstream-noendpoint")!.textContent).toContain("Отправка начнётся, когда у Gora появится адрес сервера; шаблоны копятся")
    expect(q("gaps-upstream-state")).toBeNull()
  })

  it("the upstream block: the switch, what is sent, the last send, the queue and the last error", async () => {
    h.upstream = upstream({ lastError: "HTTP 500" })
    await mount()
    const block = q("gaps-upstream")!
    expect(block.textContent).toContain("Отправлять обезличенные шаблоны разработчикам Gora")
    expect(block.textContent).toContain("Кода, путей и названий проектов там нет")
    expect(q("gaps-upstream-state")!.textContent).toMatch(/^отправлено .+ · ждут отправки 2$/)
    expect(q("gaps-upstream-error")!.textContent).toContain("HTTP 500")
    expect(q("gaps-upstream-noendpoint")).toBeNull()
    const sw = q("gaps-upstream-switch")!
    expect(sw.getAttribute("aria-checked")).toBe("true")
    await click(sw)
    expect(h.setUpstream).toHaveBeenCalledWith({ enabled: false })
    expect(h.invalidateUpstream).toHaveBeenCalled()
  })

  it("says so when there are no gaps", async () => {
    h.gaps = []
    await mount()
    expect(q("gaps-empty")).not.toBeNull()
    expect(q("gaps-upstream")).not.toBeNull()
  })
})
