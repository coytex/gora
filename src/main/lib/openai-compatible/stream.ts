/**
 * The model stream of one API-agent turn, as UI message chunks.
 *
 * Everything the model produces leaves as soon as the endpoint sends it:
 * reasoning deltas (`reasoning_content`, and `<think>…</think>` written into
 * the text by templates that have no reasoning parser), text deltas, a tool
 * call's input as it is written and its result when the tool is done. Nothing
 * is held back until the step or the run ends; the run sink coalesces deltas
 * for storage, not for display.
 */
import { extractReasoningMiddleware, stepCountIs, streamText, wrapLanguageModel, type LanguageModel, type ModelMessage } from "ai"

export interface CompatibleStreamOptions {
  model: LanguageModel
  system: string
  messages: ModelMessage[]
  tools: Record<string, any>
  providerOptions?: Record<string, Record<string, any>>
  abortSignal: AbortSignal
  originalMessages: any[]
  modelId: string
  providerId: string
  startedAt: number
  /** Whether the stream has failed so far (a provider error seen by `streamText`). */
  isFailed: () => boolean
  onStreamError: () => void
  errorText: (error: unknown) => string
  onFinish: (event: { responseMessage: any }) => Promise<void>
  maxSteps?: number
}

/** `<think>` blocks in the text become reasoning parts (shown as «Размышление») while they stream. */
export function withThinkTags(model: LanguageModel): LanguageModel {
  return wrapLanguageModel({ model: model as any, middleware: extractReasoningMiddleware({ tagName: "think" }) })
}

/**
 * Part ids that are unique within the whole answer. The endpoint numbers text and reasoning parts from zero in every
 * step (`txt-0`, `reasoning-0`), so a turn with tool calls repeats them; clients that key parts by id (Gora Mobile
 * stops with DUPLICATE_PART) need each part to have its own. `token` tells apart the streams of one run.
 */
export function uniquePartIds(token: string): (chunk: any) => any {
  let step = 0
  return (chunk) => {
    const type = typeof chunk?.type === "string" ? chunk.type : ""
    if (type === "start-step") { step += 1; return chunk }
    if (typeof chunk?.id === "string" && (type.startsWith("text-") || type.startsWith("reasoning-"))) return { ...chunk, id: `${chunk.id}-${token}${step}` }
    return chunk
  }
}

export function streamCompatibleTurn(options: CompatibleStreamOptions): ReadableStreamDefaultReader<any> {
  const unique = uniquePartIds(crypto.randomUUID().slice(0, 6))
  const result = streamText({
    model: withThinkTags(options.model),
    system: options.system,
    messages: options.messages,
    tools: options.tools,
    stopWhen: stepCountIs(options.maxSteps ?? 24),
    maxRetries: 0,
    ...(options.providerOptions ? { providerOptions: options.providerOptions } : {}),
    abortSignal: options.abortSignal,
    onError: options.onStreamError,
  })
  return result.toUIMessageStream({
    originalMessages: options.originalMessages,
    generateMessageId: () => crypto.randomUUID(),
    sendReasoning: true,
    // The SDK asks for metadata on every part; a chunk for each would break the sink's delta coalescing.
    // The message is labelled when it starts and completed when it finishes.
    messageMetadata: ({ part }) => {
      if (part.type === "start") return { model: options.modelId, provider: options.providerId }
      if (part.type === "finish") {
        return {
          model: options.modelId, provider: options.providerId,
          durationMs: Date.now() - options.startedAt,
          resultSubtype: options.isFailed() || options.abortSignal.aborted || part.finishReason === "error" ? "error" : "success",
        }
      }
      return undefined
    },
    onError: options.errorText,
    onFinish: options.onFinish,
  }).pipeThrough(new TransformStream<any, any>({ transform: (chunk, controller) => controller.enqueue(unique(chunk)) })).getReader()
}
