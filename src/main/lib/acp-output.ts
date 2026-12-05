/** Bookkeeping alone is not a response and must not disable stale-session recovery. */
export function isAcpOutputChunk(chunk: any): boolean {
  if (chunk?.type === "text-delta" || chunk?.type === "reasoning-delta") return typeof chunk.delta === "string" && chunk.delta.trim().length > 0
  return ["tool-input-available", "tool-output-available", "tool-output-error", "tool-approval-request", "file"].includes(chunk?.type)
}
export function hasAcpAssistantOutput(message: any): boolean {
  return Array.isArray(message?.parts) && message.parts.some((part: any) =>
    ((part?.type === "text" || part?.type === "reasoning") && typeof part.text === "string" && part.text.trim().length > 0) ||
    (typeof part?.type === "string" && (part.type.startsWith("tool-") || part.type === "dynamic-tool") && part.state !== "input-streaming") || part?.type === "file")
}
/** A synthetic empty-response error must also change the terminal receipt. */
export function acpErrorFinish(chunk?: any): any {
  return { ...(chunk ?? {}), type: "finish", finishReason: "error",
    messageMetadata: { ...(chunk?.messageMetadata ?? {}), resultSubtype: "error" } }
}
