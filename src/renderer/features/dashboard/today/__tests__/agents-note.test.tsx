import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

vi.mock("../../../../lib/trpc", () => ({ trpc: {}, trpcClient: {} }))
import { AgentsNote } from "../marginalia"

const now = new Date("2026-10-24T12:00:00Z")
const base = { runId: "r", subChatId: "s", chatId: "c", title: "Разбор логов", provider: "codex", startedAt: now.getTime() - 60_000 }
const ref = { id: "a1", name: "Аналитик", icon: "Bot", color: null }

describe("Today: agent runs", () => {
  it("lists a conversation with an agent under the agent's name, running and finished, not under the hidden «Агенты» project or the engine", () => {
    const html = renderToStaticMarkup(
      <AgentsNote
        agents={[{ ...base, agent: ref }]}
        done={[{ ...base, runId: "d", project: null, status: "completed", finishedAt: now.getTime(), agent: ref }]}
        now={now}
        onOpen={() => {}}
      />,
    )
    expect(html.match(/· Аналитик/g)).toHaveLength(2)
    expect(html).not.toContain("Агенты</span>")
    expect(html).not.toContain("Codex")
  })

  it("a plain task keeps its project (finished) or its engine (running)", () => {
    const html = renderToStaticMarkup(
      <AgentsNote
        agents={[{ ...base, agent: null }]}
        done={[{ ...base, runId: "d", project: "Gora", status: "completed", finishedAt: now.getTime(), agent: null }]}
        now={now}
        onOpen={() => {}}
      />,
    )
    expect(html).toContain("· Gora")
    expect(html).toContain("· Codex")
  })
})
