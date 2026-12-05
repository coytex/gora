/**
 * What a custom ACP agent's model can actually do, found out instead of assumed.
 *
 * A coding agent such as Qwen Code drives its tools through the model's structured tool calls. A small
 * local model behind an OpenAI-compatible server often answers with the call written into its text
 * (LFM2.5 8B Hermes on llama.cpp: `<tool_call>{...}]</tool_call>` in `content`, no `tool_calls`), so the
 * agent never runs a tool and the model can only chat. This module asks the endpoint once: a tiny request
 * with one function and an instruction to call it. The verdict is kept in memory only; the owner's stored
 * agent configuration is never read for writing and never changed.
 */
export type ToolCallingVerdict = "tools" | "chat-only" | "unknown"

export interface AgentEndpoint {
  baseUrl: string
  apiKey: string
  model: string
}

/** The OpenAI-compatible endpoint a launch is pointed at by its arguments (`--openai-base-url`, `--openai-api-key`, `--model`). */
export function endpointFromArgs(args: readonly string[], fallbackModel: string | null): AgentEndpoint | null {
  const flag = (names: string[]): string | null => {
    for (let i = 0; i < args.length; i++) {
      const arg = args[i] ?? ""
      for (const name of names) {
        if (arg === name && typeof args[i + 1] === "string") return args[i + 1]!.trim() || null
        if (arg.startsWith(`${name}=`)) return arg.slice(name.length + 1).trim() || null
      }
    }
    return null
  }
  const baseUrl = flag(["--openai-base-url"])
  if (!baseUrl || !/^https?:\/\//i.test(baseUrl)) return null
  const model = flag(["--model", "-m"]) ?? fallbackModel?.trim() ?? ""
  if (!model) return null
  return { baseUrl: baseUrl.replace(/\/+$/, ""), apiKey: flag(["--openai-api-key"]) ?? "local", model }
}

const PROBE_TIMEOUT_MS = 30_000
const VERDICT_TTL_MS = 6 * 60 * 60_000
const verdicts = new Map<string, { verdict: ToolCallingVerdict; at: number }>()

const PROBE_BODY = (model: string) => ({
  model,
  messages: [{ role: "user", content: "What time is it in Paris? Call the get_time tool to find out." }],
  tools: [{
    type: "function",
    function: {
      name: "get_time",
      description: "Current local time in a city",
      parameters: { type: "object", properties: { city: { type: "string" } }, required: ["city"] },
    },
  }],
  tool_choice: "auto",
  max_tokens: 160,
  temperature: 0,
})

/**
 * Ask the endpoint for one tool call. `tools`: it came back structured; `chat-only`: the endpoint
 * answered but with plain text only; `unknown`: no usable answer (unreachable, refused, timed out).
 */
export async function probeToolCalling(endpoint: AgentEndpoint, fetchImpl: typeof fetch = fetch, timeoutMs = PROBE_TIMEOUT_MS): Promise<ToolCallingVerdict> {
  try {
    const response = await fetchImpl(`${endpoint.baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${endpoint.apiKey}` },
      body: JSON.stringify(PROBE_BODY(endpoint.model)),
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!response.ok) return "unknown"
    const body = await response.json() as { choices?: Array<{ message?: { tool_calls?: unknown; content?: unknown } }> }
    const message = body.choices?.[0]?.message
    if (!message) return "unknown"
    return Array.isArray(message.tool_calls) && message.tool_calls.length > 0 ? "tools" : "chat-only"
  } catch {
    return "unknown"
  }
}

/** The cached verdict for an endpoint, probing when there is none (or it is stale). `unknown` is not kept. */
export async function toolCallingVerdict(endpoint: AgentEndpoint, options: { now?: () => number; fetch?: typeof fetch; force?: boolean } = {}): Promise<ToolCallingVerdict> {
  const now = options.now ?? Date.now
  const key = `${endpoint.baseUrl}|${endpoint.model}`
  const known = verdicts.get(key)
  if (!options.force && known && now() - known.at < VERDICT_TTL_MS) return known.verdict
  const verdict = await probeToolCalling(endpoint, options.fetch)
  if (verdict === "unknown") verdicts.delete(key)
  else verdicts.set(key, { verdict, at: now() })
  return verdict
}

/** The verdict already known for an endpoint, without asking (null: never probed). */
export function knownToolCallingVerdict(endpoint: AgentEndpoint): ToolCallingVerdict | null {
  return verdicts.get(`${endpoint.baseUrl}|${endpoint.model}`)?.verdict ?? null
}

export function resetToolCallingVerdictsForTests(): void {
  verdicts.clear()
}
