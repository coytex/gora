import { randomUUID } from "node:crypto"
import { operationArgsSchemas, type CommandEnvelope } from "../../../../shared/executor-protocol"
import type { PermissionProbe } from "../admission"
import type { ExecutorCapabilityContext } from "../connection"
import type { EffectiveScope, DelegationVerifier } from "../delegation"
import type { GrantStore } from "../grant-store"
import { checkCapabilityAuthority } from "./authority"
import type { ExecutorAuditSink } from "../audit"
import { auditCapabilityOutcome } from "./outcome-audit"

export interface ExecutorAppWindow { id: number; bundleId: string; x: number; y: number; width: number; height: number; pid?: number; layer?: number; ownProcess?: boolean }
export interface NativeUiAdapter {
  windows(signal?: AbortSignal): Promise<ExecutorAppWindow[]>
  click(window: ExecutorAppWindow, x: number, y: number, signal?: AbortSignal): Promise<void>
  screenshot(window: ExecutorAppWindow | undefined, signal?: AbortSignal): Promise<{ bytes: Buffer; width: number; height: number }>
  input?(window: ExecutorAppWindow, action: { op: string; args: Record<string, unknown> }, signal?: AbortSignal): Promise<unknown>
}
export interface UiCapabilityOptions {
  grants: Pick<GrantStore, "getStatus" | "registerOwnedWork">; delegations?: DelegationVerifier
  permissions: PermissionProbe; native: NativeUiAdapter; excludedBundleIds?: string[]
  audit?: Pick<ExecutorAuditSink, "record">
}
const SYSTEM_WINDOWS = new Set(["com.apple.systempreferences", "com.apple.SecurityAgent", "com.apple.loginwindow", "com.apple.keychainaccess", "com.apple.CoreServicesUIAgent", "com.apple.AuthorizationHost", "com.gora.desktop", "com.electron"])
export class UiCapability {
  readonly #streams = new Map<string, { grantId: string; bundleId?: string; stop(): void }>()
  readonly #pauses = new Set<string>()
  readonly #operations = new Set<AbortController>()
  #generation = 0
  constructor(readonly options: UiCapabilityOptions) {}
  get paused(): boolean { return this.#pauses.size > 0 }
  async pause(context: { grantId: string; commandId: string }): Promise<void> { this.#pauses.add(`${context.grantId}:${context.commandId}`); ++this.#generation; for (const operation of this.#operations) operation.abort(); for (const stream of this.#streams.values()) stream.stop(); this.#streams.clear() }
  async resume(context: { grantId: string; commandId: string; resumeAllowed: boolean }): Promise<void> { this.#pauses.delete(`${context.grantId}:${context.commandId}`) }
  async execute(command: CommandEnvelope, scope: EffectiveScope, context?: ExecutorCapabilityContext): Promise<{ ok: boolean; code?: string; data?: unknown }> {
    const controller = new AbortController(), generation = this.#generation
    const status = this.options.grants.getStatus(command.grantId), grant = status.ok ? status.grant.grant : undefined, started = performance.now()
    const abort = () => controller.abort()
    let finish!: () => void, unregister = () => {}
    const completed = new Promise<void>(resolve => { finish = resolve })
    if (status.ok) unregister = this.options.grants.registerOwnedWork(command.grantId, { id: `ui-command:${command.commandId}`, kind: "ui-session", stop: async () => { controller.abort(); await completed; return { outcome: "ABORTED" } } })
    context?.signal.addEventListener("abort", abort, { once: true }); if (context?.signal.aborted) abort()
    this.#operations.add(controller)
    try {
      let result: { ok: boolean; code?: string; data?: unknown }
      try { result = await this.#execute(command, scope, { ...context, signal: controller.signal, emit: context?.emit ?? (() => {}) }, generation) } catch { result = { ok: false, code: controller.signal.aborted ? "ABORTED" : "UI_FAILED" } }
      await auditCapabilityOutcome(this.options.audit, grant, command, result, performance.now() - started)
      return result
    }
    finally { this.#operations.delete(controller); context?.signal.removeEventListener("abort", abort); unregister(); finish() }
  }
  async #execute(command: CommandEnvelope, scope: EffectiveScope, context: ExecutorCapabilityContext, generation: number): Promise<{ ok: boolean; code?: string; data?: unknown }> {
    let retired = false
    const check = () => retired || generation !== this.#generation || context.signal.aborted ? "ABORTED" : this.paused ? "OWNER_HANDOFF" : checkCapabilityAuthority(this.options.grants, command, scope, this.options.delegations) ?? (!this.options.permissions.check(command, scope) ? "PERMISSION_MISSING" : undefined)
    const rejection = check(); if (rejection) return { ok: false, code: rejection }
    if (!command.op.startsWith("ui.") || !["ui.app", "computer.full"].includes(command.scope) || !operationArgsSchemas[command.op].safeParse(command.args).success) return { ok: false, code: "SCOPE_DENIED" }
    const bundleId = (command.args as { bundleId?: string }).bundleId
    if (bundleId && (SYSTEM_WINDOWS.has(bundleId.toLowerCase()) || [...SYSTEM_WINDOWS].some(s => s.toLowerCase() === bundleId.toLowerCase()) || this.options.excludedBundleIds?.includes(bundleId))) return { ok: false, code: "TARGET_NOT_ALLOWED" }
    if ((command.scope === "ui.app" || scope.uiTargets) && !scope.uiTargets?.some(target => target.bundleId === bundleId)) return { ok: false, code: "TARGET_NOT_ALLOWED" }
    try {
      if (command.op === "ui.stream.stop") {
        const stream = this.#streams.get(command.args.streamId)
        if (!stream || stream.grantId !== command.grantId || stream.bundleId !== bundleId) return { ok: false, code: "TARGET_NOT_ALLOWED" }
        stream.stop(); this.#streams.delete(command.args.streamId); return { ok: true }
      }
      const inventory = await this.options.native.windows(context?.signal)
      const windows = inventory.filter(w => !w.ownProcess && ![...SYSTEM_WINDOWS, ...(this.options.excludedBundleIds ?? [])].some(s => s.toLowerCase() === w.bundleId.toLowerCase()) && (!bundleId || w.bundleId === bundleId))
      const fullScreen = command.scope === "computer.full" && !bundleId && ["ui.screenshot", "ui.stream.start"].includes(command.op)
      const point = command.args as { x?: number; y?: number }
      const window = ["ui.click", "ui.move", "ui.scroll"].includes(command.op) ? windows.find(w => point.x! >= w.x && point.y! >= w.y && point.x! < w.x + w.width && point.y! < w.y + w.height) : windows[0]
      if (!window && !fullScreen) return { ok: false, code: "TARGET_NOT_ALLOWED" }
      const after = check(); if (after) return { ok: false, code: after }
      if (command.op === "ui.click") { await this.options.native.click(window!, command.args.x, command.args.y, context.signal); const after = check(); return after ? { ok: false, code: after } : { ok: true } }
      if (["ui.move", "ui.scroll", "ui.type", "ui.key", "ui.inspect"].includes(command.op)) {
        if (!window || !this.options.native.input) return { ok: false, code: "UI_UNAVAILABLE" }
        const data = await this.options.native.input(window, { op: command.op, args: command.args }, context?.signal)
        const after = check(); return after ? { ok: false, code: after } : { ok: true, data }
      }
      let frameCount = 0, frameBytes = 0, firstAt = 0, lastAt = 0
      const screenStatus = this.options.grants.getStatus(command.grantId), screenGrant = screenStatus.ok ? screenStatus.grant.grant : undefined
      const auditScreen = () => {
        const grant = screenGrant
        if (!grant || !frameCount) return
        try { void this.options.audit?.record({ event: "screen.session", serverId: grant.serverId, profileId: grant.profileId, deviceId: grant.deviceId, grantId: command.grantId, commandId: command.commandId, taskId: command.taskId, runId: command.runId, scope: command.scope, commandClass: command.op, frames: frameCount, bytesOut: frameBytes, durationMs: lastAt - firstAt }).catch(() => {}) } catch { /* Pixels never enter audit. */ }
      }
      const capture = async (seq: number) => {
        if (check()) throw new Error("Authority ended")
        const inventory = await this.options.native.windows(context?.signal)
        const current = window && inventory.find(w => w.id === window.id && w.bundleId === window.bundleId)
        if ((!current && !fullScreen) || check() || (fullScreen && inventory.some(w => ["com.apple.SecurityAgent", "com.apple.loginwindow", "com.apple.AuthorizationHost", "com.apple.CoreServicesUIAgent"].includes(w.bundleId)))) throw new Error("Window ended or native owner prompt active")
        const frame = await this.options.native.screenshot(fullScreen ? undefined : current, context?.signal)
        if (check() || frame.width > 1280 || frame.bytes.byteLength > 1.5 * 1024 * 1024) throw new Error("Frame refused")
        const ts = Date.now(); if (!frameCount) firstAt = ts; lastAt = ts; frameCount++; frameBytes += frame.bytes.byteLength
        context?.emitScreen?.({ kind: "screen.frame", commandId: command.commandId, grantId: command.grantId, seq, ts, bytes: frame.bytes.toString("base64url") })
        // Window bounds (screen points) let the agent map image pixels to ui.click coordinates.
        return { width: frame.width, height: frame.height, ...(current && !fullScreen ? { window: { x: current.x, y: current.y, width: current.width, height: current.height } } : {}) }
      }
      if (command.op === "ui.screenshot") { const data = await capture(1); auditScreen(); return { ok: true, data } }
      if (this.#streams.size >= 4) return { ok: false, code: "SCREEN_STREAM_LIMIT" }
      const streamId = randomUUID(); let stopped = false, busy = false, seq = 0
      const stop = () => { if (stopped) return; retired = true; stopped = true; clearInterval(timer); this.#streams.delete(streamId); unregister(); auditScreen() }
      const unregister = this.options.grants.registerOwnedWork(command.grantId, { id: `ui:${streamId}`, kind: "stream", stop: () => { stop(); return { outcome: "ABORTED" } } })
      const timer = setInterval(() => { if (busy || stopped) return; busy = true; void capture(++seq).catch(stop).finally(() => { busy = false }) }, 500); timer.unref?.()
      this.#streams.set(streamId, { grantId: command.grantId, bundleId, stop }); await capture(++seq)
      return { ok: true, data: { streamId } }
    } catch { return { ok: false, code: check() ?? "UI_FAILED" } }
  }
}
