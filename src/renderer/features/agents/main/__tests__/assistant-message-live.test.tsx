// @vitest-environment jsdom
/**
 * A streaming answer keeps updating on screen. The AI SDK mutates the message in place, and the memo comparator of
 * `AssistantMessageItem` remembers the previous state in a cache that it updates on every call: it must run exactly
 * once per update. A second memo layer made the second call see "no change" and froze every answer on «Думаю».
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

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
let host: HTMLDivElement
const store = createStore()
beforeEach(() => { host = document.createElement("div"); document.body.appendChild(host) })
afterEach(async () => { await act(async () => root?.unmount()); root = null; document.body.innerHTML = "" })

async function paint(message: any) {
  if (!root) root = createRoot(host)
  await act(async () => {
    root!.render(
      <Provider store={store}>
        <TooltipProvider>
          <AssistantMessageItem message={message} isLastMessage isStreaming status="streaming" subChatId="sc-live" chatId="c1" />
        </TooltipProvider>
      </Provider>,
    )
  })
}

it("shows the text of a streaming answer as it grows in the same message object", async () => {
  const message: any = { id: "live-1", role: "assistant", parts: [{ type: "step-start" }] }
  await paint(message)
  expect(host.textContent).not.toContain("Первая строка")

  // The SDK appends to the same object: a new part, then more text in that part
  message.parts.push({ type: "text", text: "Первая строка", state: "streaming" })
  await paint(message)
  expect(host.textContent).toContain("Первая строка")

  message.parts[1].text = "Первая строка и продолжение ответа"
  await paint(message)
  expect(host.textContent).toContain("продолжение ответа")
})

it("shows a tool row as soon as the call starts and its result when it lands", async () => {
  const message: any = { id: "live-2", role: "assistant", parts: [{ type: "step-start" }] }
  await paint(message)
  message.parts.push({ type: "tool-Bash", toolCallId: "t1", state: "input-available", input: { command: "ls -la" } })
  await paint(message)
  expect(host.querySelectorAll("[data-tool-row]").length + (host.textContent?.includes("ls -la") ? 1 : 0)).toBeGreaterThan(0)
  const before = host.innerHTML
  message.parts[1].state = "output-available"
  message.parts[1].output = "total 0"
  await paint(message)
  expect(host.innerHTML).not.toBe(before)
})

it("keeps the waiting row while the only part is an invisible bookkeeping tool", async () => {
  const message: any = { id: "live-3", role: "assistant", parts: [{ type: "step-start" }, { type: "tool-BackgroundTask", toolCallId: "b1", state: "output-available", input: {}, output: {} }] }
  await paint(message)
  expect(host.textContent).toMatch(/Думаю|Планирую|Thinking/)
  message.parts.push({ type: "text", text: "Ответ пошёл", state: "streaming" })
  await paint(message)
  expect(host.textContent).toContain("Ответ пошёл")
})
