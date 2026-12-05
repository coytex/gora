// @vitest-environment jsdom
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const state = vi.hoisted(() => ({ list: null as unknown, mutate: vi.fn<(name: string, input: unknown) => void>() }))

vi.mock("../../../lib/i18n", () => ({
  useT: () => (key: string, params?: Record<string, unknown>) => (params ? `${key} ${JSON.stringify(params)}` : key),
  useLocale: () => "ru",
}))
vi.mock("../../../lib/trpc", () => {
  const queries: Record<string, unknown> = {
    targets: [{ id: "server", available: true }, { id: "mac", available: false, comingSoon: true }],
    resources: { ramTotalBytes: 1e10, ramAvailableBytes: 5e9, diskFreeBytes: 1e11, modelsDiskBytes: 1e9, cpuCount: 4, defaultThreads: 4, bandwidthGBps: 30, modelsDir: "/x" },
    recommended: [], search: [], installing: [],
  }
  const localModels = new Proxy({}, {
    get: (_t, name: string) => ({
      useQuery: () => ({ data: name === "list" ? state.list : queries[name], isLoading: false }),
      useMutation: () => ({ mutate: (input: unknown) => state.mutate(name, input), isPending: false }),
    }),
  })
  return { trpc: { localModels, useUtils: () => ({ localModels: new Proxy({}, { get: () => ({ invalidate: vi.fn() }) }) }) } }
})
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }))

import { LocalModelsPage } from "./local-models-page"

const managed = {
  origin: "gora", controllable: true, id: "qwen35", target: "server", name: "Qwen3.5 35B", repo: "a/b", quant: "Q4", files: [], sizeBytes: 1e9, contextSize: 8192, threads: 4, port: 20999,
  container: "c", image: "i", alias: "a", baseUrl: "http://172.21.0.1:20999/v1", memLimitBytes: 1, status: "running", error: null, toolCalls: "works", providerId: "openai:1",
  totalParamsB: 35, activeParamsB: 3, createdAt: 1, updatedAt: 1, progress: null, runtime: null, ramEstimateBytes: 1e9, tokensPerSecond: 20,
}
const discovered = (id: string, status: "running" | "unreachable") => ({
  origin: "connection", controllable: false, id, connectionIds: [id], name: id, baseUrl: `http://${id}:8080/v1`, address: `${id}:8080`, status,
  reason: status === "unreachable" ? "Сервер не отвечает." : null, modelIds: status === "running" ? ["stub"] : [], enabled: true,
})

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  state.mutate.mockReset()
  state.list = { installed: [managed, discovered("alive", "running"), discovered("dead", "unreachable")], models: [managed], manual: [] }
  host = document.createElement("div")
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove() })

const render = () => act(() => { root.render(<LocalModelsPage />) })

describe("Installed local models", () => {
  it("lists managed and discovered models in one section with badges and statuses", () => {
    render()
    const rows = Array.from(host.querySelectorAll(".lm-row"))
    expect(rows).toHaveLength(3)
    expect(rows[0].textContent).toContain("Qwen3.5 35B")
    expect(rows[0].textContent).toContain("localModels.source.gora")
    expect(rows[0].textContent).toContain("localModels.actions.stop")
    expect(rows[1].textContent).toContain("localModels.source.connection")
    expect(rows[1].textContent).toContain("stub")
    expect(rows[1].textContent).toContain("localModels.status.running")
    expect(rows[2].getAttribute("data-status")).toBe("unreachable")
    expect(rows[2].textContent).toContain("localModels.status.unreachable")
    expect(rows[2].textContent).toContain("Сервер не отвечает.")
    expect(host.textContent).not.toContain("localModels.sections.manual")
  })

  it("gives a discovered server no start, stop or settings, only removing the connection", () => {
    render()
    for (const row of Array.from(host.querySelectorAll("[data-connection-id]"))) {
      const labels = Array.from(row.querySelectorAll("button")).map((b) => b.textContent)
      expect(labels).toEqual(["localModels.removeConnection.action"])
    }
  })

  it("asks to confirm before removing a connection, then removes only that connection", () => {
    render()
    const button = host.querySelector<HTMLButtonElement>("[data-connection-id=dead] [data-remove-connection]")!
    act(() => button.click())
    expect(state.mutate).not.toHaveBeenCalled()
    const confirm = host.querySelector("[data-remove-connection-confirm]")!
    expect(confirm.textContent).toContain("localModels.removeConnection.body")
    const buttons = Array.from(confirm.querySelectorAll("button"))
    act(() => buttons[0].click())
    expect(state.mutate).toHaveBeenCalledWith("removeConnection", { id: "dead" })
  })

  it("keeping the connection closes the confirmation without a mutation", () => {
    render()
    act(() => host.querySelector<HTMLButtonElement>("[data-connection-id=alive] [data-remove-connection]")!.click())
    act(() => Array.from(host.querySelectorAll("[data-remove-connection-confirm] button"))[1].dispatchEvent(new MouseEvent("click", { bubbles: true })))
    expect(host.querySelector("[data-remove-connection-confirm]")).toBeNull()
    expect(state.mutate).not.toHaveBeenCalled()
  })

  it("shows the empty text when there is nothing installed", () => {
    state.list = { installed: [], models: [], manual: [] }
    render()
    expect(host.textContent).toContain("localModels.empty")
  })
})
