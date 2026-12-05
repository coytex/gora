import type { UIMessageChunk } from "./types"

/** Retain failed tool receipts so a restored conversation can show recovery UI. */
export function persistClaudeToolError(
  parts: any[],
  chunk: Extract<UIMessageChunk, { type: "tool-output-error" }>,
): boolean {
  const part = parts.find((candidate) =>
    candidate.type?.startsWith("tool-") && candidate.toolCallId === chunk.toolCallId,
  )
  if (!part) return false

  let output: unknown = chunk.errorText
  try { output = JSON.parse(chunk.errorText) } catch { /* Plain errors remain text. */ }
  part.state = "output-error"
  part.endedAt = Date.now()
  part.isError = true
  part.errorText = chunk.errorText
  part.result = output
  part.output = output
  return true
}
