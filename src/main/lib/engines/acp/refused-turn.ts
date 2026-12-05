/**
 * An ACP turn that ended with no content and no error of its own: for Kimi the CLI's session log says why (a refused request,
 * a quota). Returns the error chunk to show, after recording a usage limit when the text is one; null for any other engine or
 * when the log has no failed request of this turn (the generic empty-answer text is used then).
 */
import type { UIMessageChunk } from "../../claude/types"
import { limitErrorDebugInfo } from "../../usage-limits/errors"
import { recordRunLimitError } from "../../usage-limits/runtime"
import { kimiTurnErrorText, readKimiTurnError, type KimiTurnError } from "./kimi-turn-error"

export interface RefusedTurnDeps {
  read: (sessionId: string | null | undefined, sinceMs: number) => KimiTurnError | null
  limitInfo: typeof limitErrorDebugInfo
  record: typeof recordRunLimitError
}

const DEFAULT_DEPS: RefusedTurnDeps = { read: readKimiTurnError, limitInfo: limitErrorDebugInfo, record: recordRunLimitError }

export function refusedTurnChunk(engine: string, sessionId: string | null | undefined, sinceMs: number, deps: RefusedTurnDeps = DEFAULT_DEPS): UIMessageChunk | null {
  if (engine !== "kimi") return null
  const refused = deps.read(sessionId, sinceMs)
  if (!refused) return null
  const limit = deps.limitInfo(`${refused.name ?? ""} ${refused.message}`, "kimi")
  if (limit.limit) deps.record(engine, limit.limit)
  return { type: "error", errorText: kimiTurnErrorText(refused), ...(limit.limit ? { debugInfo: { category: "USAGE_LIMIT", ...limit } } : {}) } as UIMessageChunk
}
