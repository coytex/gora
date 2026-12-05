import { describe, expect, it } from "vitest"
import {
  normalizeCodexStreamChunk,
  normalizeCodexToolPart,
} from "../codex-tool-normalizer"

const proxyToolName = "acp.acp_provider_agent_dynamic_tool"

describe("Codex execution tool normalization", () => {
  it.each([
    '"tail -12 docs/receipts/final.log"',
    "python3 -E -B tools/run_local.py final -- ./gradlew :app:testDebugUnitTest",
    '"python3 -E -B - <<\'PY\'\nprint(\"complete\")\nPY"',
  ])("recovers persisted execution semantics for title %s", (title) => {
    const output = { stdout: "complete", exit_code: 0 }
    const part = {
      type: `tool-${title}`,
      toolCallId: "exec-persisted",
      state: "output-available",
      input: { command: "tail -12 docs/receipts/final.log", cwd: "/project" },
      output,
      providerMetadata: { trace: "kept" },
    }

    const normalized = normalizeCodexToolPart(part) as typeof part

    expect(normalized).toEqual({ ...part, type: "tool-Bash", result: output })
    expect(normalized.output).toBe(output)
    expect(normalizeCodexToolPart(normalized)).toBe(normalized)
  })

  it("recovers execution from the ACP proxy input without using its display title", () => {
    const part = {
      type: `tool-${proxyToolName}`,
      toolCallId: "exec-proxy",
      state: "input-available",
      input: {
        toolName: '"display title"',
        args: { command: ["/bin/zsh", "-lc", "printf complete"], cwd: "/project" },
      },
    }

    const normalized = normalizeCodexToolPart(part) as Record<string, any>

    expect(normalized).toEqual({
      ...part,
      type: "tool-Bash",
      input: { command: "printf complete", cwd: "/project" },
    })
    expect(normalizeCodexToolPart(normalized)).toBe(normalized)
  })

  it.each([false, true])("recovers an available stream execution with proxy=%s", (proxy) => {
    const chunk = {
      type: "tool-input-available",
      toolCallId: "exec-stream",
      toolName: proxy ? proxyToolName : '"tail -12 final.log"',
      input: proxy
        ? { toolName: '"tail -12 final.log"', args: { command: "tail -12 final.log", cwd: "/project" } }
        : { command: "tail -12 final.log", cwd: "/project" },
      providerExecuted: true,
    }

    const normalized = normalizeCodexStreamChunk(chunk)

    expect(normalized).toEqual({
      ...chunk,
      toolName: "Bash",
      input: { command: "tail -12 final.log", cwd: "/project" },
    })
    expect(normalizeCodexStreamChunk(normalized)).toBe(normalized)
  })

  it("leaves title-only input-start unchanged until semantic input arrives", () => {
    const chunk = {
      type: "tool-input-start",
      toolCallId: "exec-late-input",
      toolName: '"tail -12 final.log"',
    }

    expect(normalizeCodexStreamChunk(chunk)).toBe(chunk)
  })

  it("keeps explicit Read semantics ahead of the execution payload", () => {
    const part = {
      type: "tool-Read README.md",
      toolCallId: "read-file",
      state: "call",
      input: { command: "cat README.md", cwd: "/project" },
    }

    expect(normalizeCodexToolPart(part)).toEqual({
      ...part,
      type: "tool-Read",
      input: { command: "cat README.md", cwd: "/project", file_path: "README.md" },
    })
  })

  it("keeps a recognized proxy Read title ahead of the execution payload in streams", () => {
    const chunk = {
      type: "tool-input-available",
      toolCallId: "read-stream",
      toolName: proxyToolName,
      input: { toolName: "Read README.md", args: { command: "cat README.md", cwd: "/project" } },
    }

    expect(normalizeCodexStreamChunk(chunk)).toEqual({
      ...chunk,
      toolName: "Read",
      title: "README.md",
      input: { command: "cat README.md", cwd: "/project", file_path: "README.md" },
    })
  })

  it("keeps an already canonical named tool ahead of the execution payload", () => {
    const part = {
      type: "tool-WebFetch",
      state: "call",
      input: { command: "external operation", cwd: "/project", url: "https://example.test" },
    }
    const chunk = {
      type: "tool-input-available",
      toolName: "WebFetch",
      input: part.input,
    }

    expect(normalizeCodexToolPart(part)).toBe(part)
    expect(normalizeCodexStreamChunk(chunk)).toBe(chunk)
  })

  it("keeps a recognized MCP descriptor ahead of the execution payload", () => {
    const part = {
      type: "tool-Tool: runner/run",
      toolCallId: "mcp-native",
      state: "call",
      input: { command: "external operation", cwd: "/project", arguments: { action: "run" } },
    }

    expect(normalizeCodexToolPart(part)).toEqual({
      ...part,
      type: "tool-mcp__runner__run",
      input: { action: "run" },
    })
  })

  it.each(["mcp__runner__run", "MCP: tool"])("does not classify explicit MCP name %s as shell execution", (toolName) => {
    const part = {
      type: `tool-${toolName}`,
      toolCallId: "mcp-command-argument",
      state: "call",
      input: { command: "external operation", cwd: "/project" },
    }
    const chunk = {
      type: "tool-input-available",
      toolName,
      toolCallId: part.toolCallId,
      input: part.input,
    }

    expect(normalizeCodexToolPart(part)).toBe(part)
    expect(normalizeCodexStreamChunk(chunk)).toBe(chunk)
  })

  it.each([
    {},
    { command: "tail -12 final.log" },
    { command: "tail -12 final.log", cwd: null },
    { command: "", cwd: "/project" },
    { command: "   ", cwd: "/project" },
    { command: [], cwd: "/project" },
    { command: ["/bin/zsh", null, "tail final.log"], cwd: "/project" },
    { command: ["/bin/zsh", "-lc", ""], cwd: "/project" },
  ])("does not guess shell execution without valid structured input %j", (input) => {
    const part = { type: 'tool-"tail -12 final.log"', state: "call", input }
    const chunk = { type: "tool-input-available", toolName: '"tail -12 final.log"', input }

    expect(normalizeCodexToolPart(part)).toBe(part)
    expect(normalizeCodexStreamChunk(chunk)).toBe(chunk)
  })
})
