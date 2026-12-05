import { tool } from "ai"
import { describe, expect, it } from "vitest"
import { z } from "zod"
import { compatibleLanguageModel } from "./runtime"
import { streamCompatibleTurn } from "./stream"

const encoder = new TextEncoder()
const sse = (delta: Record<string, unknown>, finish: string | null = null) =>
  encoder.encode(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: "m", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`)

/** A streaming endpoint whose responses are written chunk by chunk under the test's control. */
function gatedEndpoint() {
  const responses: Array<{ push: (chunk: Uint8Array) => void; end: () => void }> = []
  let taken = 0
  const fetcher: any = async () => {
    let controller!: ReadableStreamDefaultController<Uint8Array>
    const body = new ReadableStream<Uint8Array>({ start(c) { controller = c } })
    responses.push({
      push: (chunk) => controller.enqueue(chunk),
      end: () => { controller.enqueue(encoder.encode("data: [DONE]\n\n")); controller.close() },
    })
    return new Response(body, { headers: { "content-type": "text/event-stream" } })
  }
  /** The next request the model made, once it has been made. */
  const next = async () => {
    while (!responses[taken]) await new Promise((resolve) => setTimeout(resolve, 1))
    return responses[taken++]!
  }
  return { fetcher, next }
}

function start(fetcher: any, tools: Record<string, any> = {}) {
  let failed = false
  return streamCompatibleTurn({
    model: compatibleLanguageModel({ id: "openai:fixture", baseUrl: "https://fixture.invalid/v1" }, "m", fetcher),
    system: "s", messages: [{ role: "user", content: "hi" }], tools,
    abortSignal: new AbortController().signal, originalMessages: [], modelId: "m", providerId: "openai:fixture", startedAt: Date.now(),
    isFailed: () => failed, onStreamError: () => { failed = true }, errorText: String, onFinish: async () => {},
  })
}

/** Reads chunks until `until` matches one; returns everything read so far. */
async function readUntil(reader: ReadableStreamDefaultReader<any>, seen: any[], until: (chunk: any) => boolean) {
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return
    seen.push(value)
    if (until(value)) return
  }
}

describe("API agent stream is live", () => {
  it("emits reasoning, text and tool steps before the run has ended", async () => {
    const endpoint = gatedEndpoint()
    let release!: () => void
    const toolGate = new Promise<void>((resolve) => { release = resolve })
    const reader = start(endpoint.fetcher, {
      Bash: tool({ description: "run", inputSchema: z.object({ command: z.string() }), execute: async () => { await toolGate; return { stdout: "ok", stderr: "", exitCode: 0 } } }),
    })
    const seen: any[] = []

    const first = await endpoint.next()
    first.push(sse({ role: "assistant", reasoning_content: "Let me " }))
    await readUntil(reader, seen, (c) => c.type === "reasoning-delta")
    first.push(sse({ reasoning_content: "think." }))
    await readUntil(reader, seen, (c) => c.type === "reasoning-delta" && c.delta === "think.")
    first.push(sse({ content: "Working " }))
    await readUntil(reader, seen, (c) => c.type === "text-delta")
    first.push(sse({ tool_calls: [{ index: 0, id: "call1", type: "function", function: { name: "Bash", arguments: "{\"command\":" } }] }))
    await readUntil(reader, seen, (c) => c.type === "tool-input-start")
    first.push(sse({ tool_calls: [{ index: 0, function: { arguments: "\"ls\"}" } }] }))
    await readUntil(reader, seen, (c) => c.type === "tool-input-available")
    // The tool is still running and the model has not finished the response: the earlier parts were already delivered.
    expect(seen.map((c) => c.type)).toEqual(expect.arrayContaining(["start", "start-step", "reasoning-start", "reasoning-delta", "text-start", "text-delta", "tool-input-start", "tool-input-available"]))
    expect(seen.some((c) => c.type === "tool-output-available" || c.type === "finish")).toBe(false)

    first.push(sse({}, "tool_calls"))
    first.end()
    release()
    await readUntil(reader, seen, (c) => c.type === "tool-output-available")
    expect(seen.find((c) => c.type === "tool-output-available")).toMatchObject({ toolCallId: "call1", output: { stdout: "ok" } })

    const second = await endpoint.next()
    second.push(sse({ content: "Done." }))
    await readUntil(reader, seen, (c) => c.type === "text-delta" && c.delta === "Done.")
    expect(seen.some((c) => c.type === "finish")).toBe(false)
    second.push(sse({}, "stop"))
    second.end()
    await readUntil(reader, seen, (c) => c.type === "finish")
    expect(seen.at(-1)).toMatchObject({ type: "finish", messageMetadata: { model: "m", resultSubtype: "success" } })
  })

  it("turns <think> text into live reasoning", async () => {
    const endpoint = gatedEndpoint()
    const reader = start(endpoint.fetcher)
    const seen: any[] = []
    const response = await endpoint.next()
    response.push(sse({ role: "assistant", content: "<think>plan the" }))
    await readUntil(reader, seen, (c) => c.type === "reasoning-delta")
    response.push(sse({ content: " download</think>Answer" }))
    await readUntil(reader, seen, (c) => c.type === "text-delta")
    response.push(sse({}, "stop"))
    response.end()
    await readUntil(reader, seen, (c) => c.type === "finish")
    const reasoning = seen.filter((c) => c.type === "reasoning-delta").map((c) => c.delta).join("")
    const text = seen.filter((c) => c.type === "text-delta").map((c) => c.delta).join("")
    expect(reasoning).toBe("plan the download")
    expect(text).toBe("Answer")
  })

  it("sends metadata on start and finish only, not on every delta", async () => {
    const endpoint = gatedEndpoint()
    const reader = start(endpoint.fetcher)
    const seen: any[] = []
    const response = await endpoint.next()
    for (const word of ["a", "b", "c", "d"]) response.push(sse({ content: word }))
    response.push(sse({}, "stop"))
    response.end()
    await readUntil(reader, seen, (c) => c.type === "finish")
    expect(seen.filter((c) => c.type === "message-metadata")).toHaveLength(0)
    expect(seen[0]).toMatchObject({ type: "start", messageMetadata: { model: "m", provider: "openai:fixture" } })
  })
})
