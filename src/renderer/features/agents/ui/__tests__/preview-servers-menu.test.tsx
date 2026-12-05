// @vitest-environment jsdom
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { PreviewRunnerHandle } from "../../../preview-runner/use-preview-runner"
import { PreviewServersMenu } from "../preview-servers-menu"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

vi.mock("../../../../lib/i18n", () => ({ useT: () => (key: string) => key }))
vi.mock("../../../../lib/trpc", () => ({ trpc: {} }))

let root: Root
let host: HTMLDivElement
beforeEach(() => {
  host = document.createElement("div")
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const runner = (status: Partial<NonNullable<PreviewRunnerHandle["status"]>> | null): PreviewRunnerHandle => ({
  status: status ? ({ projectId: "p", phase: "idle", steps: [], port: null, previewPath: null, url: null, command: null, source: null, startedAt: null, readyAt: null, ...status } as never) : null,
  pending: false,
  start: vi.fn(),
  stop: vi.fn(),
  restart: vi.fn(),
  askAi: vi.fn(),
  logLines: [],
  logOpen: false,
  toggleLog: vi.fn(),
})
const dot = async (handle: PreviewRunnerHandle, ports: { port: number; listening: boolean }[] = [], currentPort: number | null = null) => {
  await act(async () => root.render(<PreviewServersMenu runner={handle} ports={ports} currentPort={currentPort} onOpenPort={() => {}} />))
  return host.querySelector('[data-testid="runner-chip"]')?.getAttribute("data-state-dot")
}

describe("the runner's status dot", () => {
  it("is running while the runner has a port up", async () => {
    expect(await dot(runner({ phase: "running", port: 5173 }))).toBe("running")
  })
  it("is failed when the runner failed, even if a port answers", async () => {
    expect(await dot(runner({ phase: "failed", port: 5173 }), [{ port: 5173, listening: true }], 5173)).toBe("failed")
  })
  it("is running when the page's own port listens although the runner is idle", async () => {
    expect(await dot(runner({ phase: "idle" }), [{ port: 3000, listening: true }], 3000)).toBe("running")
  })
  it("is stopped otherwise", async () => {
    expect(await dot(runner({ phase: "idle" }), [{ port: 3000, listening: false }], 3000)).toBe("stopped")
  })
  it("is a small button inside the address field, not a text chip", async () => {
    await dot(runner({ phase: "running", port: 1 }))
    const chip = host.querySelector('[data-testid="runner-chip"]') as HTMLElement
    expect(chip.tagName).toBe("BUTTON")
    expect(chip.textContent).toBe("")
  })
})
