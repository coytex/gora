/**
 * The business agent's brain. Isolation is the point: a customer chat is answered by ONE TOOLLESS model call: no
 * shell, no files, no MCP, no session, no memory, no project; its whole
 * input is the prompt built in prompt.ts (rules, the owner's instruction and knowledge text, this customer's recent
 * messages). The «session» of a customer is the conversation record in the business store, which belongs to that
 * one customer and is deleted with the retention period or on disconnect. A tool-bearing engine run (`runs.start`)
 * is deliberately not used here: its engines carry the owner's files and shell.
 *
 * `handler` picks the model: the Hub's own model setting, a system agent's engine/model (and its persona text, never
 * its skills), or one provider/model. Only routes that are toolless by construction are used: the Claude one-shot
 * (tools: [], every tool denied, no setting sources) and OpenAI-compatible completions (no tools parameter). Kimi and
 * Codex run as ACP coding agents whose read-only modes still read the filesystem, so a customer's chat is NEVER sent
 * there, whatever the handler or the Hub's model setting says: it is answered by the Claude one-shot instead.
 */
import type { BusinessHandler } from "./settings"

export interface BusinessLlmInput {
  system: string
  user: string
  handler: BusinessHandler
  timeoutMs?: number
}

export interface BusinessLlm {
  /** The model's text. Throws when no model can answer. */
  generate(input: BusinessLlmInput): Promise<string>
  /** The persona text of a system agent (its prompt), or "" (Hub, a model, an unknown agent). */
  personaOf(handler: BusinessHandler): Promise<string>
}

interface Route { provider: string; model: string | null }

const TIMEOUT_MS = 90_000

async function routeOf(handler: BusinessHandler): Promise<Route | null> {
  if (handler.kind === "model") return { provider: handler.provider, model: handler.model }
  if (handler.kind === "agent") {
    const { resolveAgent } = await import("../../gora-agents/store")
    const agent = resolveAgent(handler.slug)
    return agent.engine ? { provider: agent.engine, model: agent.model } : null
  }
  // The Hub: what Settings → Модели says for the Hub, when that provider can answer without tools.
  try {
    const { resolvePurpose } = await import("../../models/config")
    const resolved = await resolvePurpose("hub")
    return resolved ? { provider: resolved.provider, model: resolved.modelId ?? null } : null
  } catch { return null }
}

async function runOnRoute(route: Route | null, input: BusinessLlmInput): Promise<string> {
  const timeoutMs = input.timeoutMs ?? TIMEOUT_MS
  const { oneShotLlm } = await import("../../life/hub-llm")
  // A named Claude model pins the one-shot to Claude: it never follows Settings → Модели to Kimi or Codex.
  const base = { system: input.system, user: input.user, timeoutMs, model: "sonnet" }
  if (!route) return oneShotLlm(base)
  const { isOpenAICompatibleProviderId } = await import("../../../../shared/openai-compatible")
  if (route.provider === "claude-code") return oneShotLlm(route.model ? { ...base, model: route.model } : base)
  if (isOpenAICompatibleProviderId(route.provider)) {
    const { compatibleOneShot } = await import("../../openai-compatible/oneshot")
    return compatibleOneShot({ providerId: route.provider, model: route.model, system: input.system.slice(0, 12_000), prompt: input.user.slice(0, 24_000), timeoutMs })
  }
  // Kimi, Codex and every other engine without a provably toolless path: the Claude one-shot answers instead.
  return oneShotLlm(base)
}

export function createBusinessLlm(): BusinessLlm {
  return {
    async generate(input) {
      let route: Route | null = null
      try { route = await routeOf(input.handler) } catch { route = null }
      try {
        return await runOnRoute(route, input)
      } catch (error) {
        // A chosen provider that fails does not leave the customer without an answer: the default one-shot model tries.
        if (route) return runOnRoute(null, input)
        throw error
      }
    },
    async personaOf(handler) {
      if (handler.kind !== "agent") return ""
      try {
        const { resolveAgent } = await import("../../gora-agents/store")
        return resolveAgent(handler.slug).systemPrompt
      } catch { return "" }
    },
  }
}
