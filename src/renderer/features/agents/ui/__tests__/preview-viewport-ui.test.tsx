// @vitest-environment jsdom
import { createStore, Provider } from "jotai"
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { DEFAULT_VIEWPORT, withPreset } from "../../../../../shared/preview-viewport"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

vi.mock("../../../../lib/i18n", () => ({
  useT: () => (key: string, params?: Record<string, unknown>) => (params ? `${key}:${JSON.stringify(params)}` : key),
}))

class FakeResizeObserver {
  static size = { width: 600, height: 700 }
  constructor(private readonly cb: (entries: { contentRect: { width: number; height: number } }[]) => void) {}
  observe() {
    this.cb([{ contentRect: { ...FakeResizeObserver.size } }])
  }
  disconnect() {}
  unobserve() {}
}

let root: Root
let host: HTMLDivElement
beforeEach(() => {
  vi.stubGlobal("ResizeObserver", FakeResizeObserver)
  host = document.createElement("div")
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

describe("ViewportFrame", () => {
  it("fills the panel in Auto and scales a device frame with a transform", async () => {
    const { ViewportFrame } = await import("../preview-viewport")
    const child = <div data-testid="page" />
    await act(async () => root.render(<ViewportFrame viewport={DEFAULT_VIEWPORT}>{child}</ViewportFrame>))
    const page = host.querySelector('[data-testid="page"]') as HTMLElement
    expect((page.parentElement as HTMLElement).style.transform).toBe("")

    // 1280x800 into 600 wide (minus 2*16 padding): the frame is drawn at 568/1280
    await act(async () => root.render(<ViewportFrame viewport={withPreset(DEFAULT_VIEWPORT, "laptop")}>{child}</ViewportFrame>))
    const inner = (host.querySelector('[data-testid="page"]') as HTMLElement).parentElement as HTMLElement
    expect(inner.style.width).toBe("1280px")
    expect(inner.style.height).toBe("800px")
    expect(inner.style.transform).toMatch(/^scale\(0\.44/)
  })

  it("keeps the same page element when the viewport changes (a remount would reload the page)", async () => {
    const { ViewportFrame } = await import("../preview-viewport")
    const child = <div data-testid="page" />
    await act(async () => root.render(<ViewportFrame viewport={DEFAULT_VIEWPORT}>{child}</ViewportFrame>))
    const before = host.querySelector('[data-testid="page"]')
    for (const preset of ["phone", "tablet", "laptop", "auto"] as const) {
      await act(async () => root.render(<ViewportFrame viewport={withPreset(DEFAULT_VIEWPORT, preset)}>{child}</ViewportFrame>))
      expect(host.querySelector('[data-testid="page"]')).toBe(before)
    }
  })

  it("reports the scale it draws at", async () => {
    const { ViewportFrame } = await import("../preview-viewport")
    const onScale = vi.fn()
    await act(async () => root.render(<ViewportFrame viewport={withPreset(DEFAULT_VIEWPORT, "phone")} onScale={onScale}><div /></ViewportFrame>))
    // the 844 px tall phone does not fit 700 px minus the padding: (700 - 32) / 844
    expect(onScale.mock.lastCall?.[0]).toBeCloseTo(668 / 844)
    await act(async () => root.render(<ViewportFrame viewport={{ ...withPreset(DEFAULT_VIEWPORT, "phone"), zoom: 0.5 }} onScale={onScale}><div /></ViewportFrame>))
    expect(onScale).toHaveBeenLastCalledWith(0.5)
  })
})

describe("ViewportBar", () => {
  it("is not there in Auto (no size), and offers the size inputs, zoom and scheme for a device", async () => {
    const { ViewportBar } = await import("../preview-viewport")
    await act(async () => root.render(<ViewportBar viewport={DEFAULT_VIEWPORT} onChange={() => {}} scale={1} />))
    expect(host.querySelector("[data-viewport-bar]")).toBeNull()
    await act(async () => root.render(<ViewportBar viewport={withPreset(DEFAULT_VIEWPORT, "phone")} onChange={() => {}} scale={0.5} />))
    const bar = host.querySelector("[data-viewport-bar]") as HTMLElement
    expect(bar.className).toContain("h-8")
    expect(bar.querySelector('input[aria-label="chat.preview.width"]')).not.toBeNull()
    expect(bar.querySelector('input[aria-label="chat.preview.height"]')).not.toBeNull()
    expect(bar.textContent).toContain("50%")
    expect(bar.querySelector('[aria-label^="chat.preview.scheme"]')).not.toBeNull()
  })

  it("no longer carries the preset control or the rotate button; the density only for a custom size", async () => {
    const { ViewportBar } = await import("../preview-viewport")
    await act(async () => root.render(<ViewportBar viewport={withPreset(DEFAULT_VIEWPORT, "tablet")} onChange={() => {}} scale={1} />))
    const bar = host.querySelector("[data-viewport-bar]") as HTMLElement
    expect(bar.textContent).not.toContain("chat.preview.rotate")
    expect(bar.querySelector('[title="chat.preview.rotate"], [aria-label="chat.preview.rotate"]')).toBeNull()
    expect(bar.querySelector('[title="chat.preview.density"]')).toBeNull()
    await act(async () => root.render(<ViewportBar viewport={withPreset(DEFAULT_VIEWPORT, "custom")} onChange={() => {}} scale={1} />))
    expect((host.querySelector("[data-viewport-bar]") as HTMLElement).querySelector('[title="chat.preview.density"]')).not.toBeNull()
  })
})

describe("PreviewToolbar", () => {
  const base = async (width: number, errorCount = 0, viewport = DEFAULT_VIEWPORT) => {
    const { PreviewToolbar } = await import("../preview-toolbar")
    return (
      <PreviewToolbar
        width={width}
        canGoBack
        canGoForward
        loading={false}
        onBack={() => {}}
        onForward={() => {}}
        onReload={() => {}}
        address={{ url: "http://localhost:3000", onSubmit: () => {}, suggestions: [] }}
        servers={<span data-testid="servers-slot" />}
        errorCount={errorCount}
        consoleOpen={false}
        onToggleConsole={() => {}}
        onShowErrors={() => {}}
        viewport={viewport}
        onViewport={() => {}}
        hostReady
        onScreenshot={() => {}}
        onDevTools={() => {}}
        onOpenExternal={() => {}}
        onClearData={() => {}}
      />
    )
  }

  it("shows back and forward when wide, and moves them into the menu when narrow; reload always stays", async () => {
    await act(async () => root.render(await base(500)))
    expect(host.querySelector('[aria-label="common.back"]')).not.toBeNull()
    expect(host.querySelector('[aria-label="chat.preview.reload"]')).not.toBeNull()
    await act(async () => root.render(await base(300)))
    expect(host.querySelector('[aria-label="common.back"]')).toBeNull()
    expect(host.querySelector('[aria-label="chat.preview.forward"]')).toBeNull()
    expect(host.querySelector('[aria-label="chat.preview.reload"]')).not.toBeNull()
    // There is no second «⋯» in the toolbar: its actions go to the dock's one menu
    expect(host.querySelector('[aria-label="chat.preview.more"]')).toBeNull()
  })

  it("hands its actions to the dock menu: back and forward only when narrow, «other port» only when offered", async () => {
    const { useDockTabMenu } = await import("../../../dock/dock-tab-menu")
    let ids: string[] = []
    const Probe = () => {
      const getter = useDockTabMenu("preview")
      ids = getter ? getter().map((item) => item.id) : []
      return null
    }
    const store = createStore()
    const render = async (width: number, extra = false) => {
      const toolbar = await base(width)
      const withPort = extra ? React.cloneElement(toolbar, { onOtherPort: () => {} }) : toolbar
      await act(async () => root.render(<Provider store={store}>{withPort}<Probe /></Provider>))
    }
    await render(500)
    expect(ids).not.toContain("back")
    expect(ids).not.toContain("other-port")
    expect(ids).toEqual(expect.arrayContaining(["console", "hard-reload", "screenshot", "devtools", "open-external", "clear-data"]))
    await render(300, true)
    expect(ids.slice(0, 3)).toEqual(["back", "forward", "other-port"])
    await act(async () => root.unmount())
    root = createRoot(host)
    await act(async () => root.render(<Provider store={store}><Probe /></Provider>))
    expect(ids).toEqual([])
  })

  it("shows the error badge only when there are errors, capped at 99+", async () => {
    await act(async () => root.render(await base(500, 0)))
    expect(host.querySelector('[data-testid="preview-error-badge"]')).toBeNull()
    await act(async () => root.render(await base(500, 3)))
    expect(host.querySelector('[data-testid="preview-error-badge"]')?.textContent).toBe("3")
    await act(async () => root.render(await base(500, 250)))
    expect(host.querySelector('[data-testid="preview-error-badge"]')?.textContent).toBe("99+")
  })

  it("is one 36 px row with the device button and the servers slot, and no console button or close", async () => {
    await act(async () => root.render(await base(500)))
    const rows = host.querySelectorAll("[data-preview-toolbar]")
    expect(rows).toHaveLength(1)
    expect((rows[0] as HTMLElement).className).toContain("h-9")
    expect(host.querySelector('[data-testid="preview-device"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="servers-slot"]')).not.toBeNull()
    expect(host.querySelector('[aria-label="chat.preview.console"]')).toBeNull()
    expect(host.querySelector('[aria-label="common.close"], [aria-label="chat.preview.close"]')).toBeNull()
    await act(async () => root.render(await base(300)))
    expect(host.querySelectorAll("[data-preview-toolbar]")).toHaveLength(1)
    expect(host.querySelector('[data-testid="preview-device"]')).not.toBeNull()
  })

  it("the device button names the current preset", async () => {
    await act(async () => root.render(await base(500)))
    const device = () => host.querySelector('[data-testid="preview-device"]')!
    expect(device().getAttribute("title")).toBe("chat.preview.viewportAuto")
    expect(device().querySelector("[data-gora-icon]")?.getAttribute("data-gora-icon")).toBe("Monitor")
    await act(async () => root.render(await base(500, 0, withPreset(DEFAULT_VIEWPORT, "phone"))))
    expect(device().getAttribute("title")).toBe("chat.preview.viewportPhone")
    expect(device().querySelector("[data-gora-icon]")?.getAttribute("data-gora-icon")).toBe("DevicePhone")
  })
})
