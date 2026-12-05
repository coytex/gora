// @vitest-environment jsdom
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, describe, expect, it, vi } from "vitest"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const { stopPreview, listData } = vi.hoisted(() => ({
  stopPreview: vi.fn(),
  listData: {
    at: 10_000_000,
    processes: [] as unknown[],
    previews: [
      { key: "chat:c1", chatId: "c1", projectId: "P", name: "Shop", phase: "running", port: 5301, startedAt: 10_000_000 - 20 * 60_000, idleMs: 0, viewerActive: true },
      { key: "chat:c2", chatId: "c2", projectId: "P", name: "Shop", phase: "running", port: 5302, startedAt: 10_000_000 - 60 * 60_000, idleMs: 7 * 60_000, viewerActive: false },
    ],
  },
}))

vi.mock("../../../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({ agentProcesses: { list: { invalidate: vi.fn() } } }),
    agentProcesses: {
      list: { useQuery: () => ({ data: listData }) },
      stop: { useMutation: () => ({ mutate: vi.fn(), isPending: false }) },
      stopPreview: { useMutation: () => ({ mutate: stopPreview, isPending: false }) },
    },
  },
}))
vi.mock("../../agents/context/chat-view-visibility", () => ({ useChatViewVisible: () => true }))
vi.mock("sonner", () => ({ toast: { info: vi.fn(), error: vi.fn() } }))

import { TooltipProvider } from "../../../components/ui/tooltip"
import { AgentProcessesSection } from "../agent-processes"

describe("the process panel lists previews", () => {
  let root: Root | null = null
  afterEach(async () => {
    await act(async () => root?.unmount())
    root = null
    document.body.innerHTML = ""
  })

  it("shows each preview with its owner chat and whether someone looks at it, and stops one by its key", async () => {
    root = createRoot(document.body.appendChild(document.createElement("div")))
    await act(async () => root!.render(<TooltipProvider><AgentProcessesSection chatId="c1" /></TooltipProvider>))
    const rows = Array.from(document.querySelectorAll("[data-preview-key]"))
    expect(rows).toHaveLength(2)
    expect(rows[0]!.textContent).toContain("5301")
    expect(rows[0]!.textContent).toContain("этот чат")
    expect(rows[1]!.textContent).toContain("другой чат")
    expect(rows[1]!.textContent).toContain("7 мин")
    expect(document.querySelector("h3")!.textContent).toContain("2")
    const stop = rows[1]!.querySelector("button") as HTMLButtonElement
    await act(async () => stop.click())
    expect(stopPreview).toHaveBeenCalledWith({ key: "chat:c2" })
  })
})
