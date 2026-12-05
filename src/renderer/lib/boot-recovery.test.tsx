import { describe, expect, it, vi } from "vitest"
import { createElement, type ReactElement, type ReactNode } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { BootErrorBoundary, createRendererBoot } from "./boot-recovery"

const SECRET = "SYNTHETIC_PRIVATE_STARTUP_DETAIL"
const App = () => createElement("main", null, "Application ready")
const deferred = () => {
  let resolve!: () => void
  const promise = new Promise<void>((done) => { resolve = done })
  return { promise, resolve }
}
function fixture(fail?: "target" | "interface" | "lifecycle" | "render") {
  const frames: ReactNode[] = [], calls: string[] = []
  const error = new TypeError(SECRET)
  let failing = true
  const boot = createRendererBoot({
    loadTarget: async () => { calls.push("target"); if (fail === "target" && failing) throw error },
    loadApp: async () => { calls.push("app"); if (fail === "interface" && failing) throw error; return { App } },
    loadLifecycle: async () => ({ installDocumentLifecycle: () => { calls.push("lifecycle"); if (fail === "lifecycle" && failing) throw error } }),
    render: (frame) => {
      if (fail === "render" && failing && (frame as ReactElement).type === BootErrorBoundary) throw error
      frames.push(frame)
    },
  })
  return { boot, frames, calls, recover: () => { failing = false } }
}

describe("renderer startup recovery", () => {
  it("shows loading while the target is unresolved and never imports profile-bound App first", async () => {
    const target = deferred(), frames: ReactNode[] = [], loadApp = vi.fn(async () => ({ App }))
    const boot = createRendererBoot({ loadTarget: () => target.promise, loadApp,
      loadLifecycle: async () => ({ installDocumentLifecycle() {} }), render: (frame) => frames.push(frame) })
    const pending = boot.start()
    expect(loadApp).not.toHaveBeenCalled()
    expect(renderToStaticMarkup(frames.at(-1))).toContain('role="status"')
    expect(renderToStaticMarkup(frames.at(-1))).toContain("Starting Gora")
    target.resolve(); await pending
    expect(renderToStaticMarkup(frames.at(-1))).toContain("Application ready")
  })

  for (const phase of ["target", "interface", "lifecycle", "render"] as const) {
    it(`contains ${phase} failure and exposes a safe retry instead of an unhandled boot rejection`, async () => {
      const f = fixture(phase)
      await expect(f.boot.start()).resolves.toBeUndefined()
      const view = renderToStaticMarkup(f.frames.at(-1))
      expect(view).toContain('role="alert"')
      expect(view).toContain(`data-boot-phase="${phase}"`)
      expect(view).toContain('data-error-class="TypeError"')
      expect(view).toContain("Gora could not start")
      expect(view).toContain("Retry")
      expect(view).not.toContain(SECRET)
      if (phase === "target") expect(f.calls).toEqual(["target"])
      f.recover()
      const failure = f.frames.at(-1) as ReactElement<{ retry: () => Promise<void> }>
      await failure.props.retry()
      expect(renderToStaticMarkup(f.frames.at(-1))).toContain("Application ready")
    })
  }

  it("coalesces retry clicks while startup is pending", async () => {
    const target = deferred(), loadTarget = vi.fn(() => target.promise)
    const boot = createRendererBoot({ loadTarget, loadApp: async () => ({ App }),
      loadLifecycle: async () => ({ installDocumentLifecycle() {} }), render() {} })
    const first = boot.start(), second = boot.start()
    expect(first).toBe(second)
    expect(loadTarget).toHaveBeenCalledOnce()
    target.resolve(); await first
  })

  it("keeps only finite diagnostics in a React render-failure fallback", () => {
    const retry = vi.fn()
    const boundary = new BootErrorBoundary({ children: createElement(App), retry })
    boundary.state = BootErrorBoundary.getDerivedStateFromError(new ReferenceError(SECRET))
    const frame = boundary.render() as ReactElement<{ retry: () => void }>
    const view = renderToStaticMarkup(frame)
    expect(view).toContain('role="alert"')
    expect(view).toContain('data-boot-phase="render"')
    expect(view).toContain('data-error-class="ReferenceError"')
    expect(view).not.toContain(SECRET)
    expect(JSON.stringify(boundary.state)).not.toContain(SECRET)
    frame.props.retry(); expect(retry).toHaveBeenCalledOnce()
  })

  it("handles an uncaught React-root failure with the same safe fallback", async () => {
    const f = fixture()
    await f.boot.start()
    f.boot.failRender({ name: SECRET, message: SECRET, stack: SECRET })
    const view = renderToStaticMarkup(f.frames.at(-1))
    expect(view).toContain('data-error-class="Other"')
    expect(view).toContain('role="alert"')
    expect(view).not.toContain(SECRET)
  })

  it("says so when startup crashed twice and the restored UI state was dropped", async () => {
    const frames: ReactNode[] = []
    const crashGuard = { recordCrash: vi.fn(() => 2), resetIfLooping: vi.fn(() => ["local:gora:dock:v2"]), markHealthy: vi.fn(), pending: () => 0 }
    const boot = createRendererBoot({ loadTarget: async () => {}, loadApp: async () => ({ App }),
      loadLifecycle: async () => ({ installDocumentLifecycle() {} }), render: (frame) => frames.push(frame), crashGuard })
    await boot.start()
    const view = renderToStaticMarkup(frames.at(-1))
    expect(crashGuard.resetIfLooping).toHaveBeenCalledOnce()
    expect(view).toContain("ui-state-reset-notice")
    expect(view).toContain("Application ready")
  })

  it("shows no notice when nothing was dropped, and counts a render crash", async () => {
    const frames: ReactNode[] = []
    const crashGuard = { recordCrash: vi.fn(() => 1), resetIfLooping: vi.fn(() => null), markHealthy: vi.fn(), pending: () => 0 }
    const boot = createRendererBoot({ loadTarget: async () => {}, loadApp: async () => ({ App }),
      loadLifecycle: async () => ({ installDocumentLifecycle() {} }), render: (frame) => frames.push(frame), crashGuard })
    await boot.start()
    expect(renderToStaticMarkup(frames.at(-1))).not.toContain("ui-state-reset-notice")
    boot.failRender(new TypeError("x"))
    expect(crashGuard.recordCrash).toHaveBeenCalledOnce()
    const view = renderToStaticMarkup(frames.at(-1))
    expect(view).toContain("Что-то пошло не так")
    expect(view).toContain("Перезагрузить")
  })
})
