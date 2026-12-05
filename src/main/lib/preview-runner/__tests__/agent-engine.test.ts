import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { MockLanguageModelV3 } from "ai/test"
import { afterEach, describe, expect, it } from "vitest"
import { aiSdkAgent, previewAgentPrompt } from "../agent-engines"
import { createPreviewAgentTools, PREVIEW_AGENT_SYSTEM, type PreviewToolHost } from "../agent-tools"

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } }
let root = ""
afterEach(() => root && rmSync(root, { recursive: true, force: true }))

function host(calls: unknown[]): PreviewToolHost {
  return {
    start: async (raw) => (calls.push(raw), { status: "running", port: 5301 }),
    stop: async () => ({ status: "stopped" }),
    status: () => ({ phase: "idle" }),
    logs: () => [],
  }
}

describe("the AI SDK tool loop (a local OpenAI-compatible model)", () => {
  it("runs the model's tool calls through the preview tools and returns its last text", async () => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "gora-agent-")))
    writeFileSync(join(root, "README.md"), "run: npm run dev")
    let step = 0
    const model = new MockLanguageModelV3({
      doGenerate: async () => {
        step += 1
        if (step === 1) {
          return { content: [{ type: "tool-call", toolCallId: "1", toolName: "read_file", input: JSON.stringify({ path: "README.md" }) }], finishReason: { unified: "tool-calls", raw: undefined }, usage, warnings: [] }
        }
        if (step === 2) {
          return { content: [{ type: "tool-call", toolCallId: "2", toolName: "preview", input: JSON.stringify({ action: "start", command: ["npm", "run", "dev"], env: ["PORT"] }) }], finishReason: { unified: "tool-calls", raw: undefined }, usage, warnings: [] }
        }
        return { content: [{ type: "text", text: "<think>hm</think>Started it." }], finishReason: { unified: "stop", raw: undefined }, usage, warnings: [] }
      },
    })
    const calls: unknown[] = []
    const tools = createPreviewAgentTools(root, host(calls))
    const text = await aiSdkAgent(model)({ system: PREVIEW_AGENT_SYSTEM, prompt: previewAgentPrompt({ projectName: "x" }), tools, signal: new AbortController().signal })
    expect(text).toBe("Started it.")
    expect(calls).toEqual([{ version: 1, command: ["npm", "run", "dev"], env: ["PORT"] }])
    // the model was offered exactly the five tools
    const offered = model.doGenerateCalls[0]!.tools?.map((tool) => tool.name).sort()
    expect(offered).toEqual(["list_files", "preview", "read_file", "search_files", "write_file"])
  })

  it("names the failure and the log in the prompt after a failed start", () => {
    const prompt = previewAgentPrompt({ projectName: "Shop", failure: "exit 1", log: ["line a", "line b"] })
    expect(prompt).toContain("Shop")
    expect(prompt).toContain("The automatic start failed: exit 1")
    expect(prompt).toContain("line b")
  })

  it("puts the run guide into the prompt as data, or says there is none", () => {
    const withGuide = previewAgentPrompt({ projectName: "Shop", runGuide: { content: "Services: api, web", truncated: true } })
    expect(withGuide).toContain("<run-guide>\nServices: api, web\n</run-guide>")
    expect(withGuide).toContain("read_file .gora/RUN.md for the rest")
    expect(previewAgentPrompt({ projectName: "Shop" })).toContain("no .gora/RUN.md yet")
  })
})
