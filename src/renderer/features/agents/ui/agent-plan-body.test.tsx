// @vitest-environment jsdom
import { Provider, createStore } from "jotai"
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { TooltipProvider } from "../../../components/ui/tooltip"

let query: { data?: string; isLoading?: boolean; error?: { message: string } | null } = {}
const refetch = vi.fn()
vi.mock("../../../lib/trpc", () => ({
  trpc: { files: { readFile: { useQuery: () => ({ data: undefined, isLoading: false, error: null, ...query, refetch }) } } },
}))
vi.mock("../../../components/chat-markdown-renderer", () => ({
  ChatMarkdownRenderer: ({ content }: { content: string }) => <div data-testid="markdown">{content}</div>,
}))
vi.mock("./message-action-buttons", () => ({ CopyButton: () => <button type="button">copy</button> }))

import { AgentPlanBody } from "./agent-plan-body"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
beforeEach(() => {
  query = {}
  refetch.mockReset()
  localStorage.clear()
})
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ""
})

async function render(props: Partial<React.ComponentProps<typeof AgentPlanBody>> = {}, store = createStore()) {
  root = createRoot(document.body.appendChild(document.createElement("div")))
  await act(async () =>
    root!.render(
      <Provider store={store}>
        <TooltipProvider>
          <AgentPlanBody chatId="sc-1" planPath="/p/plan.md" {...props} />
        </TooltipProvider>
      </Provider>,
    ),
  )
}
const text = () => document.body.textContent ?? ""
const build = () => Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find((b) => b.textContent?.startsWith("Собрать по плану"))

describe("AgentPlanBody", () => {
  it("shows the plan's title and the document", async () => {
    query = { data: "# Каркас дока\n\nТекст плана" }
    await render()
    expect(text()).toContain("Каркас дока")
    expect(document.querySelector('[data-testid="markdown"]')?.textContent).toContain("Текст плана")
  })

  it("switches to the markdown source and back", async () => {
    query = { data: "# T\n\nbody" }
    await render()
    await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="Показать исходный markdown"]')!.click())
    expect(document.querySelector("pre")?.textContent).toBe("# T\n\nbody")
    expect(document.querySelector('[data-testid="markdown"]')).toBeNull()
    await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="Показать оформленным"]')!.click())
    expect(document.querySelector('[data-testid="markdown"]')).not.toBeNull()
  })

  it("«Собрать по плану» is offered in plan mode and calls the handler", async () => {
    query = { data: "# T" }
    const onBuildPlan = vi.fn()
    await render({ mode: "plan", onBuildPlan })
    await act(async () => build()!.click())
    expect(onBuildPlan).toHaveBeenCalledTimes(1)
  })

  it("is not offered in agent mode or without a handler", async () => {
    query = { data: "# T" }
    await render({ mode: "agent", onBuildPlan: vi.fn() })
    expect(build()).toBeUndefined()
    await act(async () => root?.unmount())
    root = null
    document.body.innerHTML = ""
    await render({ mode: "plan" })
    expect(build()).toBeUndefined()
  })

  it("says the sub-chat has no plan yet", async () => {
    await render({ planPath: null })
    expect(text()).toContain("пока нет плана")
  })

  it("says when the plan could not be read", async () => {
    query = { error: { message: "ENOENT" } }
    await render()
    expect(text()).toContain("Не удалось загрузить план")
    expect(text()).toContain("ENOENT")
  })

  it("refetches when the trigger changes", async () => {
    query = { data: "# T" }
    await render({ refetchTrigger: 5 })
    expect(refetch).toHaveBeenCalled()
  })

  it("has no close button or display modes: the dock owns closing", async () => {
    query = { data: "# T" }
    await render()
    expect(document.querySelector('button[aria-label="Закрыть план"]')).toBeNull()
  })
})
