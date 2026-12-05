// @vitest-environment jsdom
/**
 * A finished turn that has no answer text still folds its steps into one «N шагов» line, repeated
 * «Размышление» blocks read as one, and a Gora tool row carries no raw arguments.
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
import { AssistantMessageItem, mergeFinishedThinking, segmentFinishedTurn } from "../assistant-message-item"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
let host: HTMLDivElement
beforeEach(() => {
  host = document.createElement("div")
  document.body.appendChild(host)
})
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ""
})

const thought = (id: string, text: string, state = "done") => ({ type: "reasoning", id, text, state })
const goraCall = (id: string, action: string) => ({
  type: "tool-mcp__gora-life__project_tasks",
  toolCallId: id,
  state: "output-available",
  input: { action, taskIds: ["mwmzaguc30csf1n9"], dryRun: true },
  output: { ok: true },
})
const text = (value: string) => ({ type: "text", text: value })

async function render(parts: any[], { live = false, id = "m1" } = {}) {
  root = createRoot(host)
  await act(async () => {
    root!.render(
      <Provider store={createStore()}>
        <TooltipProvider>
          <AssistantMessageItem
            message={{ id, role: "assistant", parts }}
            isLastMessage={live}
            isStreaming={live}
            status={live ? "streaming" : "ready"}
            subChatId={`sc-${id}`}
            chatId="c1"
          />
        </TooltipProvider>
      </Provider>,
    )
  })
}

it("folds a turn of only steps into one line, with no raw arguments on screen", async () => {
  await render([thought("a", "Смотрю задачу"), goraCall("t1", "get"), thought("b", "Проверяю"), goraCall("t2", "integrate")], { id: "only-steps" })
  expect(host.querySelector("[data-collapsible-steps]")?.textContent).toContain("4 шага")
  expect(host.querySelectorAll("[data-tool-row]")).toHaveLength(0)
  expect(host.textContent).not.toContain("taskIds")
  expect(host.textContent).not.toContain("project_tasks")
})

it("opens the folded line on a click and shows rows without raw arguments", async () => {
  await render([goraCall("t1", "get"), goraCall("t2", "integrate")], { id: "open-steps" })
  await act(async () => (host.querySelector("[data-collapsible-steps] > div") as HTMLElement).click())
  const rows = host.querySelectorAll("[data-tool-row]")
  expect(rows).toHaveLength(2)
  expect(rows[0]!.textContent).toContain("Задачи проекта")
  expect(host.textContent).not.toContain("taskIds")
  expect(host.textContent).not.toContain("dryRun")
})

it("folds the run of steps between two texts, keeping both texts visible", async () => {
  await render([text("Начинаю"), goraCall("t1", "get"), goraCall("t2", "get"), text("")], { id: "between" })
  expect(host.textContent).toContain("Начинаю")
  expect(host.querySelector("[data-collapsible-steps]")?.textContent).toContain("2 шага")
})

it("leaves a single step as the row it is", async () => {
  await render([goraCall("t1", "get")], { id: "single" })
  expect(host.querySelector("[data-collapsible-steps]")).toBeNull()
  expect(host.querySelectorAll("[data-tool-row]")).toHaveLength(1)
})

it("never folds a question that waits for an answer", () => {
  const question = { type: "tool-AskUserQuestion", toolCallId: "q1", state: "input-available", input: { questions: [] } }
  const segments = segmentFinishedTurn([goraCall("t1", "get"), goraCall("t2", "get"), question], () => true)
  expect(segments).toHaveLength(1)
  expect(segments[0]!.fold).toBe(false)
})

it("repeated finished «Размышление» blocks of a live turn read as one", async () => {
  await render([thought("a", "Первая мысль"), goraCall("t1", "get"), thought("b", "Вторая мысль"), goraCall("t2", "get")], { live: true, id: "live" })
  const labels = host.textContent!.split("Размышление").length - 1
  expect(labels).toBe(1)
})

it("mergeFinishedThinking joins the finished blocks and leaves a streaming one alone", () => {
  const parts = [thought("a", "Один"), thought("b", "Два"), thought("c", "Три", "streaming")]
  const merged = mergeFinishedThinking(parts)!
  expect(merged.first).toBe(parts[0])
  expect(merged.text).toBe("Один\n\nДва")
  expect(mergeFinishedThinking([thought("a", "Один"), thought("c", "Три", "streaming")])).toBeNull()
})

it("the copy / speak / more icons under an answer show on hover, not all the time", async () => {
  await render([text("Готово")], { id: "actions" })
  const actions = host.querySelector("[data-message-actions]")!
  expect(actions.className).toContain("opacity-0")
  expect(actions.className).toContain("group-hover/message:opacity-100")
  expect(actions.className).toContain("focus-within:opacity-100")
})
