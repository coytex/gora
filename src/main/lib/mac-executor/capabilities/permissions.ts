import { RejectionCode, uiTargetSchema, type CommandEnvelope, type UiTarget } from "../../../../shared/executor-protocol"
import type { PermissionProbe } from "../admission"
import type { EffectiveScope } from "../delegation"

export type MacPermission = "accessibility" | "screen-recording" | "automation" | "full-disk-access"
export type PermissionStatus = "granted" | "denied" | "unknown"

const SETTINGS: Readonly<Record<MacPermission, string>> = Object.freeze({
  accessibility: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
  "screen-recording": "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
  automation: "x-apple.systempreferences:com.apple.preference.security?Privacy_Automation",
  "full-disk-access": "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles",
})

export interface PermissionObservation {
  permission: MacPermission
  status: PermissionStatus
  settings: string
  bundleId?: string
}
export type PermissionResult = { ok: true } | {
  ok: false
  code: RejectionCode.PERMISSION_MISSING
  permission: MacPermission
  settings: string
  bundleId?: string
}

export interface PermissionsOptions {
  systemPreferences?: {
    isTrustedAccessibilityClient(prompt: false): unknown
    getMediaAccessStatus(mediaType: "screen"): unknown
  }
  /**
   * Trusted, synchronous local adapter: observe Apple Events authorization for
   * this target's benign name query without asking the user. Return a status
   * string, or {errorNumber:-1743} for denied. Never launch a prompting query
   * here; if a non-prompting observation is unavailable, return "unknown".
   */
  probeAutomation?: (bundleId: string, options: Readonly<{ query: "name"; askUserIfNeeded: false }>) => unknown
  /** Trusted local read-only TCC probe; return "granted", "denied" or "unknown". */
  probeFullDiskAccess?: () => unknown
  /**
   * Trusted local backend policy, never command args. Native CGEvent/AX actions
   * do not require Apple Events; an osascript backend must return true for its
   * target-app operations. Missing policy means native operations only.
   * A throwing, asynchronous or malformed policy fails closed.
   */
  requiresAutomation?: (command: CommandEnvelope, scope: EffectiveScope) => unknown
  /**
   * Trusted local path/backend policy, never command args. Ordinary files do
   * not all require Full Disk Access. Return true for protected operations;
   * unknown, errors and asynchronous results fail closed. The files capability
   * must also propagate access failures at the actual filesystem boundary.
   */
  requiresFullDiskAccess?: (command: CommandEnvelope, scope: EffectiveScope) => unknown
  shell?: { openExternal(url: string): Promise<unknown> }
}

const AUTOMATION_QUERY = Object.freeze({ query: "name" as const, askUserIfNeeded: false as const })
const missing = ({ permission, settings, bundleId }: PermissionObservation): PermissionResult => ({
  ok: false, code: RejectionCode.PERMISSION_MISSING, permission, settings,
  ...(bundleId !== undefined ? { bundleId } : {}),
})

function observeValue(probe: (() => unknown) | undefined): unknown {
  try {
    const value = probe?.()
    // An accidentally async dependency must neither authorize synchronous
    // admission nor leave a rejected Promise unhandled in the main process.
    if (value instanceof Promise) { void value.catch(() => {}); return undefined }
    return value
  } catch (error) {
    // -1743 is the macOS errAEEventNotPermitted error. Other failures are
    // unavailable observations, not evidence that TCC granted access.
    try { if ((error as { errorNumber?: unknown } | undefined)?.errorNumber === -1743) return "denied" } catch { /* Unknown. */ }
    return undefined
  }
}

function status(value: unknown): PermissionStatus {
  if (value === "granted") return "granted"
  if (value === "denied" || value === "restricted") return "denied"
  try { if ((value as { errorNumber?: unknown } | undefined)?.errorNumber === -1743) return "denied" } catch { /* Unknown. */ }
  return "unknown"
}

/**
 * Non-prompting, synchronous admission/preflight. No Electron import, default
 * subprocess, filesystem probe or Settings opener exists in this module.
 * inspect() returns the exact owner-facing descriptor for a failed check;
 * check() implements admission.ts's deliberately synchronous PermissionProbe.
 * This checks permissions only; it does not replace grant or target admission.
 */
export class MacPermissions implements PermissionProbe {
  readonly #options: PermissionsOptions

  constructor(options: PermissionsOptions = {}) {
    this.#options = { ...options }
  }

  check(command: CommandEnvelope, scope: EffectiveScope): boolean {
    return this.inspect(command, scope).ok
  }

