/**
 * Health check and the tool-call smoke test of a running model server.
 * Some GGUFs write tool calls as plain text; agents need the structured form.
 */
import type { ToolCallsState } from "./types"

type Fetch = typeof fetch

/** Waits until `/v1/models` answers 200 (the model is loaded), the deadline passes or `alive` says the container died. */
export async function waitForHealthy(baseUrl: string, options: { timeoutMs?: number; intervalMs?: number; alive?: () => Promise<boolean>; fetch?: Fetch; signal?: AbortSignal } = {}): Promise<boolean> {
  const doFetch = options.fetch ?? fetch
  const deadline = Date.now() + (options.timeoutMs ?? 15 * 60_000)
  while (Date.now() < deadline) {
    options.signal?.throwIfAborted()
    try {
      const response = await doFetch(`${baseUrl}/models`, { signal: AbortSignal.timeout(5000) })
      if (response.ok) return true
    } catch { /* not up yet */ }
    if (options.alive && !(await options.alive())) return false
    await new Promise((resolve) => setTimeout(resolve, options.intervalMs ?? 2000))
  }
  return false
}

const WEATHER_TOOL = {
  type: "function",
  function: {
    name: "get_weather",
    description: "Get the current weather for a city",
    parameters: { type: "object", properties: { city: { type: "string", description: "City name" } }, required: ["city"] },
  },
}

/** Whether a chat completion carries a structured call of get_weather with JSON arguments. */
export function hasStructuredToolCall(body: unknown): boolean {
  const calls = (body as { choices?: Array<{ message?: { tool_calls?: Array<{ function?: { name?: string; arguments?: unknown } }> } }> })?.choices?.[0]?.message?.tool_calls
  const call = calls?.[0]?.function
  if (!call || call.name !== "get_weather") return false
  if (typeof call.arguments === "object" && call.arguments !== null) return true
  try {
    return typeof JSON.parse(String(call.arguments)) === "object"
  } catch {
    return false
  }
}

export async function smokeTestTools(baseUrl: string, model: string, options: { fetch?: Fetch; timeoutMs?: number; signal?: AbortSignal } = {}): Promise<ToolCallsState> {
  try {
    const response = await (options.fetch ?? fetch)(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: options.signal ?? AbortSignal.timeout(options.timeoutMs ?? 240_000),
      body: JSON.stringify({
        model,
        messages: [{ role: "user", content: "What is the weather in Paris right now? Use the tool." }],
        tools: [WEATHER_TOOL],
        tool_choice: "auto",
        temperature: 0,
        max_tokens: 512,
        stream: false,
      }),
    })
    if (!response.ok) return "fails"
    return hasStructuredToolCall(await response.json()) ? "works" : "fails"
  } catch {
    return "unknown"
  }
}
