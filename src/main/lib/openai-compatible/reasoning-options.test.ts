import { expect, it, vi } from "vitest"
import { streamText } from "ai"
import { compatibleLanguageModel, compatibleReasoningOptions } from "./runtime"
import { probeOpenAICompatibleThinkingToggle } from "./config"

const config = { id: "openai:local-qwen", baseUrl: "http://qwen38-27b:8080/v1", apiKey: "" }
const reply = () => new Response(`data: ${JSON.stringify({ id: "s", object: "chat.completion.chunk", created: 1, model: "q", choices: [{ index: 0, delta: { role: "assistant", content: "ok" }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } })

it("puts Вкл/Выкл into chat_template_kwargs.enable_thinking, and nothing without a level", async () => {
  for (const [selection, expected] of [[{ level: "off", ultra: false }, false], [{ level: "on", ultra: false }, true]] as const) {
    const fetcher = vi.fn(async () => reply())
    const result = streamText({ model: compatibleLanguageModel(config, "qwen", fetcher), prompt: "hi", maxRetries: 0, ...compatibleReasoningOptions(config.id, selection) })
    await result.text
    const body = JSON.parse(String((fetcher.mock.calls[0] as unknown as [string, RequestInit])[1].body))
    expect(body.chat_template_kwargs).toEqual({ enable_thinking: expected })
  }
  expect(compatibleReasoningOptions(config.id, { level: null, ultra: false })).toEqual({})
  expect(compatibleReasoningOptions(config.id, undefined)).toEqual({})
})

it("offers the toggle only when the server's chat template reads enable_thinking", async () => {
  const props = (template: unknown, ok = true) => vi.fn(async () => new Response(JSON.stringify({ chat_template: template }), { status: ok ? 200 : 404 })) as unknown as typeof fetch
  expect(await probeOpenAICompatibleThinkingToggle(config, props("{% if enable_thinking is defined and enable_thinking is false %}<think></think>{% endif %}"))).toBe(true)
  expect(await probeOpenAICompatibleThinkingToggle(config, props("{{ messages }}"))).toBe(false)
  expect(await probeOpenAICompatibleThinkingToggle(config, props("x", false))).toBe(false)
  const fetcher = props("enable_thinking")
  await probeOpenAICompatibleThinkingToggle(config, fetcher)
  expect(String((fetcher as unknown as { mock: { calls: unknown[][] } }).mock.calls[0]![0])).toBe("http://qwen38-27b:8080/props")
})