  inspect(command: CommandEnvelope, scope: EffectiveScope): PermissionResult {
    try { return this.#inspect(command, scope) } catch {
      return missing(this.#observation("accessibility", "unknown"))
    }
  }

  #inspect(command: CommandEnvelope, scope: EffectiveScope): PermissionResult {
    const fullDiskRequired = this.#policy(this.#options.requiresFullDiskAccess, command, scope)
    if (fullDiskRequired === "unknown") return missing(this.#observation("full-disk-access", "unknown"))
    if (fullDiskRequired) {
      const observation = this.#probe("full-disk-access")
      if (observation.status !== "granted") return missing(observation)
    }
    if (["ui.click", "ui.move", "ui.scroll", "ui.type", "ui.key", "ui.inspect"].includes(command.op)) {
      const observation = this.#probe("accessibility")
      if (observation.status !== "granted") return missing(observation)
    }
    if (command.op === "ui.screenshot" || command.op === "ui.stream.start") {
      const observation = this.#probe("screen-recording")
      if (observation.status !== "granted") return missing(observation)
    }
    // Stopping an existing stream must remain possible after TCC revocation.
    if (command.op.startsWith("ui.") && command.op !== "ui.stream.stop") {
      const automationRequired = this.#policy(this.#options.requiresAutomation, command, scope)
      if (automationRequired !== false) {
        const bundleId = (command.args as { bundleId?: unknown })?.bundleId
        const target = uiTargetSchema.safeParse({ bundleId })
        const allowed = target.success && (
          scope.uiTargets?.some(allowed => allowed.bundleId === target.data.bundleId) === true ||
          (command.scope === "computer.full" && scope.scopes.includes("computer.full") && scope.uiTargets === undefined)
        )
        const observation = automationRequired === true && allowed
          ? this.#probe("automation", target.data.bundleId)
          : this.#observation("automation", "unknown", target.success ? target.data.bundleId : undefined)
        if (observation.status !== "granted") return missing(observation)
      }
    }
    return { ok: true }
  }

  /**
   * For the main-owned "Check permissions" settings action. Targets must come
   * from the owner's local selection, never unreviewed remote command args.
   * This reports every family without prompting or opening System Settings.
   */
  probeAll(targets: readonly UiTarget[] = []): PermissionObservation[] {
    const observations = [this.#probe("accessibility"), this.#probe("screen-recording")]
    const bounded = Array.isArray(targets) && targets.length <= 8 ? targets : []
    const seen = new Set<string>()
    for (const target of bounded) {
      const parsed = uiTargetSchema.safeParse(target)
      if (!parsed.success) { observations.push(this.#observation("automation", "unknown")); continue }
      if (seen.has(parsed.data.bundleId)) continue
      seen.add(parsed.data.bundleId)
      observations.push(this.#probe("automation", parsed.data.bundleId))
    }
    if (!bounded.length) observations.push(this.#observation("automation", "unknown"))
    observations.push(this.#probe("full-disk-access"))
    return observations
  }

  /**
   * Wire only to a trusted, local owner Settings action, never a remote command
   * dispatcher. The ownerInitiated marker is a call-site contract, not an IPC
   * authorization token; sender validation remains the main process's duty.
   * Only a fixed deep link can reach the injected Electron shell boundary.
   */
  async openSettingsFromOwner(permission: MacPermission, action: { ownerInitiated: true }): Promise<{ ok: boolean }> {
    if (action?.ownerInitiated !== true || !Object.hasOwn(SETTINGS, permission) || !this.#options.shell) return { ok: false }
    try {
      await this.#options.shell.openExternal(SETTINGS[permission])
      return { ok: true }
    } catch { return { ok: false } }
  }

  #policy(policy: PermissionsOptions["requiresAutomation"], command: CommandEnvelope, scope: EffectiveScope): boolean | "unknown" {
    if (!policy) return false
    const result = observeValue(() => policy(command, scope))
    return result === true ? true : result === false ? false : "unknown"
  }

  #observation(permission: MacPermission, result: PermissionStatus, bundleId?: string): PermissionObservation {
    return { permission, status: result, settings: SETTINGS[permission], ...(bundleId !== undefined ? { bundleId } : {}) }
  }

  #probe(permission: MacPermission, bundleId?: string): PermissionObservation {
    let result: PermissionStatus
    switch (permission) {
      case "accessibility": {
        const value = observeValue(() => this.#options.systemPreferences?.isTrustedAccessibilityClient(false))
        result = value === true ? "granted" : value === false ? "denied" : "unknown"
        break
      }
      case "screen-recording": result = status(observeValue(() => this.#options.systemPreferences?.getMediaAccessStatus("screen"))); break
      case "automation": result = bundleId ? status(observeValue(() => this.#options.probeAutomation?.(bundleId, AUTOMATION_QUERY))) : "unknown"; break
      case "full-disk-access": result = status(observeValue(this.#options.probeFullDiskAccess)); break
    }
    return this.#observation(permission, result, bundleId)
  }
}
