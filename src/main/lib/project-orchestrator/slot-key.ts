import { getLocalCodingAgent } from "../local-coding-agents"
import { engineSlotKey, localApiBaseUrlOf } from "./concurrency"

export { localApiBaseUrlOf }

/** The slot an engine's work counts against (a local model: its server's host and port). */
export function slotKeyOf(provider: string): string {
  return engineSlotKey(provider, id => getLocalCodingAgent(id)?.baseUrl ?? localApiBaseUrlOf(id))
}
