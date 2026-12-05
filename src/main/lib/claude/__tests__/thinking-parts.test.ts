import { expect, it } from "vitest"
import { createTransformer } from "../transform"
import type { UIMessageChunk } from "../types"

// Recorded shape of the SDK's SDKPartialAssistantMessage (stream_event) and SDKAssistantMessage sequences.
const ev = (event: unknown, parent: string | null = null) => ({ type: "stream_event", event, parent_tool_use_id: parent })
const init = (mcp: string[] = ["connected"]) => ({
  type: "system",
  subtype: "init",
  mcp_servers: mcp.map((status, i) => ({ name: `s${i}`, status })),
  tools: [],
  plugins: [],
  skills: [],
})
const blockStart = (index: number, content_block: Record<string, unknown>) => ev({ type: "content_block_start", index, content_block })
const delta = (index: number, d: Record<string, unknown>) => ev({ type: "content_block_delta", index, delta: d })
const stop = (index: number) => ev({ type: "content_block_stop", index })
const thinking = (index: number, parts: string[]) => [
  blockStart(index, { type: "thinking", thinking: "" }),
  ...parts.map((thinking) => delta(index, { type: "thinking_delta", thinking })),
  delta(index, { type: "signature_delta", signature: "sig-abc" }),
  stop(index),
]
const text = (index: number, parts: string[]) => [
  blockStart(index, { type: "text", text: "" }),
  ...parts.map((t) => delta(index, { type: "text_delta", text: t })),
  stop(index),
]
const toolUse = (index: number, id: string, name: string) => [
  blockStart(index, { type: "tool_use", id, name, input: {} }),
  delta(index, { type: "input_json_delta", partial_json: '{"a":' }),
  delta(index, { type: "input_json_delta", partial_json: "1}" }),
  stop(index),
]
const result = { type: "result", subtype: "success", session_id: "s1", usage: {} }

function run(messages: unknown[]): UIMessageChunk[] {
  const transform = createTransformer()
  return messages.flatMap((m) => Array.from(transform(m)))
}
const types = (chunks: UIMessageChunk[]) => chunks.map((c) => c.type)

it("a streamed thinking block, then a tool call, then text: reasoning parts close before tools and text open", () => {
  const chunks = run([
    init(),
    ev({ type: "message_start" }),
    ...thinking(0, ["Plan", " it"]),
    ...toolUse(1, "toolu_1", "Read"),
    { type: "assistant", message: { content: [{ type: "thinking", thinking: "Plan it", signature: "sig-abc" }, { type: "tool_use", id: "toolu_1", name: "Read", input: { a: 1 } }] } },
    { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "ok" }] } },
    ev({ type: "message_start" }),
    ...thinking(0, ["Now answer"]),
    ...text(1, ["Done", "."]),
    result,
  ])
  expect(types(chunks)).toEqual([
    "start", "start-step", "session-init", "message-metadata", "message-metadata",
    "reasoning-start", "reasoning-delta", "reasoning-delta", "reasoning-end",
    "tool-input-start", "tool-input-delta", "tool-input-delta", "tool-input-available",
    "tool-output-available",
    "reasoning-start", "reasoning-delta", "reasoning-end",
    "text-start", "text-delta", "text-delta", "text-end",
    "message-metadata", "finish-step", "finish",
  ])
  const ids = chunks.filter((c) => c.type === "reasoning-start").map((c) => (c as { id: string }).id)
  expect(new Set(ids).size).toBe(2)
  // every delta and end carries the id of an open reasoning part
  const open = new Set<string>()
  for (const c of chunks) {
    if (c.type === "reasoning-start") open.add(c.id)
    if (c.type === "reasoning-delta") expect(open.has(c.id)).toBe(true)
    if (c.type === "reasoning-end") expect(open.delete(c.id)).toBe(true)
  }
  expect(open.size).toBe(0)
  // the signature is never shown, the tool call is not duplicated by the complete message
  expect(JSON.stringify(chunks)).not.toContain("sig-abc")
  expect(chunks.filter((c) => c.type === "tool-input-available")).toHaveLength(1)
  expect(chunks.filter((c) => c.type === "reasoning-delta").map((c) => (c as { delta: string }).delta)).toEqual(["Plan", " it", "Now answer"])
})

