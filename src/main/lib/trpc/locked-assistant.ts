/**
 * Data-dependent half of the locked-assistant scope (the procedure list is in
 * `src/shared/agent-scopes.ts`): a phone's lock-screen token reaches only its
 * own sub-chat, and starts only locked turns there.
 */
import { TRPCError } from "@trpc/server"
import { LOCKED_ASSISTANT_SCOPE } from "../../../shared/agent-scopes"
import type { CallerIdentity } from "./index"

/** The bound sub-chat of a locked-assistant caller, or null for every other caller. */
export function lockedAssistantSubChat(identity: CallerIdentity): string | null {
  if (identity.kind !== "agent" || !identity.scopes.includes(LOCKED_ASSISTANT_SCOPE)) return null
  // A locked scope without a binding is never valid: refuse rather than widen.
  if (!identity.lockedSubChatId) throw new TRPCError({ code: "FORBIDDEN", message: "Locked-assistant token has no sub-chat" })
  return identity.lockedSubChatId
}

/** Throws FORBIDDEN when a locked-assistant caller touches any sub-chat but its own. */
export function assertLockedAssistantSubChat(identity: CallerIdentity, subChatId: string | null | undefined): void {
  const bound = lockedAssistantSubChat(identity)
  if (bound !== null && subChatId !== bound) {
    throw new TRPCError({ code: "FORBIDDEN", message: "Locked-assistant token is limited to its lock-screen chat" })
  }
}
