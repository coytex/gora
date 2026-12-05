import { isStandingGrant, previewExecArgsSchema, type CommandEnvelope } from "../../../../shared/executor-protocol"
import type { ExecutorCapabilityContext } from "../connection"
import type { DelegationVerifier, EffectiveScope } from "../delegation"
import type { GrantStore } from "../grant-store"
import type { ExecutorAuditSink } from "../audit"
import type { PreviewDriver } from "../../preview-tools/desktop-driver"
import { checkCapabilityAuthority } from "./authority"
import { auditCapabilityOutcome } from "./outcome-audit"

export interface PreviewCapabilityOptions {
  grants: Pick<GrantStore, "getStatus">
  delegations?: DelegationVerifier
  driver: PreviewDriver
  isPaused?(): boolean
  audit?: Pick<ExecutorAuditSink, "record">
}

type Result = { ok: boolean; code?: string; data?: unknown; message?: string }

/**
 * `ui.preview`: the agent drives the Preview panel of this app, nothing else. It has no way to name a window,
 * a URL outside localhost or a script: the driver (DesktopPreviewDriver) only knows the typed actions of
 * `preview.exec`, and a per-run grant is bound to the chat it was issued for.
 */
export class PreviewCapability {
  constructor(readonly options: PreviewCapabilityOptions) {}

  async execute(command: CommandEnvelope, scope: EffectiveScope, context?: ExecutorCapabilityContext): Promise<Result> {
    const status = this.options.grants.getStatus(command.grantId)
    const grant = status.ok ? status.grant.grant : undefined
    const started = performance.now()
    let result: Result
    try { result = await this.#execute(command, scope, context) } catch { result = { ok: false, code: context?.signal.aborted ? "ABORTED" : "PREVIEW_FAILED" } }
    await auditCapabilityOutcome(this.options.audit, grant, command, result, performance.now() - started)
    return result
  }

  async #execute(command: CommandEnvelope, scope: EffectiveScope, context?: ExecutorCapabilityContext): Promise<Result> {
    const denied = () => context?.signal.aborted ? "ABORTED" : this.options.isPaused?.() ? "OWNER_HANDOFF" : checkCapabilityAuthority(this.options.grants, command, scope, this.options.delegations)
    const rejection = denied()
    if (rejection) return { ok: false, code: rejection }
    if (command.op !== "preview.exec" || command.scope !== "ui.preview") return { ok: false, code: "SCOPE_DENIED" }
    const args = previewExecArgsSchema.safeParse(command.args)
    if (!args.success) return { ok: false, code: "SCOPE_DENIED" }
    const status = this.options.grants.getStatus(command.grantId)
    // A per-run grant belongs to one chat. (A standing grant belongs to the owner; the server still names the chat from the run.)
    if (!status.ok || (!isStandingGrant(status.grant.grant) && status.grant.grant.chatId !== args.data.chatId)) return { ok: false, code: "SCOPE_DENIED" }
    const outcome = await this.options.driver.exec(args.data, context?.signal)
    const after = denied()
    if (after) return { ok: false, code: after }
    return outcome.ok ? { ok: true, data: outcome.data } : { ok: false, code: outcome.code, ...(outcome.message ? { message: outcome.message } : {}) }
  }
}
