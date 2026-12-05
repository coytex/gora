import type { InstallCapability, InstallResult } from "./capabilities/install"
import { RejectionCode } from "../../../shared/executor-protocol"

interface Handoff {
  id: string; grantId: string; application: string
  owner: Pick<InstallCapability, "runOwnerHandoff" | "finishOwnerPauseFromOwner" | "releaseOwnerHandoff">
  signal: AbortSignal; running: boolean; settled: boolean
  resolve(result: InstallResult): void; removeAbort(): void
}

/** The owner UI and originating remote command share one result promise.
 * Unknown OS effects retain their original capability instance across reconnect
 * until the owner has observed completion; changing servers cannot hide them. */
export class OwnerInstallHandoffs {
  readonly #entries = new Map<string, Handoff>()
  constructor(readonly changed: () => void) {}
  views() { return [...this.#entries.values()].map(({ id, grantId, application }) => ({ id, grantId, application })) }
  wait(input: Pick<Handoff, "id" | "grantId" | "application" | "owner" | "signal">): Promise<InstallResult> {
    if (this.#entries.has(input.id)) return Promise.resolve({ ok: false, code: RejectionCode.REPLAY_REJECTED })
    return new Promise(resolve => {
      const abort = () => {
        this.#settle(entry, { ok: false, code: RejectionCode.GRANT_REVOKED })
        if (!entry.running) void entry.owner.releaseOwnerHandoff(entry.id).then(() => { this.#entries.delete(entry.id); this.changed() }, () => this.changed())
        this.changed()
      }
      const entry: Handoff = { ...input, running: false, settled: false, resolve, removeAbort: () => input.signal.removeEventListener("abort", abort) }
      this.#entries.set(input.id, entry); input.signal.addEventListener("abort", abort, { once: true })
      if (input.signal.aborted) abort(); else this.changed()
    })
  }
  async run(id: string): Promise<InstallResult | undefined> {
    const entry = this.#entries.get(id); if (!entry || entry.running) return undefined
    entry.running = true
    let result: InstallResult
    try { result = await entry.owner.runOwnerHandoff(id, { ownerInitiated: true }) } catch { result = { ok: false, code: RejectionCode.UNCANCELLABLE } }
    entry.running = false; this.#settle(entry, result)
    if (result.ok || result.code !== "UNCANCELLABLE") this.#entries.delete(id)
    this.changed(); return result
  }
  async dismiss(id: string): Promise<void> {
    const entry = this.#entries.get(id); if (!entry || entry.running) return
    await entry.owner.finishOwnerPauseFromOwner(id, { ownerInitiated: true })
    await entry.owner.releaseOwnerHandoff(id)
    this.#settle(entry, { ok: false, code: RejectionCode.SCOPE_DENIED }); this.#entries.delete(id); this.changed()
  }
  #settle(entry: Handoff, result: InstallResult): void { if (entry.settled) return; entry.settled = true; entry.removeAbort(); entry.resolve(result) }
}
