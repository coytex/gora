import { describe, expect, it } from "vitest"
import { findStudioPendingApproval, toolResultObjects } from "../agent-toolsets"

const answer = { ok: true, pendingApproval: true, requestId: "cb3ac8b6", note: "wait for the owner" }
const json = JSON.stringify(answer, null, 2)

describe("findStudioPendingApproval", () => {
  it("reads the answer from every engine's wrapping", () => {
    const shapes: Array<[string, unknown]> = [
      ["plain object (Claude in-process)", answer],
      ["JSON string (ACP)", json],
      ["MCP content (OpenAI-compatible)", { content: [{ type: "text", text: json }] }],
      ["MCP content, the JSON is not the first text", { content: [{ type: "text", text: "Request stored." }, { type: "text", text: json }] }],
      ["MCP content, one JSON split over two texts", { content: [{ type: "text", text: json.slice(0, 20) }, { type: "text", text: json.slice(20) }] }],
      ["bare content array", [{ type: "text", text: json }]],
      ["a single text block", { type: "text", text: json }],
      ["AI SDK json output", { type: "json", value: answer }],
      ["AI SDK value holding MCP content", { type: "content", value: [{ type: "text", text: json }] }],
      ["value only", { value: answer }],
      ["value as JSON text", { type: "text", value: json }],
      ["structuredContent", { content: [{ type: "text", text: "see structured" }], structuredContent: answer }],
      ["nested under output", { output: answer }],
      ["nested under output as MCP content", { output: { content: [{ type: "text", text: json }] } }],
      ["nested under result as MCP content", { result: { content: [{ type: "text", text: json }] } }],
      ["nested under output as a JSON string", { output: json }],
    ]
    for (const [name, shape] of shapes) expect(findStudioPendingApproval(shape), name).toEqual(answer)
  })

  it("is null for anything that is not a pending approval", () => {
    const others: unknown[] = [
      null, undefined, "", "plain text", "{not json", 7, true, [], {},
      { ok: true },
      { pendingApproval: true },
      { pendingApproval: true, requestId: "" },
      { pendingApproval: false, requestId: "r" },
      { pendingApproval: "true", requestId: "r" },
      { content: [{ type: "text", text: "The video is ready" }] },
      { content: [{ type: "text", text: JSON.stringify({ ok: true, generationId: "g1" }) }] },
      { content: [{ type: "image", data: "…" }] },
    ]
    for (const other of others) expect(findStudioPendingApproval(other), JSON.stringify(other)).toBeNull()
  })

  it("stops at a bounded depth and survives a cycle", () => {
    let deep: unknown = answer
    for (let level = 0; level < 12; level += 1) deep = { output: deep }
    expect(findStudioPendingApproval(deep)).toBeNull()
    const loop: Record<string, unknown> = {}
    loop.output = loop
    expect(findStudioPendingApproval(loop)).toBeNull()
  })

  it("lists the outermost object first", () => {
    expect(toolResultObjects({ output: answer })[0]).toEqual({ output: answer })
    expect(toolResultObjects(json)).toEqual([answer])
  })
})
