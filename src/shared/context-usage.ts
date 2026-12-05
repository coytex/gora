/**
 * What the context meter reads. The context in use is what the LAST model call
 * of the latest turn sent: Anthropic input + cache read + cache creation, an
 * OpenAI-style prompt (Codex reports it as `input_tokens`). Never a sum over the
 * calls of a turn, never output tokens, and never the window of another model.
 */

import { isServiceJobNote } from "./service-jobs"

export const DEFAULT_CONTEXT_WINDOW = 200_000
export const EXTENDED_CONTEXT_WINDOW = 1_000_000

/** The usage fields an assistant message's metadata may carry (see `MessageMetadata`). */
export interface UsageMetadata {
  inputTokens?: number
  outputTokens?: number
  totalTokens?: number
  cacheReadInputTokens?: number
  cacheCreationInputTokens?: number
  /** What the engine measured as the context of the last call (0 right after a compaction). */
  contextTokens?: number
  modelContextWindow?: number
}

const isCount = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0

export function hasUsageFields(metadata: UsageMetadata | null | undefined): boolean {
  if (!metadata) return false
  return [metadata.inputTokens, metadata.outputTokens, metadata.totalTokens, metadata.cacheReadInputTokens, metadata.cacheCreationInputTokens, metadata.contextTokens, metadata.modelContextWindow]
    .some((value) => value !== undefined)
}

/** Context tokens of one message's metadata; undefined when it says nothing about them. */
export function contextTokensOf(metadata: UsageMetadata, provider: string | null | undefined): number | undefined {
  if (isCount(metadata.contextTokens)) return metadata.contextTokens
  if (provider === "codex") {
    // Codex stores the last call's total_tokens (input + output); the prompt is the rest.
    if (isCount(metadata.totalTokens)) return Math.max(0, metadata.totalTokens - (metadata.outputTokens ?? 0))
    return isCount(metadata.inputTokens) ? metadata.inputTokens : undefined
  }
  const parts = [metadata.inputTokens, metadata.cacheReadInputTokens, metadata.cacheCreationInputTokens]
  if (parts.every((part) => part === undefined)) return undefined
  return parts.reduce<number>((sum, part) => sum + (isCount(part) ? part : 0), 0)
}

export interface ContextWindow {
  /** null: nobody knows it, the meter must not invent a percent. */
  tokens: number | null
  /** True when the number is a guess (default or raised after an overflow), not what the engine reported. */
  assumed: boolean
}

/**
 * The model's real window: what the engine reported, else `[1m]` in the model
 * id, else Claude's 200k default; other engines without a report have none.
 * A context larger than the window proves the window is larger: the 1M tier.
 */
export function resolveContextWindow(input: { reported?: number | null; contextTokens: number; provider?: string | null; model?: string | null }): ContextWindow {
  const { contextTokens } = input
  let tokens: number | null = null
  let assumed = false
  if (isCount(input.reported) && input.reported > 0) tokens = input.reported
  else if (input.model && /\[1m\]/i.test(input.model)) { tokens = EXTENDED_CONTEXT_WINDOW; assumed = true }
  else if (input.provider === "claude-code") { tokens = DEFAULT_CONTEXT_WINDOW; assumed = true }
  if (tokens != null && contextTokens > tokens) {
    tokens = contextTokens <= EXTENDED_CONTEXT_WINDOW ? EXTENDED_CONTEXT_WINDOW : null
    assumed = true
  }
  return { tokens, assumed }
}

/** The `modelUsage` entry (Claude Agent SDK result) that belongs to the main model. */
export function pickModelContextWindow(modelUsage: unknown, model: string | null | undefined): number | undefined {
  if (!modelUsage || typeof modelUsage !== "object") return undefined
  const entries = Object.entries(modelUsage as Record<string, { contextWindow?: unknown }>)
    .map(([id, usage]) => [id, usage?.contextWindow] as const)
    .filter((entry): entry is readonly [string, number] => isCount(entry[1]) && entry[1] > 0)
  if (entries.length === 0) return undefined
  const base = (id: string) => id.replace(/\[[^\]]*\]$/, "")
  if (model) {
    const exact = entries.find(([id]) => id === model) ?? entries.find(([id]) => base(id) === base(model))
    if (exact) return exact[1]
  }
  // Without the main model's id: the only entry, else the largest (the main model carries the longest context).
  return Math.max(...entries.map(([, window]) => window))
}

/** ~4 characters per token over the visible conversation; for engines that report no usage at all. */
export function estimateContextTokens(messages: ReadonlyArray<{ parts?: unknown[] }>): number {
  let chars = 0
  for (const message of messages) {
    for (const part of (message.parts ?? []) as Array<{ text?: unknown; input?: unknown; output?: unknown } | null>) {
      if (typeof part?.text === "string") chars += part.text.length
      else if (part?.input !== undefined || part?.output !== undefined) {
        try { chars += JSON.stringify(part.input ?? part.output).length } catch { /* not serializable */ }
      }
    }
  }
  return Math.round(chars / 4)
}

export interface ContextUsage {
  tokens: number
  window: number | null
  /** The tokens are a character-count estimate, not an engine reading. */
  estimated: boolean
  outputTokens: number
  costUsd: number
}

/** The meter's numbers from a chat's messages (oldest first). */
export function resolveContextUsage(allMessages: ReadonlyArray<{ role?: string; metadata?: unknown; parts?: unknown[] }>, provider: string | null | undefined, model?: string | null): ContextUsage {
  // Gora's notes about background jobs are never sent to a model: they are no part of its context
  const messages = allMessages.filter((message) => !isServiceJobNote(message))
  let metadata: (UsageMetadata & { totalCostUsd?: number }) | undefined
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]
    if (message?.role !== "assistant" || !message.metadata) continue
    if (hasUsageFields(message.metadata as UsageMetadata)) { metadata = message.metadata as UsageMetadata; break }
  }
  const measured = metadata ? contextTokensOf(metadata, provider) : undefined
  // Zero without an explicit `contextTokens` is an engine that reports nothing (OpenRouter's zeroed usage); estimate then.
  const reading = measured !== undefined && (measured > 0 || isCount(metadata?.contextTokens)) ? measured : undefined
  const estimated = reading === undefined && messages.length > 0
  const tokens = reading ?? (estimated ? estimateContextTokens(messages) : 0)
  return {
    tokens,
    window: resolveContextWindow({ reported: metadata?.modelContextWindow, contextTokens: tokens, provider, model }).tokens,
    estimated,
    outputTokens: metadata?.outputTokens ?? 0,
    costUsd: metadata?.totalCostUsd ?? 0,
  }
}
