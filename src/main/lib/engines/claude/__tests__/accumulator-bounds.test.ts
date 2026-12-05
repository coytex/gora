/**
 * What a Claude turn keeps in memory is bounded: a huge tool output is cut (and spilled to a file) as it arrives, and
 * a runaway answer stops growing the transcript copy. The viewer still receives every chunk whole.
 */
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { createTransformer } from "../../../claude/transform"
import type { UIMessageChunk } from "../../../claude/types"
import { ACCUMULATED_TEXT_CAP_BYTES, ACCUMULATED_TEXT_MARKER } from "../../../runs/run-memory"
import { createClaudeAccumulator, streamClaudeTurn, type ClaudeStreamInput } from "../stream"

const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }
let profileRoot = ""

beforeAll(async () => {
  profileRoot = mkdtempSync(join(tmpdir(), "gora-claude-bounds-"))
  const { installRuntime } = await import("../../../../runtime")
  const { createTestRuntime } = await import("../../../../runtime/testing")
  installRuntime(createTestRuntime({ profileRoot }))
})
afterAll(() => rmSync(profileRoot, { recursive: true, force: true }))

const init = { type: "system", subtype: "init", session_id: "s1", model: "claude-test", tools: [], mcp_servers: [] }
const result = { type: "result", subtype: "success", session_id: "s1", usage: { input_tokens: 1, output_tokens: 1 } }

async function run(messages: any[]) {
  const controller = new AbortController()
  const chunks: UIMessageChunk[] = []
  const state = createClaudeAccumulator()
  const queue = [...messages]
  const stream: any = { next: async () => queue.length ? { done: false, value: queue.shift() } : { done: true, value: undefined }, return: async () => ({ done: true, value: undefined }), stopTask: async () => {}, [Symbol.asyncIterator]: () => stream }
  const input: ClaudeStreamInput = {
    query: (() => stream) as never,
    queryOptions: { prompt: "go", options: {} },
    transform: createTransformer({}),
    run: { runId: "run-b", subChatId: "sub-b", chatId: "chat", abortController: controller, signal: controller.signal, sink: { closed: false }, userMessage: null, isAuthoritative: () => true } as never,
    emit: (chunk) => { chunks.push(chunk); return true },
    state, input: { subChatId: "sub-b", chatId: "chat", cwd: "/tmp/project", mode: "agent" },
    historyEnabled: false, stderrLines: [], isApiKeyAuthMode: false, onSessionNotFound: () => {}, log,
  }
  await streamClaudeTurn(input)
  return { chunks, state }
}

describe("Claude turn accumulation is bounded", () => {
  it("cuts a 6 MB tool output in the accumulated part while the viewer gets it whole", async () => {
    const big = `HEAD${"m".repeat(6 * 1024 * 1024)}TAIL`
    const { chunks, state } = await run([
      init,
      { type: "assistant", uuid: "a1", message: { model: "claude-test", content: [{ type: "tool_use", id: "toolu_1", name: "Read", input: { file_path: "/big.txt" } }] } },
      { type: "user", uuid: "u1", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: big }] } },
      result,
    ])
    const delivered = chunks.find((chunk) => chunk.type === "tool-output-available") as any
    expect(JSON.stringify(delivered.output).length).toBeGreaterThan(6 * 1024 * 1024)
    const part = state.parts.find((candidate) => candidate.toolCallId === "toolu_1")
    expect(part).toBeTruthy()
    expect(part.truncated).toBe(true)
    expect(JSON.stringify(part.output).length).toBeLessThan(80_000)
    expect(JSON.stringify(part.output)).toContain("HEAD")
  })

  it("stops growing the answer copy at the cap (a 40 MB runaway answer)", async () => {
    const huge = "word ".repeat(8 * 1024 * 1024)
    const { chunks, state } = await run([
      init,
      { type: "assistant", uuid: "a2", message: { model: "claude-test", content: [{ type: "text", text: huge }] } },
      result,
    ])
    expect(chunks.some((chunk) => chunk.type === "text-delta")).toBe(true)
    const text = state.parts.filter((part) => part.type === "text").map((part) => part.text as string).join("")
    expect(text.length).toBeLessThanOrEqual(ACCUMULATED_TEXT_CAP_BYTES / 2 + ACCUMULATED_TEXT_MARKER.length)
    expect(text.endsWith(ACCUMULATED_TEXT_MARKER)).toBe(true)
  })
})
