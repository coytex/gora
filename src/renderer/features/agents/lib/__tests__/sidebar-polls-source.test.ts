import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

const renderer = join(__dirname, "../../../..")
const callers = [
  "features/sidebar/agents-sidebar.tsx",
  "features/sidebar/agents-subchats-sidebar.tsx",
  "features/agents/ui/sub-chat-selector.tsx",
  "features/kanban/kanban-view.tsx",
]

describe("the sidebar's two heavy reads have no timer", () => {
  for (const file of callers) {
    it(`${file}: getFileStats / getPendingPlanApprovals do not poll`, () => {
      const source = readFileSync(join(renderer, file), "utf8")
      const calls = [...source.matchAll(/trpc\.chats\.(getFileStats|getPendingPlanApprovals)\.useQuery\(([\s\S]*?)\n\s*\)/g)]
      expect(calls.length).toBeGreaterThan(0)
      for (const call of calls) expect(call[2]).not.toContain("refetchInterval")
    })
  }
})

describe("kanban activity poll", () => {
  it("stops only for a missing procedure, not for any error", () => {
    const source = readFileSync(join(renderer, "features/kanban/kanban-view.tsx"), "utf8")
    expect(source).toContain('query.state.status === "error" && isMissingProcedureError(query.state.error) ? false : 10_000')
  })
})