it("no thinking part is a tool: nothing is named Thinking any more", () => {
  const chunks = run([init(), ev({ type: "message_start" }), ...thinking(0, ["x"]), result])
  expect(chunks.some((c) => "toolName" in c && c.toolName === "Thinking")).toBe(false)
})

it("redacted thinking shows nothing, and says only that the model is thinking", () => {
  const chunks = run([
    init(),
    ev({ type: "message_start" }),
    blockStart(0, { type: "redacted_thinking", data: "ENCRYPTED" }),
    stop(0),
    { type: "assistant", message: { content: [{ type: "redacted_thinking", data: "ENCRYPTED" }] } },
    ...text(1, ["Hi"]),
    result,
  ])
  expect(chunks.some((c) => c.type.startsWith("reasoning"))).toBe(false)
  expect(JSON.stringify(chunks)).not.toContain("ENCRYPTED")
  expect(chunks.filter((c) => c.type === "message-metadata").slice(0, 2).map((c) => (c as { messageMetadata: { phase?: string } }).messageMetadata.phase)).toEqual(["request", "thinking"])
})

it("a thinking block whose text is omitted (signature only) leaves no empty part but announces the phase", () => {
  const chunks = run([init(), ev({ type: "message_start" }), ...thinking(0, []), ...text(1, ["Hi"]), result])
  expect(chunks.some((c) => c.type.startsWith("reasoning"))).toBe(false)
  expect(chunks.some((c) => c.type === "message-metadata" && (c as { messageMetadata: { phase?: string } }).messageMetadata.phase === "thinking")).toBe(true)
})

it("a turn without thinking emits no reasoning at all", () => {
  const chunks = run([init(), ev({ type: "message_start" }), ...text(0, ["Hello"]), result])
  expect(types(chunks)).toEqual(["start", "start-step", "session-init", "message-metadata", "text-start", "text-delta", "text-end", "message-metadata", "finish-step", "finish"])
})

it("phases are announced only while nothing is visible, and not twice", () => {
  const chunks = run([
    init(["connected", "pending"]),
    ev({ type: "message_start" }),
    ...thinking(0, ["a"]),
    ...thinking(1, ["b"]),
    result,
  ])
  const phases = chunks.filter((c) => c.type === "message-metadata").map((c) => (c as { messageMetadata: { phase?: string } }).messageMetadata.phase).filter(Boolean)
  // the first thinking block announces itself; once its text is visible nothing more is announced
  expect(phases).toEqual(["tools", "thinking"])
  // a later init-less thinking block after content never announces
  const late = run([init(), ev({ type: "message_start" }), ...text(0, ["x"]), ...thinking(1, []), result])
  expect(late.filter((c) => c.type === "message-metadata").map((c) => (c as { messageMetadata: { phase?: string } }).messageMetadata.phase).filter(Boolean)).toEqual(["request"])
})

it("a complete assistant message with thinking that never streamed still yields one reasoning part", () => {
  const chunks = run([init(), { type: "assistant", message: { content: [{ type: "thinking", thinking: "Whole", signature: "s" }, { type: "text", text: "Hi" }] } }, result])
  expect(types(chunks).filter((t) => t.startsWith("reasoning"))).toEqual(["reasoning-start", "reasoning-delta", "reasoning-end"])
})

it("a subagent's thinking (parent_tool_use_id) gets its own unique ids", () => {
  const chunks = run([
    init(),
    ev({ type: "message_start" }),
    ...thinking(0, ["main"]),
    ev({ type: "message_start" }, "toolu_task"),
    blockStart(0, { type: "thinking", thinking: "" }),
    delta(0, { type: "thinking_delta", thinking: "child" }),
    stop(0),
    result,
  ])
  const ids = chunks.filter((c) => c.type === "reasoning-start").map((c) => (c as { id: string }).id)
  expect(ids).toHaveLength(2)
  expect(new Set(ids).size).toBe(2)
})

it("two transformers (two turns of one run) never share a reasoning id", () => {
  const a = run([init(), ev({ type: "message_start" }), ...thinking(0, ["a"])])
  const b = run([init(), ev({ type: "message_start" }), ...thinking(0, ["b"])])
  const id = (cs: UIMessageChunk[]) => (cs.find((c) => c.type === "reasoning-start") as { id: string }).id
  expect(id(a)).not.toBe(id(b))
})
