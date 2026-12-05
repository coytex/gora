import { iosExecArgsSchema, type CommandEnvelope } from "../../../../shared/executor-protocol"
import type { ExecutorCapabilityContext } from "../connection"
import type { DelegationVerifier, EffectiveScope } from "../delegation"
import type { GrantStore } from "../grant-store"
import type { ExecutorAuditSink } from "../audit"
import type { IosSimulatorService } from "../../ios-simulator/service"
import { checkCapabilityAuthority } from "./authority"
import { auditCapabilityOutcome } from "./outcome-audit"

export interface IosCapabilityOptions {
  grants: Pick<GrantStore, "getStatus">
  delegations?: DelegationVerifier
  service: Pick<IosSimulatorService, "exec">
  isPaused?(): boolean
  audit?: Pick<ExecutorAuditSink, "record">
}

type Result = { ok: boolean; code?: string; data?: unknown; message?: string }

/**
 * `ios.simulator`: the agent drives the iOS Simulator of this Mac through typed actions (simctl / idb), nothing else. There is no way to
 * name a program, a path or a shell line; builds arrive through the capability's own inbox. The scope is never issued without the owner's
 * approval card, and a per-run grant stops with its run like every other.
 */
export class IosCapability {
  constructor(readonly options: IosCapabilityOptions) {}

  async execute(command: CommandEnvelope, scope: EffectiveScope, context?: ExecutorCapabilityContext): Promise<Result> {
    const status = this.options.grants.getStatus(command.grantId)
    const grant = status.ok ? status.grant.grant : undefined
    const started = performance.now()
    let result: Result
    try { result = await this.#execute(command, scope, context) } catch { result = { ok: false, code: context?.signal.aborted ? "ABORTED" : "IOS_FAILED" } }
    await auditCapabilityOutcome(this.options.audit, grant, command, result, performance.now() - started)
    return result
  }

  async #execute(command: CommandEnvelope, scope: EffectiveScope, context?: ExecutorCapabilityContext): Promise<Result> {
    const denied = () => context?.signal.aborted ? "ABORTED" : this.options.isPaused?.() ? "OWNER_HANDOFF" : checkCapabilityAuthority(this.options.grants, command, scope, this.options.delegations)
    const rejection = denied()
    if (rejection) return { ok: false, code: rejection }
    if (command.op !== "ios.exec" || command.scope !== "ios.simulator") return { ok: false, code: "SCOPE_DENIED" }
    const args = iosExecArgsSchema.safeParse(command.args)
    if (!args.success) return { ok: false, code: "SCOPE_DENIED" }
    const outcome = await this.options.service.exec(args.data, context?.signal, command.grantId)
    const after = denied()
    if (after) return { ok: false, code: after }
    return outcome.ok ? { ok: true, data: outcome.data } : { ok: false, code: outcome.code, ...(outcome.message ? { message: outcome.message } : {}) }
  }
}
