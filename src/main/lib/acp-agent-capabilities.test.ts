import { beforeEach, describe, expect, it, vi } from "vitest"
import {
  endpointFromArgs,
  knownToolCallingVerdict,
  probeToolCalling,
  resetToolCallingVerdictsForTests,
  toolCallingVerdict,
} from "./acp-agent-capabilities"

const OWNER_ARGS = ["-y", "@qwen-code/qwen-code@latest", "--acp", "--auth-type", "openai", "--openai-base-url", "http://lfm25-8b:8080/v1", "--openai-api-key", "local", "--model", "lfm2.5-8b-a1b-hermes"]
const endpoint = { baseUrl: "http://lfm25-8b:8080/v1", apiKey: "local", model: "lfm2.5-8b-a1b-hermes" }

const answer = (message: Record<string, unknown>, init: { ok?: boolean; status?: number } = {}) =>
  vi.fn(async () => new Response(JSON.stringify({ choices: [{ message }] }), { status: init.status ?? 200 })) as unknown as typeof fetch

describe("endpointFromArgs", () => {
  it("reads the endpoint, the key and the model from the launch arguments", () => {
    expect(endpointFromArgs(OWNER_ARGS, null)).toEqual(endpoint)
    expect(endpointFromArgs(["--openai-base-url=https://api.example.com/v1/", "--model=x"], null)).toEqual({ baseUrl: "https://api.example.com/v1", apiKey: "local", model: "x" })
  })
  it("falls back to the agent's stored model and gives up without an endpoint or a model", () => {
    expect(endpointFromArgs(["--openai-base-url", "http://h/v1"], "stored")).toMatchObject({ model: "stored" })
    expect(endpointFromArgs(["--openai-base-url", "http://h/v1"], "")).toBeNull()
    expect(endpointFromArgs(["--acp"], "stored")).toBeNull()
    expect(endpointFromArgs(["--openai-base-url", "file:///etc/passwd", "--model", "x"], null)).toBeNull()
  })
})

describe("probeToolCalling", () => {
  it("tools: the endpoint returned a structured tool call", async () => {
    const fetchMock = answer({ role: "assistant", content: null, tool_calls: [{ id: "1", type: "function", function: { name: "get_time", arguments: "{}" } }] })
    expect(await probeToolCalling(endpoint, fetchMock)).toBe("tools")
    const [url, init] = (fetchMock as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit]
    expect(url).toBe("http://lfm25-8b:8080/v1/chat/completions")
    const body = JSON.parse(String(init.body))
    expect(body.model).toBe("lfm2.5-8b-a1b-hermes")
    expect(body.tools[0].function.name).toBe("get_time")
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer local")
  })

  it("chat-only: the model wrote the call into its text (LFM2.5 Hermes on llama.cpp)", async () => {
    const fetchMock = answer({ role: "assistant", content: '<tool_call>{"name": "get_time", "arguments": {"city": "Paris"}}]</tool_call>' })
    expect(await probeToolCalling(endpoint, fetchMock)).toBe("chat-only")
  })

  it("unknown: refused, unreachable, malformed", async () => {
    expect(await probeToolCalling(endpoint, answer({}, { status: 500 }))).toBe("unknown")
    expect(await probeToolCalling(endpoint, vi.fn(async () => { throw new Error("ECONNREFUSED") }) as unknown as typeof fetch)).toBe("unknown")
    expect(await probeToolCalling(endpoint, vi.fn(async () => new Response("{}")) as unknown as typeof fetch)).toBe("unknown")
  })
})

describe("toolCallingVerdict", () => {
  beforeEach(() => resetToolCallingVerdictsForTests())

  it("asks once and remembers the verdict for hours", async () => {
    const fetchMock = answer({ role: "assistant", content: "plain text" })
    let now = 1_000
    expect(await toolCallingVerdict(endpoint, { fetch: fetchMock, now: () => now })).toBe("chat-only")
    now += 60 * 60_000
    expect(await toolCallingVerdict(endpoint, { fetch: fetchMock, now: () => now })).toBe("chat-only")
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(knownToolCallingVerdict(endpoint)).toBe("chat-only")
    now += 7 * 60 * 60_000
    await toolCallingVerdict(endpoint, { fetch: fetchMock, now: () => now })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    await toolCallingVerdict(endpoint, { fetch: fetchMock, now: () => now, force: true })
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it("does not remember an unknown answer: the next look asks again", async () => {
    const down = vi.fn(async () => { throw new Error("down") }) as unknown as typeof fetch
    expect(await toolCallingVerdict(endpoint, { fetch: down })).toBe("unknown")
    expect(knownToolCallingVerdict(endpoint)).toBeNull()
    const up = answer({ role: "assistant", content: null, tool_calls: [{ id: "1" }] })
    expect(await toolCallingVerdict(endpoint, { fetch: up })).toBe("tools")
  })

  it("keeps one verdict per endpoint and model", async () => {
    const chat = answer({ role: "assistant", content: "text" })
    const tools = answer({ role: "assistant", tool_calls: [{ id: "1" }] })
    expect(await toolCallingVerdict(endpoint, { fetch: chat })).toBe("chat-only")
    expect(await toolCallingVerdict({ ...endpoint, model: "other" }, { fetch: tools })).toBe("tools")
    expect(knownToolCallingVerdict(endpoint)).toBe("chat-only")
  })
})
