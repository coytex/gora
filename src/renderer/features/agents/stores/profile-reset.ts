/**
 * In-memory state that belongs to one profile (server-runtime slice S10,
 * plan §6.3 "In-memory stores"). When the runtime target's profile changes,
 * nothing from the previous profile may be shown or sent again; persisted
 * state is already namespaced by `getProfileKey()`.
 */
import { useEffect } from "react"
import { onProfileKeyChanged } from "../../../lib/runtime-target"
import { agentChatStore } from "./agent-chat-store"
import { useAgentSubChatStore } from "./sub-chat-store"
import { useMessageQueueStore } from "./message-queue-store"
import { clearAllCaches } from "./message-store"

/**
 * Clear profile-bound in-memory stores. Never cancels a run: Chat objects are
 * detached without `transport.cleanup()` (which would ask the main process to
 * tear down the provider session), queues are dropped unsent.
 */
export function resetProfileBoundStores(): void {
  // detachAll also drops every sub-chat status record (stores/sub-chat-status).
  agentChatStore.detachAll()
  useAgentSubChatStore.getState().reset()
  useMessageQueueStore.setState({ queues: {}, queueSentTriggers: {} })
  clearAllCaches()
}

/** Mount once (App): reset the stores whenever the profile key changes. */
export function useResetStoresOnProfileChange(): void {
  useEffect(
    () =>
      onProfileKeyChanged((next, previous) => {
        console.log(`[runtime-target] profile changed ${previous} → ${next}; clearing in-memory stores`)
        resetProfileBoundStores()
      }),
    [],
  )
}
