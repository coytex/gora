/**
 * The step-by-step timeline of one helper, as the message parts the chat already knows how to draw (`tool-<Name>`
 * rows, `tool-Thinking`, `text`). Two sources feed it: the live activity events of a managed subagent run
 * (Claude, Codex, Kimi, any engine behind `subagents.*`) and the saved messages of a project task chat. Pure.
 */
import type { SubagentActivityEvent } from "../../../shared/subagent-activity"

export type TimelinePart =
  | { kind: "text"; key: string; text: string }
  | { kind: "thinking"; key: string; text: string; done: boolean }
  | { kind: "tool"; key: string; part: Record<string, unknown> }

/**
 * Activity events to parts: adjacent text and thinking deltas merge, and one tool call is one row. An engine
 * announces a call twice (input started, then input complete) before its result; all three land on the same row.
 */
export function timelineFromEvents(events: readonly SubagentActivityEvent[], running: boolean): TimelinePart[] {
  const out: TimelinePart[] = []
  const toolAt = new Map<string, number>()
  // Rows announced without input that have neither input nor a result yet
  const bare = new Set<number>()
  for (const event of events) {
    const last = out[out.length - 1]
    switch (event.type) {
      case "text-delta":
        if (last?.kind === "text") out[out.length - 1] = { ...last, text: last.text + event.text }
        else out.push({ kind: "text", key: `t${event.seq}`, text: event.text })
        break
      case "thinking-delta":
        if (last?.kind === "thinking") out[out.length - 1] = { ...last, text: last.text + event.text }
        else out.push({ kind: "thinking", key: `k${event.seq}`, text: event.text, done: false })
        break
      case "tool-start": {
        let index = toolAt.get(event.toolCallId)
        // Records made before the call id was carried through gave each announcement its own id: a start without
        // input directly followed by a start of the same tool with input is the same call.
        if (index === undefined && event.input !== undefined) {
          // First in, first out: parallel calls of one tool pair their announcements in order.
          const bareRow = [...bare].find((i) => {
            const row = out[i]
            return row?.kind === "tool" && row.part.type === `tool-${event.toolName}`
          })
          if (bareRow !== undefined) {
            index = bareRow
            toolAt.set(event.toolCallId, index)
          }
        }
        const existing = index === undefined ? undefined : out[index]
        if (existing?.kind === "tool") {
          if (event.input !== undefined) {
            out[index!] = { ...existing, part: { ...existing.part, input: event.input } }
            bare.delete(index!)
          }
          break
        }
        toolAt.set(event.toolCallId, out.length)
        if (event.input === undefined) bare.add(out.length)
        out.push({
          kind: "tool",
          key: `c${event.toolCallId}`,
          part: { type: `tool-${event.toolName}`, toolCallId: event.toolCallId, state: "input-available", input: event.input ?? {}, startedAt: event.at },
        })
        break
      }
      case "tool-end": {
        const index = toolAt.get(event.toolCallId)
        const finish = {
          state: event.isError ? "output-error" : "output-available",
          output: event.output,
          ...(event.isError ? { errorText: typeof event.output === "string" ? event.output : "error" } : {}),
        }
        const existing = index === undefined ? undefined : out[index]
        if (existing?.kind === "tool") {
          bare.delete(index!)
          out[index!] = { ...existing, part: { ...existing.part, ...finish, durationMs: event.at - Number(existing.part.startedAt ?? event.at) } }
        } else {
          out.push({ kind: "tool", key: `c${event.toolCallId}`, part: { type: `tool-${event.toolName}`, toolCallId: event.toolCallId, input: {}, ...finish } })
        }
        break
      }
      default:
        break
    }
  }
  // A thinking block is finished once anything follows it, or the run ended
  return out.map((part, index) => (part.kind === "thinking" ? { ...part, done: index < out.length - 1 || !running } : part))
}

interface MessageLike {
  role?: string
  parts?: unknown[]
}

/** Saved messages of a task chat: the assistant's parts in order. The user's message is the task and is left out. */
export function timelineFromMessages(messages: readonly MessageLike[], running: boolean): TimelinePart[] {
  const out: TimelinePart[] = []
  messages.forEach((message, m) => {
    if (message.role !== "assistant" || !Array.isArray(message.parts)) return
    message.parts.forEach((raw, p) => {
      const part = raw as Record<string, unknown> | null
      if (!part || typeof part.type !== "string") return
      const key = `m${m}p${p}`
      if (part.type === "text") {
        if (typeof part.text === "string" && part.text.trim()) out.push({ kind: "text", key, text: part.text })
      } else if (part.type === "reasoning" || part.type === "tool-Thinking") {
        const text = part.type === "reasoning" ? String(part.text ?? "") : String((part.input as { text?: string } | undefined)?.text ?? "")
        out.push({ kind: "thinking", key, text, done: part.state === "done" || part.state === "output-available" || !running })
      } else if (part.type.startsWith("tool-")) {
        out.push({ kind: "tool", key, part })
      }
    })
  })
  return out
}

/** The count the header shows: tool steps only. */
export function toolStepCount(parts: readonly TimelinePart[]): number {
  return parts.reduce((n, part) => n + (part.kind === "tool" ? 1 : 0), 0)
}
