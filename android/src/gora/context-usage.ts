/**
 * What the context meter reads (desktop `shared/context-usage.ts`, without the character estimate: the phone shows the meter only when the
 * engine measured the context). The context in use is what the LAST model call of the latest turn sent: Anthropic input + cache read + cache
 * creation, an OpenAI-style prompt. Never a sum over the calls of a turn, never output tokens, never the window of another model.
 */
import type {TranscriptMessage} from './contracts/types';
import {isServiceJobNote} from './service-jobs';

export const DEFAULT_CONTEXT_WINDOW = 200_000;
export const EXTENDED_CONTEXT_WINDOW = 1_000_000;
/** From this share the meter turns amber, and red from the second one. */
export const CONTEXT_WARN_PERCENT = 80, CONTEXT_FULL_PERCENT = 95;

type Usage = NonNullable<TranscriptMessage['metadata']>;
const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const FIELDS = ['inputTokens', 'outputTokens', 'totalTokens', 'cacheReadInputTokens', 'cacheCreationInputTokens', 'contextTokens', 'modelContextWindow'] as const;
export const hasUsageFields = (metadata: Usage | null | undefined): boolean => !!metadata && FIELDS.some(field => metadata[field] !== undefined);

/** Context tokens of one message's metadata; undefined when it says nothing about them. */
export function contextTokensOf(metadata: Usage, provider: string | null | undefined): number | undefined {
  if (isCount(metadata.contextTokens)) return metadata.contextTokens;
  if (provider === 'codex') {
    // Codex stores the last call's total_tokens (input + output); the prompt is the rest.
    if (isCount(metadata.totalTokens)) return Math.max(0, metadata.totalTokens - (metadata.outputTokens ?? 0));
    return isCount(metadata.inputTokens) ? metadata.inputTokens : undefined;
  }
  const parts = [metadata.inputTokens, metadata.cacheReadInputTokens, metadata.cacheCreationInputTokens];
  if (parts.every(part => part === undefined)) return undefined;
  return parts.reduce<number>((sum, part) => sum + (isCount(part) ? part : 0), 0);
}

export interface ContextWindow {tokens: number | null; /** a guess (default or raised after an overflow), not what the engine reported */ assumed: boolean}
/** The model's real window: what the engine reported, else `[1m]` in the model id, else Claude's 200k; other engines without a report have none. */
export function resolveContextWindow(input: {reported?: number | null; contextTokens: number; provider?: string | null; model?: string | null}): ContextWindow {
  let tokens: number | null = null, assumed = false;
  if (isCount(input.reported) && input.reported > 0) tokens = input.reported;
  else if (input.model && /\[1m\]/i.test(input.model)) {tokens = EXTENDED_CONTEXT_WINDOW; assumed = true;}
  else if (input.provider === 'claude-code') {tokens = DEFAULT_CONTEXT_WINDOW; assumed = true;}
  // A context larger than the window proves the window is larger: the 1M tier.
  if (tokens != null && input.contextTokens > tokens) {tokens = input.contextTokens <= EXTENDED_CONTEXT_WINDOW ? EXTENDED_CONTEXT_WINDOW : null; assumed = true;}
  return {tokens, assumed};
}

export interface ContextMeterValue {tokens: number; window: number; percent: number; /** the window is a guess */ assumed: boolean}
/** The meter of a chat (messages oldest first), or null when the engine reported no measure or the window is unknown: then nothing is shown. */
export function contextMeterOf(messages: ReadonlyArray<Pick<TranscriptMessage, 'role' | 'metadata'>>, provider: string | null | undefined, model?: string | null): ContextMeterValue | null {
  let metadata: Usage | undefined;
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]!;
    // Gora's notes about background jobs are never sent to a model: they are no part of its context.
    if (message.role !== 'assistant' || !message.metadata || isServiceJobNote(message)) continue;
    if (hasUsageFields(message.metadata)) {metadata = message.metadata; break;}
  }
  if (!metadata) return null;
  const measured = contextTokensOf(metadata, provider);
  // Zero without an explicit `contextTokens` is an engine that reports nothing (zeroed usage).
  if (measured === undefined || (measured <= 0 && !isCount(metadata.contextTokens))) return null;
  const window = resolveContextWindow({reported: metadata.modelContextWindow, contextTokens: measured, provider, model});
  if (window.tokens == null) return null;
  return {tokens: measured, window: window.tokens, percent: Math.min(100, Math.round(measured / window.tokens * 100)), assumed: window.assumed};
}

/** «84 тыс.», «1,2 млн»: short counts for people. */
export function tokenCount(value: number): string {
  if (value >= 1_000_000) return `${(Math.round(value / 100_000) / 10).toString().replace('.', ',')} млн`;
  if (value >= 1000) return `${Math.round(value / 1000)} тыс.`;
  return String(Math.round(value));
}
