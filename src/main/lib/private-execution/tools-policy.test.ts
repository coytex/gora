import { describe, expect, it, vi } from "vitest"
import { configurePrivateExecutionTools, executePrivateTaskTool } from "./tools"

const policy = { revision: 1, updatedAt: 0, allow: null, forbid: [{ provider: "codex" }], priorities: [], onLimit: "next-priority", ceiling: { maxTier: "standard" }, subagentTypes: {}, revisionKey: "1:0" }
vi.mock("../subagents/routing-store", () => ({
  getEffectiveRoutingPolicy: () => policy,
  projectIdOfChat: () => "p1",
  readProfileOverrides: () => null,
}))

describe("private_file_task and the owner's routing policy", () => {
  const start = vi.fn(async () => ({ state: "waiting" }))
  configurePrivateExecutionTools(() => ({ startFromAgent: start }) as never)
  const call = (providerId: string, modelId: string) =>
    executePrivateTaskTool({ idempotencyKey: "k", providerId, modelId, instruction: "summarise" }, { parent: { runId: "r", chatId: "c", subChatId: "s" } } as never)

  it("refuses a forbidden engine and one above the tier ceiling, and starts nothing", async () => {
    expect(await call("codex", "gpt-6")).toMatchObject({ available: false, reason: "ROUTING_POLICY", message: expect.stringMatching(/forbidden list/) })
    expect(await call("claude-code", "opus")).toMatchObject({ available: false, reason: "ROUTING_POLICY", message: expect.stringMatching(/ceiling is "standard"/) })
    expect(start).not.toHaveBeenCalled()
  })

  it("lets an allowed engine through to the service", async () => {
    expect(await call("claude-code", "sonnet")).toEqual({ state: "waiting" })
    expect(start).toHaveBeenCalledTimes(1)
  })
})
