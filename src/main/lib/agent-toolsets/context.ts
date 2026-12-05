/**
 * What an agent's next turn is told about its Студия requests and jobs that ended meanwhile (a result posted, a request the
 * owner declined, a failure). Light: reads kv only; the lines are written by studio/agent.ts.
 */
import { kv } from "../db/kv"
import { readAgentContext } from "../studio/agent"

/** Lines for the turn of `chatId`; `commit()` once the turn took them, `release()` when it did not run. Null when there are none. */
export function pendingStudioContext(chatId: string): { text: string; commit(): void; release(): void } | null {
  try {
    return readAgentContext({ get: (key) => kv.get(key), set: (key, value) => (value === null ? kv.remove(key) : kv.set(key, value)) }, chatId)
  } catch (error) {
    console.warn("[studio-agent] context not read:", error instanceof Error ? error.message : error)
    return null
  }
}
