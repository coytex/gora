/**
 * Which tool parts of an assistant message are still receiving their input.
 *
 * A model streams one tool call's input at a time, so in the message that is
 * streaming only its newest top-level part can be in "input-streaming" for
 * real. Any other top-level tool part left in that state never got its input
 * (the turn moved on, or it is a stale copy of a replayed run): it must not
 * show «Готовлю команду» next to the rows that followed it. Nested parts of a
 * subagent (`parent:child` ids) stream beside their parent and are left alone.
 */

function isNestedToolPart(part: any): boolean {
  return typeof part?.toolCallId === "string" && part.toolCallId.includes(":")
}

function isToolPart(part: any): boolean {
  return typeof part?.type === "string" && part.type.startsWith("tool-") && typeof part.toolCallId === "string"
}

/** toolCallIds of top-level tool parts in "input-streaming" whose input is no longer coming. */
export function supersededToolInputIds(parts: readonly any[], messageIsStreaming: boolean): Set<string> {
  const ids = new Set<string>()
  let liveId: string | null = null
  if (messageIsStreaming) {
    for (let i = parts.length - 1; i >= 0; i--) {
      const part = parts[i]
      if (!part || part.type === "step-start" || isNestedToolPart(part)) continue
      if (isToolPart(part) && part.state === "input-streaming") liveId = part.toolCallId
      break
    }
  }
  for (const part of parts) {
    if (!isToolPart(part) || isNestedToolPart(part) || part.state !== "input-streaming") continue
    if (part.toolCallId !== liveId) ids.add(part.toolCallId)
  }
  return ids
}
