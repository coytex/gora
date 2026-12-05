import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it, vi } from "vitest"

vi.mock("../../db", () => ({ chats: {}, projects: {}, subChats: {}, getDatabase: () => ({}) }))
vi.mock("ai", () => ({ tool: (definition: any) => definition }))
vi.mock("../git", () => ({ applyIntegration: vi.fn(), previewIntegration: vi.fn() }))
vi.mock("../../runs/registry", () => ({ getRunRegistry: () => ({ activeForSubChat: () => null }) }))
vi.mock("../../models/config", () => ({ resolvePurpose: vi.fn(async () => null) }))
vi.mock("../../subagents/catalog", () => ({ getSubagentCatalog: vi.fn(async () => ({ providers: [] })) }))
vi.mock("../repository", () => ({}))
vi.mock("../attention-marks", () => ({ isTaskCancelledByAgent: () => false, markTaskCancelledByAgent: vi.fn() }))
vi.mock("../runner", () => ({ projectTaskRunner: {} }))
vi.mock("../execution-view", () => ({ getTaskExecutionView: (t: any) => t, getTaskExecutionViews: (t: any[]) => t }))

import { claudeTurnDisallowedTools } from "../../subagents/managed-tools"
import { PROJECT_TASKS_DESCRIPTION } from "../tools"

const root = join(__dirname, "../../../../..")
const read = (path: string) => readFileSync(join(root, path), "utf8")

describe("the agent only claims a task started after the tool result confirms it", () => {
  it("tells the orchestrator to wait for the id and status, to say nothing started on an error, and not to use Workflow for long work", () => {
    expect(PROJECT_TASKS_DESCRIPTION).toContain("only after the result shows ok and the task id and status")
    expect(PROJECT_TASKS_DESCRIPTION).toContain("nothing started")
    expect(PROJECT_TASKS_DESCRIPTION).toContain("Workflow")
    // Background Bash (dev servers, watchers) stays allowed; it is only described truthfully.
    expect(PROJECT_TASKS_DESCRIPTION).not.toContain("run_in_background")
    expect(PROJECT_TASKS_DESCRIPTION).toContain("uncertain")
  })

  it("project chat and task turns disable Workflow; other chats keep it", () => {
    const adapter = read("src/main/lib/engines/claude/adapter.ts")
    expect(adapter).toContain("disallowedTools: claudeTurnDisallowedTools(getProjectToolRole(input.chatId))")
    expect(adapter).toContain("claudeTurnDisallowedTools(input.managedParent ? getProjectToolRole(input.managedParent.chatId) : null)")
    expect(claudeTurnDisallowedTools("orchestrator")).toEqual(["Task", "Agent", "Workflow"])
    expect(claudeTurnDisallowedTools("task")).toEqual(["Task", "Agent", "Workflow"])
    expect(claudeTurnDisallowedTools(null)).toEqual(["Task", "Agent"])
  })
})

describe("the list follows the tool call without polling, also after a reconnect", () => {
  const hooks = read("src/renderer/features/project-orchestrator/hooks.ts")
  const runner = read("src/main/lib/project-orchestrator/runner.ts")

  it("a tasks-changed event refreshes tasksSummary after one debounce window", () => {
    expect(hooks).toContain('event.type === "tasks-changed"')
    expect(hooks).toContain("projectOrchestrator.tasksSummary.invalidate({ chatId })")
    expect(hooks).toContain("EVENT_INVALIDATE_DEBOUNCE_MS = 250")
  })

  it("a reconnected subscription refetches the summaries once, because events were missed while it was down", () => {
    const afterLive = hooks.slice(hooks.indexOf("const live = subscription.status"))
    expect(afterLive).toContain("projectOrchestrator.tasksSummary.invalidate()")
    expect(afterLive).toContain("setOrchestratorEventsLive(live)")
  })

  it("the runner announces a task when it is queued and again when it starts", () => {
    expect((runner.match(/emitTasksChanged\(/g) ?? []).length).toBeGreaterThanOrEqual(3)
  })
})
