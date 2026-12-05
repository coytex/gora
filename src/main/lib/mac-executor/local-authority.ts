import { isStandingGrant, type Grant } from "../../../shared/executor-protocol"
import type { ExecutorGrantView } from "../../../shared/executor-protocol/local-api"
import type { GrantStore } from "./grant-store"

/** Synchronous local invalidation always precedes best-effort network notices. */
export class ExecutorLocalAuthority {
  constructor(readonly store: GrantStore, readonly notify?: (id: string) => void) {}
  stop(grantId?: string, filter: (grant: Grant) => boolean = () => true): void {
    const ids = grantId ? [grantId] : this.store.snapshots().filter(g => g.state !== "ended" && filter(g.grant)).map(g => g.grant.grantId)
    for (const id of ids) this.store.revoke(id)
    for (const id of ids) try { this.notify?.(id) } catch { /* Local revoke already succeeded. */ }
  }
  grants(): ExecutorGrantView[] { return this.store.snapshots().map(g => ({ grantId: g.grant.grantId, taskId: g.grant.taskId, runId: g.grant.runId, chatId: g.grant.chatId, agentPath: [...g.grant.lineageRoot], scopes: [...g.grant.scopes], state: g.state, remainingMs: g.remainingMs, ...(g.endReason ? { endReason: g.endReason } : {}), ...(isStandingGrant(g.grant) ? { standing: true } : {}) })) }
}
