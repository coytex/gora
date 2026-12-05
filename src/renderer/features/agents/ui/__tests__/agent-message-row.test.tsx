// @vitest-environment jsdom
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, describe, expect, it, vi } from "vitest"

vi.mock("../../../../components/chat-markdown-renderer", () => ({
  ChatMarkdownRenderer: ({ content }: { content: string }) => <div data-testid="markdown">{content}</div>,
}))

import { AgentMessageRow } from "../agent-message-row"
import { describeAgentMessage } from "../../../../../shared/agent-origin"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const text = `[Task update] "T11 crawler" (t11, claude-code/sonnet) is done.\nReport (done): Собрал 40 страниц.\nFiles changed: a.ts`

let root: Root | null = null
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ""
})

async function render(body = text, metadata?: unknown) {
  const info = describeAgentMessage({ role: "user", metadata }, body)!
  root = createRoot(document.body.appendChild(document.createElement("div")))
  await act(async () => root!.render(<AgentMessageRow messageId="m1" info={info} text={body} />))
}

describe("AgentMessageRow", () => {
  it("is one collapsed row: sender, one-line summary and status, no full text", async () => {
    await render()
    const row = document.querySelector("[data-agent-message]")!
    expect(row.textContent).toContain("T11 crawler")
    expect(row.textContent).toContain("Собрал 40 страниц.")
    expect(row.querySelector('[data-agent-status="done"]')).not.toBeNull()
    expect(document.querySelector("[data-testid=markdown]")).toBeNull()
    expect(row.textContent).not.toContain("Files changed")
  })

  it("opens the full text as markdown on click and closes again", async () => {
    await render()
    const button = document.querySelector("button")!
    await act(async () => button.click())
    expect(document.querySelector("[data-testid=markdown]")?.textContent).toBe(text)
    expect(button.getAttribute("aria-expanded")).toBe("true")
    await act(async () => button.click())
    expect(document.querySelector("[data-testid=markdown]")).toBeNull()
  })

  it("names a message by the marker even when its text has no known prefix", async () => {
    await render("Проверь тесты.", { origin: { kind: "agent", from: "main chat", status: "needs_input" } })
    const row = document.querySelector("[data-agent-message]")!
    expect(row.textContent).toContain("Главный чат")
    expect(row.querySelector('[data-agent-status="needs_input"]')).not.toBeNull()
  })

  it("merged updates are one row with a count", async () => {
    const merged = `[Task update] 2 task updates:\n\n"A" (a1, x) is done.\n\n"B" (b1, x) is failed.`
    await render(merged)
    const row = document.querySelector("[data-agent-message]")!
    expect(row.textContent).toContain("2 обновления")
    expect(row.querySelector('[data-agent-status="failed"]')).not.toBeNull()
  })
})
