// @vitest-environment jsdom
/**
 * A background-job note in the transcript (Gora's line, `metadata.gora === "service-job"`) is drawn as one compact row,
 * never as an assistant bubble with copy/fork actions and never as the owner's message.
 */
import { Provider, createStore } from "jotai"
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, expect, it, vi } from "vitest"

vi.mock("../../mentions", () => ({ useFileOpen: () => vi.fn() }))
vi.mock("../../../../lib/trpc", () => ({ trpc: { subagents: { backgroundRuns: { useQuery: () => ({ data: [] }) } } }, trpcUntypedClient: { mutation: vi.fn(), query: vi.fn() } }))
vi.mock("../../ui/git-activity-badges", () => ({ GitActivityBadges: () => null }))
vi.mock("../../../dock/use-dock", () => ({ useDock: () => ({ isShown: () => false, openPanel: vi.fn() }) }))

import { TooltipProvider } from "../../../../components/ui/tooltip"
import { AssistantMessageItem } from "../assistant-message-item"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ""
})

const noteMessage = (status: string, reason?: string) => ({
  id: "service-job:run-1",
  role: "assistant",
  parts: [{ type: "text", text: `[Gora] Background job: Группировка (${status})` }],
  metadata: { gora: "service-job", origin: { kind: "agent", from: "Gora", status: "info" }, serviceJob: { runId: "run-1", kind: "structure.groups", title: "Группировка", status, ...(reason ? { reason } : {}) } },
})

async function render(message: unknown, host = document.body.appendChild(document.createElement("div"))) {
  root ??= createRoot(host)
  await act(async () => {
    root!.render(
      <Provider store={createStore()}>
        <TooltipProvider>
          <AssistantMessageItem message={message as never} isLastMessage={false} isStreaming={false} status="ready" subChatId="sc" chatId="c1" />
        </TooltipProvider>
      </Provider>,
    )
  })
  return host
}

it("draws the note as one row, with no assistant bubble, copy button or raw transcript text", async () => {
  const host = await render(noteMessage("running"))
  expect(host.querySelector("[data-service-job-note]")).not.toBeNull()
  expect(host.textContent).toContain("Фоновая задача:")
  expect(host.textContent).toContain("Группировка")
  expect(host.textContent).not.toContain("[Gora]")
  expect(host.querySelector("[data-message-actions]")).toBeNull()
  expect(host.querySelector("[data-user-bubble]")).toBeNull()
})

it("follows a status change of the stored note (running to failed with its reason)", async () => {
  const host = await render(noteMessage("running"))
  expect(host.textContent).toContain("выполняется")
  await render(noteMessage("failed", "нет токенов"), host)
  expect(host.textContent).toContain("ошибка")
  expect(host.textContent).toContain("нет токенов")
})

it("an ordinary assistant message is still an ordinary turn", async () => {
  const host = await render({ id: "m1", role: "assistant", parts: [{ type: "text", text: "Готово, группы собраны" }] })
  expect(host.querySelector("[data-service-job-note]")).toBeNull()
  expect(host.textContent).toContain("Готово, группы собраны")
})
