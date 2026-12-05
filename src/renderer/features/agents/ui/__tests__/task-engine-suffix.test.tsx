import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

const f = vi.hoisted(() => ({ runs: [] as any[] }))
vi.mock("../../../../lib/trpc", () => ({ trpc: { subagents: { taskRuns: { useQuery: () => ({ data: f.runs }) } } } }))
vi.mock("../../stores/sub-chat-store", () => ({ useAgentSubChatStore: (select: (state: unknown) => unknown) => select({ chatId: "chat", activeSubChatId: "sub" }) }))
import { TaskEngineSuffix } from "../task-engine-suffix"

const run = (patch: object) => ({ runId: "r", taskKey: "k", provider: "claude-code", model: "claude-sonnet-5-5", effort: null, startedAt: 100, ...patch })
const render = () => renderToStaticMarkup(<TaskEngineSuffix taskKey="k" startedAt={100} pending={false} />)

describe("engine label of a Task row", () => {
  it("shows the model the engine reported, and says on hover what was asked when it differs", () => {
    f.runs = [run({ askedModel: "claude-opus-5-5" })]
    const html = render()
    expect(html).toContain("Sonnet")
    expect(html).not.toContain(">Opus")
    expect(html).toContain("запрашивали claude-opus-5-5")
  })

  it("a run that ran as asked carries no «asked» note; a moved one keeps its reason", () => {
    f.runs = [run({})]
    expect(render()).not.toContain("запрашивали")
    f.runs = [run({ askedModel: "claude-opus-5-5", moved: "Codex is at its limit" })]
    const html = render()
    expect(html).toContain("Codex is at its limit")
    expect(html).toContain("запрашивали claude-opus-5-5")
    expect(html).toContain("перенесено")
  })
})
