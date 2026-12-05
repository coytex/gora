import { expect, it } from "vitest"
import { documentToolResult } from "../../../../renderer/features/diary/tool-result"
import { createTransformer } from "../transform"
import { persistClaudeToolError } from "../tool-errors"
import type { UIMessageChunk } from "../types"

const conflict = {
  error: "REVISION_CONFLICT",
  entryId: "synthetic-entry",
  proposedMarkdown: "# Retained proposal",
}

type ToolErrorChunk = Extract<UIMessageChunk, { type: "tool-output-error" }>

function transformed(content: unknown): ToolErrorChunk {
  const transform = createTransformer()
  Array.from(transform({
    type: "assistant",
    message: {
      content: [{
        type: "tool_use",
        id: "call",
        name: "mcp__gora-life__documents",
        input: { action: "patch", entryId: "synthetic-entry", expectedRevision: 3 },
      }],
    },
  }))
  const chunks = Array.from(transform({
    type: "user",
    message: {
      content: [{ type: "tool_result", tool_use_id: "call", is_error: true, content }],
    },
  }))
  return chunks.find((chunk): chunk is ToolErrorChunk => chunk.type === "tool-output-error")!
}

function toolPart() {
  return {
    type: "tool-mcp__gora-life__documents",
    toolCallId: "call",
    toolName: "mcp__gora-life__documents",
    input: { action: "patch", entryId: "synthetic-entry", expectedRevision: 3 },
    state: "call",
    startedAt: 123,
  }
}

it("preserves MCP error content arrays and their JSON conflict proposal", () => {
  const content = [{ type: "text", text: JSON.stringify(conflict) }]
  const chunk = transformed(content)
  expect(chunk.type).toBe("tool-output-error")
  expect(JSON.parse(chunk.errorText)).toEqual(content)
  expect(chunk.errorText).not.toContain("[object Object]")
})

it("keeps plain and direct JSON errors unchanged", () => {
  expect(transformed("Permission denied").errorText).toBe("Permission denied")
  expect(JSON.parse(transformed(JSON.stringify(conflict)).errorText)).toEqual(conflict)
})

it("persists an error terminal state and enough metadata for restored conflict rendering", () => {
  const parts = [{ type: "text", text: "Other content" }, toolPart()]
  const untouched = structuredClone(parts[0])
  const chunk = transformed([{ type: "text", text: JSON.stringify(conflict) }])
  expect(persistClaudeToolError(parts, chunk)).toBe(true)
  const restored = JSON.parse(JSON.stringify(parts))[1]
  expect(restored).toMatchObject({
    state: "output-error",
    isError: true,
    toolCallId: "call",
    startedAt: 123,
    input: { entryId: "synthetic-entry", expectedRevision: 3 },
  })
  expect(JSON.parse(restored.errorText)[0].text).toBe(JSON.stringify(conflict))
  // The step's duration: when the error arrived is kept next to when it started.
  expect(restored.endedAt).toBeGreaterThan(restored.startedAt)
  expect(restored.output).toEqual(restored.result)
  expect(parts[0]).toEqual(untouched)
  expect(persistClaudeToolError(parts, {
    type: "tool-output-error", toolCallId: "unrelated", errorText: "no",
  })).toBe(false)
})

it("rehydrates the actual persisted MCP array into the renderer's conflict proposal", () => {
  const parts = [toolPart()]
  const chunk = transformed([{ type: "text", text: JSON.stringify(conflict) }])
  persistClaudeToolError(parts, chunk)
  const restored = JSON.parse(JSON.stringify(parts))[0]
  for (const candidate of [restored.output, restored.result, restored.errorText]) {
    expect(documentToolResult(candidate)).toMatchObject(conflict)
  }
})
