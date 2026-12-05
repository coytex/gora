// @vitest-environment jsdom
/**
 * The Hub (main) chat shows the live trail of a turn like a project chat: a running step is a visible row,
 * the bare «Думаю» is only the wait before the first part (and counts its seconds in the Hub), and a finished
 * turn folds as before. A project chat renders the same with and without the Hub context.
 */
import { Provider, createStore } from "jotai"
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

vi.mock("../../mentions", () => ({ useFileOpen: () => vi.fn() }))
vi.mock("../../../../lib/trpc", () => ({ trpc: {}, trpcUntypedClient: { mutation: vi.fn(), query: vi.fn() } }))
vi.mock("../../ui/git-activity-badges", () => ({ GitActivityBadges: () => null }))
vi.mock("../../../dock/use-dock", () => ({ useDock: () => ({ isShown: () => false, openPanel: vi.fn() }) }))

import { TooltipProvider } from "../../../../components/ui/tooltip"
import { AssistantMessageItem } from "../assistant-message-item"
import { HubChatContext } from "../hub-chat-context"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
let host: HTMLDivElement
beforeEach(() => {
  host = document.createElement("div")
  document.body.appendChild(host)
})
afterEach(async () => {
  vi.useRealTimers()
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ""
})

const tool = (type: string, id: string, state: string, input: Record<string, unknown> = {}, output?: unknown) => ({
  type,
  toolCallId: id,
  state,
  input,
  ...(output !== undefined ? { output } : {}),
})
const text = (value: string) => ({ type: "text", text: value })

async function render(parts: any[], { live, hub, id, metadata }: { live: boolean; hub: boolean; id: string; metadata?: Record<string, unknown> }) {
  root = createRoot(host)
  await act(async () => {
    root!.render(
      <Provider store={createStore()}>
        <TooltipProvider>
          <HubChatContext.Provider value={hub}>
            <AssistantMessageItem
              message={{ id, role: "assistant", parts, ...(metadata ? { metadata } : {}) }}
              isLastMessage={live}
              isStreaming={live}
              status={live ? "streaming" : "ready"}
              subChatId={`sc-${id}`}
              chatId="c1"
            />
          </HubChatContext.Provider>
        </TooltipProvider>
      </Provider>,
    )
  })
}

const rows = () => Array.from(host.querySelectorAll("[data-tool-row]"))

it("a running tool of a streaming Hub message is a visible row, not only «Думаю»", async () => {
  await render([{ type: "step-start" }, tool("tool-ToolSearch", "a", "input-streaming")], { live: true, hub: true, id: "hub-running" })
  expect(rows()).toHaveLength(1)
  expect(rows()[0]!.getAttribute("data-status")).toBe("pending")
  expect(host.textContent).toContain("Ищу инструменты")
  expect(host.textContent).not.toContain("Думаю")
})

it("a tool whose input is complete but has no output yet is a running row in the Hub", async () => {
  const running = tool("tool-mcp__gora-subagents__mac_command", "c", "input-available", { grantId: "g", command: { op: "shell", command: "ls" } })
  await render([{ type: "step-start" }, tool("tool-ToolSearch", "a", "output-available", { query: "x" }, "ok"), text("Проверю локализацию"), running], {
    live: true,
    hub: true,
    id: "hub-input-available",
  })
  expect(rows().some((row) => row.getAttribute("data-status") === "pending")).toBe(true)
  expect(host.textContent).toContain("Проверю локализацию")
  expect(host.textContent).not.toContain("Думаю")
})

it("before the first part the Hub shows «Думаю» and, after a few seconds, how long it has lasted", async () => {
  vi.useFakeTimers()
  await render([{ type: "step-start" }], { live: true, hub: true, id: "hub-wait" })
  expect(host.textContent).toContain("Думаю")
  expect(host.textContent).not.toMatch(/\d+\s*с/)
  await act(async () => {
    vi.advanceTimersByTime(8000)
  })
  expect(host.textContent).toMatch(/8\s*с/)
})

it("a project chat counts the seconds of a long wait too", async () => {
  vi.useFakeTimers()
  await render([{ type: "step-start" }], { live: true, hub: false, id: "project-wait" })
  expect(host.textContent).toContain("Думаю")
  expect(host.textContent).not.toMatch(/\d+\s*с/)
  await act(async () => {
    vi.advanceTimersByTime(8000)
  })
  expect(host.textContent).toContain("Думаю")
  expect(host.textContent).toMatch(/8\s*с/)
})

it.each([
  ["tools", "Подключаю инструменты"],
  ["request", "Жду ответ модели"],
  ["thinking", "Модель думает"],
])("the engine's phase %s names the wait, in a project chat and in the Hub, with the counter", async (phase, label) => {
  for (const hub of [false, true]) {
    vi.useFakeTimers()
    document.body.innerHTML = ""
    host = document.createElement("div")
    document.body.appendChild(host)
    await render([{ type: "step-start" }], { live: true, hub, id: `phase-${phase}-${hub}`, metadata: { phase } })
    expect(host.textContent).toContain(label)
    expect(host.textContent).not.toContain("Думаю")
    await act(async () => {
      vi.advanceTimersByTime(5000)
    })
    expect(host.textContent).toContain(label)
    expect(host.textContent).toMatch(/5\s*с/)
    await act(async () => root?.unmount())
    root = null
    vi.useRealTimers()
  }
})

it("an unknown phase keeps the plain «Думаю»; a phase never outlives the first part", async () => {
  await render([{ type: "step-start" }], { live: true, hub: false, id: "phase-unknown", metadata: { phase: "warp-drive" } })
  expect(host.textContent).toContain("Думаю")
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ""
  host = document.createElement("div")
  document.body.appendChild(host)
  await render([{ type: "step-start" }, { type: "reasoning", text: "Взвешиваю варианты", state: "streaming" }], { live: true, hub: false, id: "phase-gone", metadata: { phase: "thinking" } })
  expect(host.textContent).not.toContain("Модель думает")
  expect(host.textContent).not.toContain("Думаю")
})

it("a finished Hub turn folds into «N шагов» as a project chat does", async () => {
  const parts = [
    tool("tool-mcp__gora-life__project_tasks", "t1", "output-available", { action: "get" }, { ok: true }),
    tool("tool-mcp__gora-life__project_tasks", "t2", "output-available", { action: "get" }, { ok: true }),
    text("Готово"),
  ]
  await render(parts, { live: false, hub: true, id: "hub-done" })
  expect(host.querySelector("[data-collapsible-steps]")?.textContent).toContain("2 шага")
  expect(host.textContent).toContain("Готово")
})

it("a project chat renders the same markup in and out of the Hub context for the same live parts", async () => {
  const parts = [{ type: "step-start" }, tool("tool-ToolSearch", "a", "output-available", { query: "x" }, "ok"), text("Смотрю"), tool("tool-Bash", "b", "input-available", { command: "ls" })]
  await render(parts, { live: true, hub: false, id: "same" })
  const project = host.innerHTML
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ""
  host = document.createElement("div")
  document.body.appendChild(host)
  await render(parts, { live: true, hub: true, id: "same" })
  expect(host.innerHTML).toBe(project)
})
