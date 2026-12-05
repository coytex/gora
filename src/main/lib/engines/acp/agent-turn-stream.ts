/**
 * A turn the agent started itself, as a stream the AI SDK can consume.
 *
 * Kimi starts a turn when a background job finishes: it reports with
 * `session/update` notifications and no prompt, so there is no `session/prompt`
 * answer to end the turn. The provider library converts notifications into
 * stream parts with `handleStreamNotification(controller, notification)` and
 * ends a prompt's stream with the prompt's answer; here the same conversion
 * runs on the notifications the client kept (agent-client.ts), and the stream
 * ends on the agent's silence: no update for a while and no tool call open
 * (a long command reports nothing until it is done), or a hard cap.
 */
import type { ACPProvider } from "@mcpc-tech/acp-ai-provider"
import type { AcpTurnClient, AgentUpdate } from "./agent-client"

/** Silence that ends an agent-started turn, when no tool call is open. */
export const AGENT_TURN_IDLE_MS = 20_000
/** An agent-started turn is cut here, whatever the agent is doing. */
export const AGENT_TURN_MAX_MS = 30 * 60_000
/** After a cancel the agent reports what it stopped; this long it is waited for. */
const CANCEL_GRACE_MS = 800

type LibraryModel = {
  resetStreamState?: () => void
  handleStreamNotification?: (controller: ReadableStreamDefaultController<unknown>, notification: AgentUpdate) => void
}

const modelOf = (provider: ACPProvider) => ((provider as unknown as { model?: LibraryModel | null }).model) ?? null

/** Whether the library offers the conversion this needs (it is a public method of its language model, but not a documented API). */
export function canFollowAgentTurns(provider: ACPProvider): boolean {
  const model = modelOf(provider)
  return typeof model?.handleStreamNotification === "function" && typeof model.resetStreamState === "function"
}

export interface AgentTurnStreamOptions {
  idleMs?: number
  maxMs?: number
}

/** The language-model stream of the agent's own turn; ends the way a finished prompt's does. */
export function agentTurnStream(provider: ACPProvider, client: AcpTurnClient, signal: AbortSignal, options: AgentTurnStreamOptions = {}): ReadableStream<unknown> {
  const model = modelOf(provider)!
  const idleMs = options.idleMs ?? AGENT_TURN_IDLE_MS
  const maxMs = options.maxMs ?? AGENT_TURN_MAX_MS
  let stop: () => void = () => undefined
  let timer: NodeJS.Timeout | null = null
  let ended = false
  return new ReadableStream({
    start(controller) {
      const startedAt = Date.now()
      let lastUpdateAt = startedAt
      const open = new Set<string>()
      const end = (raw: string) => {
        if (ended) return
        ended = true
        if (timer) clearInterval(timer)
        stop()
        controller.enqueue({
          type: "finish",
          finishReason: { unified: raw === "cancelled" ? "other" : "stop", raw },
          usage: {
            inputTokens: { total: undefined, noCache: undefined, cacheRead: undefined, cacheWrite: undefined },
            outputTokens: { total: undefined, text: undefined, reasoning: undefined },
          },
        })
        controller.close()
      }
      controller.enqueue({ type: "stream-start", warnings: [] })
      model.resetStreamState!()
      stop = client.takeAgentTurn((notification) => {
        if (ended) return
        lastUpdateAt = Date.now()
        const update = notification.update
        const toolCallId = typeof update?.toolCallId === "string" ? update.toolCallId : null
        if (toolCallId) {
          if (update.status === "completed" || update.status === "failed") open.delete(toolCallId)
          else if (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") open.add(toolCallId)
        }
        try { model.handleStreamNotification!(controller, notification) } catch { /* the stream was closed meanwhile */ }
      })
      timer = setInterval(() => {
        const now = Date.now()
        if (now - startedAt >= maxMs) end("max_time")
        else if (open.size === 0 && now - lastUpdateAt >= idleMs) end("end_turn")
      }, Math.max(50, Math.min(1_000, Math.floor(idleMs / 4))))
      timer.unref?.()
      const onAbort = () => { setTimeout(() => end("cancelled"), CANCEL_GRACE_MS).unref?.() }
      if (signal.aborted) onAbort()
      else signal.addEventListener("abort", onAbort, { once: true })
    },
    cancel() {
      ended = true
      if (timer) clearInterval(timer)
      stop()
    },
  })
}
