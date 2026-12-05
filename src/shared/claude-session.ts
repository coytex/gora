import { isEngineAnswer } from "./service-jobs"

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const CLAUDE_ALIAS = /^(?:opus|sonnet|haiku|fable)(?:[- _]?\d+(?:[.-]\d+)*)?$/i

/** Native session IDs are provider-owned; fallback IDs cannot prove ownership. */
export function claudeResumeSessionId(
  messages: readonly any[],
  _requested?: string,
  _stored?: string,
): string | undefined {
  let latest: any
  for (let index = messages.length - 1; index >= 0; index--) {
    if (isEngineAnswer(messages[index])) {
      latest = messages[index]
      break
    }
  }
  const metadata = latest?.metadata
  if (!metadata || typeof metadata !== "object") return undefined
  const sessionId = metadata.sessionId
  if (typeof sessionId !== "string" || !UUID.test(sessionId)) return undefined

  if (metadata.provider !== undefined) {
    return metadata.provider === "claude-code" || metadata.provider === "claude" ? sessionId : undefined
  }
  const model = metadata.model
  const claudeModel = typeof model === "string" && (/^claude-/i.test(model) || CLAUDE_ALIAS.test(model))
  const claudeCost = typeof metadata.totalCostUsd === "number"
  const claudeRollback = typeof metadata.sdkMessageUuid === "string" && UUID.test(metadata.sdkMessageUuid)
  return claudeModel || claudeCost || claudeRollback ? sessionId : undefined
}
