/**
 * State and actions of Settings → Devices & access (device roles).
 *
 * Framework-free like `./server-runtime-controller.ts`: the settings page
 * subscribes with `useSyncExternalStore`, tests drive it with a fake
 * `DeviceAccessApi` and render the view from its snapshots.
 *
 * The server decides everything (roles, the last-owner guard, owner-only
 * changes); this module only shapes calls and keeps the screen honest:
 * management controls exist only when `runtime.access.me` says the caller is
 * an owner, and the last owner's role picker and revoke action are disabled.
 */
import {
  AREA_ACCESS_LEVELS,
  DEVICE_AREAS,
  DEVICE_FILE_SCOPES,
  DEVICE_ROLE_PRESETS,
  OWNER_ONLY_WRITE_AREAS,
  normalizePermissions,
  normalizeRole,
  permissionsOf,
  type AreaAccess,
  type DeviceArea,
  type DeviceFileScope,
  type DevicePermissions,
  type DeviceRole,
  type DeviceRolePreset,
} from "../../../../shared/device-roles"

/** The slice of `runtimeTarget.access.*` / `runtimeTarget.agentTokens.*` the screen uses. */
export interface DeviceAccessApi {
  me(): Promise<unknown>
  overview(): Promise<unknown>
  setRole(input: SetRoleInput): Promise<unknown>
  rename(input: { deviceId: string; label: string }): Promise<unknown>
  disconnect(input: { deviceId: string }): Promise<unknown>
  revokeDevice(input: { deviceId: string }): Promise<unknown>
  revokeLockedAssistant(input: { deviceId: string }): Promise<unknown>
  revokeAgentToken(input: { tokenId: string }): Promise<unknown>
}

/** Exactly what `runtime.access.setRole` accepts. */
export interface SetRoleInput {
  deviceId: string
  role: { preset: DeviceRolePreset; permissions?: DevicePermissions }
}

export interface AccessSession {
  id: string
  connectedAt: number | null
  remoteAddress: string | null
  userAgent: string | null
}

export interface AccessDevice {
  id: string
  label: string
  platform: string
  createdAt: number | null
  lastSeenAt: number | null
  revokedAt: number | null
  current: boolean
  role: DeviceRole
  permissions: DevicePermissions
  sessions: AccessSession[]
}

/** An agent token or a phone's lock-screen token (read-only rows with a revoke action). */
export interface AccessToken {
  id: string
  name: string
  scopes: string[]
  /** Lock-screen tokens: the phone they belong to. */
  deviceId: string | null
  createdAt: number | null
  lastSeenAt: number | null
  expiresAt: number | null
  revokedAt: number | null
  sessions: AccessSession[]
}

/** Audit actions the server writes (`device_audit_log.action`). */
export const ACCESS_AUDIT_ACTIONS = ["role-changed", "renamed", "disconnected", "revoked", "paired", "pairing-issued", "token-created"] as const
export type KnownAccessAuditAction = (typeof ACCESS_AUDIT_ACTIONS)[number]
/** `unknown`: an action this build does not know (a newer server); shown with a neutral label. (Not `other`: a catalog object with an `other` key is read as plural forms.) */
export type AccessAuditAction = KnownAccessAuditAction | "unknown"

export interface AccessAuditEntry {
  id: string
  at: number
  actorDeviceId: string | null
  action: AccessAuditAction
  targetKind: "device" | "agent-token" | "locked-assistant-token"
  targetId: string
  detail: Record<string, unknown> | null
}

export interface AccessOverview {
  devices: AccessDevice[]
  agentTokens: AccessToken[]
  lockedAssistant: AccessToken[]
  audit: AccessAuditEntry[]
  ownerCount: number
  sessionsAvailable: boolean
}

export interface AccessMe {
  deviceId: string | null
  role: DeviceRole | null
  permissions: DevicePermissions | null
  isOwner: boolean
}

/** A failed request: the server's (already localized) message and `data.cause`. */
export interface AccessError {
  message: string
  cause: string | null
}

export type ConfirmKind = "device" | "agent-token" | "locked-assistant"
export interface ConfirmTarget {
  kind: ConfirmKind
  id: string
}

export interface DeviceAccessState {
  /** `unavailable`: the server has no `runtime.access` (older build); the page shows the plain device list. */
  status: "idle" | "loading" | "ready" | "error" | "unavailable"
  me: AccessMe | null
  overview: AccessOverview | null
  /** Why the overview could not be loaded (e.g. a role without the devices area). */
  error: AccessError | null
  rename: { deviceId: string; draft: string } | null
  /** The «custom» editor of one device; nothing is sent until it is saved. */
  custom: { deviceId: string; permissions: DevicePermissions } | null
  confirm: ConfirmTarget | null
  /** `<operation>:<id>` of the request in flight. */
  busy: string | null
  /** The last failed change, shown next to the row it belongs to. */
  actionError: (AccessError & { targetId: string }) | null
}

export function createInitialAccessState(): DeviceAccessState {
  return { status: "idle", me: null, overview: null, error: null, rename: null, custom: null, confirm: null, busy: null, actionError: null }
}

// ── Pure helpers ─────────────────────────────────────────────────────────────

/** Areas the screen lists, in order. */
export const ACCESS_AREAS: readonly DeviceArea[] = DEVICE_AREAS
export const ACCESS_PRESETS: readonly DeviceRolePreset[] = DEVICE_ROLE_PRESETS
export const ACCESS_FILE_SCOPES: readonly DeviceFileScope[] = DEVICE_FILE_SCOPES

/** Levels an area offers in the custom editor: device management stays with the owner, so `devices` stops at read. */
export function levelsForArea(area: DeviceArea): readonly AreaAccess[] {
  return OWNER_ONLY_WRITE_AREAS.has(area) ? AREA_ACCESS_LEVELS.filter((level) => level !== "full") : AREA_ACCESS_LEVELS
}

/**
 * A complete, valid permissions object for a custom role (unknown values
 * become the most restrictive ones). «Projects: full» stays as chosen even
 * without a full terminal: the server stores it as read then
 * (`normalizePermissions`), and the editor says so (`projectsNeedTerminal`).
 */
export function sanitizeCustomPermissions(value: unknown): DevicePermissions {
  const permissions = normalizePermissions(value)
  const chosen = value && typeof value === "object" ? (value as { areas?: { projects?: unknown } }).areas?.projects : undefined
  if (chosen === "full") permissions.areas.projects = "full"
  for (const area of ACCESS_AREAS) {
    if (!levelsForArea(area).includes(permissions.areas[area])) permissions.areas[area] = "read"
  }
  return permissions
}

/** `permissions` with one area set (clamped to what the area offers). */
export function withAreaLevel(permissions: DevicePermissions, area: DeviceArea, level: AreaAccess): DevicePermissions {
  const allowed = levelsForArea(area)
  const next = allowed.includes(level) ? level : allowed[allowed.length - 1]!
  return sanitizeCustomPermissions({ ...permissions, areas: { ...permissions.areas, [area]: next } })
}

export function withFileScope(permissions: DevicePermissions, fileScope: DeviceFileScope): DevicePermissions {
  return sanitizeCustomPermissions({ ...permissions, fileScope })
}

/** Where the custom editor starts: the device's own set when it already has one, else «projects». */
export function customStartPermissions(device: Pick<AccessDevice, "role" | "permissions">): DevicePermissions {
  if (device.role.preset === "custom") return sanitizeCustomPermissions(device.permissions)
  return sanitizeCustomPermissions(permissionsOf({ preset: "projects" }))
}

/** The `role` of a `setRole` call: presets carry no permissions, a custom role always carries a full set. */
export function buildRoleInput(preset: DeviceRolePreset, permissions?: DevicePermissions): SetRoleInput["role"] {
  if (preset === "custom") return { preset, permissions: sanitizeCustomPermissions(permissions ?? permissionsOf({ preset: "projects" })) }
  return { preset }
}

/** The only active owner: its role cannot be lowered and it cannot be revoked. */
export function isLastOwner(device: Pick<AccessDevice, "role" | "revokedAt">, overview: Pick<AccessOverview, "ownerCount"> | null): boolean {
  return device.revokedAt === null && device.role.preset === "owner" && (overview?.ownerCount ?? 0) <= 1
}

/** Devices nobody has used for this long can be removed in one go. */
export const INACTIVE_DEVICE_MS = 30 * 24 * 60 * 60 * 1000

/** Paired devices that were not seen for a month (never this Mac, never the last owner). */
export function inactiveDevices(overview: Pick<AccessOverview, "devices" | "ownerCount"> | null, now = Date.now()): AccessDevice[] {
  if (!overview) return []
  return overview.devices.filter((device) =>
    device.revokedAt === null && !device.current && !isLastOwner(device, overview) && now - (device.lastSeenAt ?? device.createdAt ?? 0) > INACTIVE_DEVICE_MS)
}

/** Only an owner device gets management controls. */
export function canManage(state: Pick<DeviceAccessState, "me">): boolean {
  return state.me?.isOwner === true
}

/** «Projects: full» without a full terminal: the server keeps projects read-only (git hooks and worktree setup run commands). */
export function projectsNeedTerminal(permissions: DevicePermissions): boolean {
  return permissions.areas.projects === "full" && permissions.areas.terminal !== "full"
}

/** Areas switched to `full` that hand out shell-level control of the server. */
export function shellLevelAreas(permissions: DevicePermissions): DeviceArea[] {
  return (["terminal", "settings"] as const).filter((area) => permissions.areas[area] === "full")
}

/** One audit row, resolved against the overview (labels instead of ids). */
export interface AuditRow {
  id: string
  at: number
  /** null = the server itself (CLI on the host). */
  actor: string | null
  action: AccessAuditAction
  targetKind: AccessAuditEntry["targetKind"]
  target: string
  /** Role changes: the presets before and after; renames: the labels. */
  from: { role: DeviceRolePreset } | { text: string } | null
  to: { role: DeviceRolePreset } | { text: string } | null
}

export function auditRow(
  entry: AccessAuditEntry,
  overview: Pick<AccessOverview, "devices" | "agentTokens"> & Partial<Pick<AccessOverview, "lockedAssistant">>,
): AuditRow {
  const deviceLabel = (id: string) => overview.devices.find((device) => device.id === id)?.label ?? id
  const detail = entry.detail ?? {}
  const detailText = (key: string) => (typeof detail[key] === "string" && detail[key] ? (detail[key] as string) : null)
  let target = entry.targetId
  if (entry.targetKind === "device" || entry.targetKind === "locked-assistant-token") {
    // Lock-screen tokens are logged by device id (revoke) or by token id (created): resolve both to the phone.
    const lockedDeviceId =
      entry.targetKind === "locked-assistant-token" ? overview.lockedAssistant?.find((token) => token.id === entry.targetId)?.deviceId ?? null : null
    const deviceId = overview.devices.some((device) => device.id === entry.targetId) ? entry.targetId : lockedDeviceId
    target = deviceId && overview.devices.some((device) => device.id === deviceId) ? deviceLabel(deviceId) : (detailText("label") ?? entry.targetId)
  } else if (entry.targetKind === "agent-token") {
    target = overview.agentTokens.find((token) => token.id === entry.targetId)?.name ?? detailText("name") ?? entry.targetId
  }
  const side = (key: "from" | "to"): AuditRow["from"] => {
    const value = detail[key]
    if (entry.action === "role-changed" && value && typeof value === "object") {
      return { role: normalizeRole((value as { preset?: unknown }).preset, (value as { permissions?: unknown }).permissions).preset }
    }
    if (entry.action === "renamed" && typeof value === "string") return { text: value }
    return null
  }
  return {
    id: entry.id,
    at: entry.at,
    actor: entry.actorDeviceId ? deviceLabel(entry.actorDeviceId) : null,
    action: entry.action,
    targetKind: entry.targetKind,
    target,
    from: side("from"),
    to: side("to"),
  }
}

// ── Parsing (forwarded, untyped responses) ──────────────────────────────────

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value)
const num = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null)
const str = (value: unknown): string | null => (typeof value === "string" && value ? value : null)

function parseRole(value: unknown): DeviceRole {
  const record = isRecord(value) ? value : {}
  return normalizeRole(record.preset, record.permissions)
}

function parseSessions(value: unknown): AccessSession[] {
  if (!Array.isArray(value)) return []
  return value.filter(isRecord).flatMap((session) => {
    const id = str(session.id)
    return id ? [{ id, connectedAt: num(session.connectedAt), remoteAddress: str(session.remoteAddress), userAgent: str(session.userAgent) }] : []
  })
}

function parseDevice(value: unknown): AccessDevice | null {
  if (!isRecord(value)) return null
  const id = str(value.id)
  if (!id) return null
  const role = parseRole(value.role)
  return {
    id,
    label: str(value.label) ?? id,
    platform: str(value.platform) ?? "",
    createdAt: num(value.createdAt),
    lastSeenAt: num(value.lastSeenAt),
    revokedAt: num(value.revokedAt),
    current: value.current === true,
    role,
    permissions: permissionsOf(role),
    sessions: parseSessions(value.sessions),
  }
}

function parseToken(value: unknown): AccessToken | null {
  if (!isRecord(value)) return null
  const id = str(value.id)
  if (!id) return null
  return {
    id,
    name: str(value.name) ?? id,
    scopes: Array.isArray(value.scopes) ? value.scopes.filter((scope): scope is string => typeof scope === "string") : [],
    deviceId: str(value.deviceId),
    createdAt: num(value.createdAt),
    lastSeenAt: num(value.lastSeenAt),
    expiresAt: num(value.expiresAt),
    revokedAt: num(value.revokedAt),
    sessions: parseSessions(value.sessions),
  }
}

const AUDIT_ACTIONS: readonly string[] = ACCESS_AUDIT_ACTIONS
const AUDIT_TARGETS: readonly string[] = ["device", "agent-token", "locked-assistant-token"]

function parseAudit(value: unknown): AccessAuditEntry | null {
  if (!isRecord(value)) return null
  const id = str(value.id)
  const at = num(value.at)
  const action = str(value.action)
  const targetKind = str(value.targetKind)
  if (!id || at === null || !action || !targetKind || !AUDIT_TARGETS.includes(targetKind)) return null
  return {
    id,
    at,
    actorDeviceId: str(value.actorDeviceId),
    action: AUDIT_ACTIONS.includes(action) ? (action as KnownAccessAuditAction) : "unknown",
    targetKind: targetKind as AccessAuditEntry["targetKind"],
    targetId: str(value.targetId) ?? "",
    detail: isRecord(value.detail) ? value.detail : null,
  }
}

const list = <T>(value: unknown, parse: (entry: unknown) => T | null): T[] =>
  Array.isArray(value) ? value.map(parse).filter((entry): entry is T => entry !== null) : []

/** Defensive parse of `runtime.access.overview`. */
export function normalizeOverview(value: unknown): AccessOverview {
  const record = isRecord(value) ? value : {}
  const devices = list(record.devices, parseDevice).sort((a, b) => {
    if ((a.revokedAt === null) !== (b.revokedAt === null)) return a.revokedAt === null ? -1 : 1
    if (a.current !== b.current) return a.current ? -1 : 1
    return (b.lastSeenAt ?? b.createdAt ?? 0) - (a.lastSeenAt ?? a.createdAt ?? 0)
  })
  return {
    devices,
    agentTokens: list(record.agentTokens, parseToken),
    lockedAssistant: list(record.lockedAssistant, parseToken),
    audit: list(record.audit, parseAudit),
    ownerCount: num(record.ownerCount) ?? devices.filter((device) => device.revokedAt === null && device.role.preset === "owner").length,
    sessionsAvailable: record.sessionsAvailable === true,
  }
}

/** Defensive parse of `runtime.access.me`. */
export function normalizeMe(value: unknown): AccessMe {
  const record = isRecord(value) ? value : {}
  const role = isRecord(record.role) ? parseRole(record.role) : null
  return { deviceId: str(record.deviceId), role, permissions: role ? permissionsOf(role) : null, isOwner: record.isOwner === true }
}

/** Message, `data.cause` and `data.code` of a tRPC client error (or anything thrown). */
export function accessErrorOf(error: unknown): AccessError & { code: string | null } {
  const data = isRecord(error) || error instanceof Error ? (error as { data?: unknown }).data : undefined
  const record = isRecord(data) ? data : null
  return {
    message: error instanceof Error ? error.message : String(error),
    cause: typeof record?.cause === "string" ? record.cause : null,
    code: typeof record?.code === "string" ? record.code : null,
  }
}

// ── Controller ───────────────────────────────────────────────────────────────

export function createDeviceAccessController(api: DeviceAccessApi) {
  let state = createInitialAccessState()
  const listeners = new Set<() => void>()
  let request = 0

  const set = (next: DeviceAccessState) => {
    state = next
    for (const listener of [...listeners]) listener()
  }
  const patch = (partial: Partial<DeviceAccessState>) => set({ ...state, ...partial })
  const deviceOf = (deviceId: string) => state.overview?.devices.find((device) => device.id === deviceId) ?? null

  /** Reload `me` and the overview. Out-of-order responses are dropped. */
  const refresh = async (): Promise<void> => {
    const current = ++request
    patch({ status: state.overview ? state.status : "loading", error: null })
    const [me, overview] = await Promise.allSettled([api.me(), api.overview()])
    if (current !== request) return
    if (me.status === "rejected") {
      const error = accessErrorOf(me.reason)
      // No `runtime.access` on this server: the page falls back to the plain list.
      if (error.code === "NOT_FOUND") return patch({ status: "unavailable", me: null, overview: null, error: null })
      return patch({ status: "error", error: { message: error.message, cause: error.cause } })
    }
    const parsedMe = normalizeMe(me.value)
    if (overview.status === "rejected") {
      const error = accessErrorOf(overview.reason)
      return patch({ status: "error", me: parsedMe, overview: null, error: { message: error.message, cause: error.cause } })
    }
    patch({ status: "ready", me: parsedMe, overview: normalizeOverview(overview.value), error: null })
  }

  /** Run one change; reloads afterwards unless `after` says otherwise. */
  const run = async (busy: string, targetId: string, call: () => Promise<unknown>, after?: (result: unknown) => boolean): Promise<boolean> => {
    if (state.busy || !canManage(state)) return false
    patch({ busy, actionError: null })
    try {
      const result = await call()
      patch({ busy: null })
      const reload = after ? after(result) : true
      if (reload) await refresh()
      return true
    } catch (error) {
      const { message, cause } = accessErrorOf(error)
      patch({ busy: null, actionError: { targetId, message, cause } })
      return false
    }
  }

  const setRole = (deviceId: string, role: SetRoleInput["role"]) =>
    run(`role:${deviceId}`, deviceId, () => api.setRole({ deviceId, role }), () => {
      patch({ custom: null })
      return true
    })

  /** A self-revocation drops this Mac's connection: mark the row instead of reloading. */
  const markRevoked = (kind: ConfirmKind, id: string, result: unknown): boolean => {
    patch({ confirm: null })
    const self = isRecord(result) && result.self === true
    if (kind !== "device" || !self || !state.overview) return true
    patch({
      overview: {
        ...state.overview,
        devices: state.overview.devices.map((device) => (device.id === id ? { ...device, revokedAt: Date.now(), sessions: [] } : device)),
      },
    })
    return false
  }

  return {
    getState: (): DeviceAccessState => state,

    subscribe(listener: () => void): () => void {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },

    refresh,

    /**
     * Role picker. A preset is applied at once; «custom» opens the editor
     * (nothing is sent until it is saved). The last owner keeps its role.
     */
    async pickRole(deviceId: string, preset: DeviceRolePreset): Promise<boolean> {
      const device = deviceOf(deviceId)
      if (!device || device.revokedAt !== null || !canManage(state)) return false
      if (preset !== "owner" && isLastOwner(device, state.overview)) return false
      if (preset === "custom") {
        patch({ custom: { deviceId, permissions: customStartPermissions(device) }, actionError: null })
        return true
      }
      if (state.custom?.deviceId === deviceId) patch({ custom: null })
      if (preset === device.role.preset) return false
      return setRole(deviceId, buildRoleInput(preset))
    },

    editCustom(deviceId: string): void {
      const device = deviceOf(deviceId)
      if (!device || !canManage(state) || isLastOwner(device, state.overview)) return
      patch({ custom: { deviceId, permissions: customStartPermissions(device) }, actionError: null })
    },

    setCustomArea(area: DeviceArea, level: AreaAccess): void {
      if (!state.custom) return
      patch({ custom: { ...state.custom, permissions: withAreaLevel(state.custom.permissions, area, level) } })
    },

    setCustomScope(fileScope: DeviceFileScope): void {
      if (!state.custom) return
      patch({ custom: { ...state.custom, permissions: withFileScope(state.custom.permissions, fileScope) } })
    },

    cancelCustom(): void {
      patch({ custom: null })
    },

    async saveCustom(): Promise<boolean> {
      const custom = state.custom
      if (!custom) return false
      return setRole(custom.deviceId, buildRoleInput("custom", custom.permissions))
    },

    startRename(deviceId: string): void {
      const device = deviceOf(deviceId)
      if (!device || !canManage(state)) return
      patch({ rename: { deviceId, draft: device.label }, actionError: null })
    },

    setRenameDraft(draft: string): void {
      if (!state.rename) return
      patch({ rename: { ...state.rename, draft } })
    },

    cancelRename(): void {
      patch({ rename: null })
    },

    /** Save the inline rename; an empty or unchanged name sends nothing. */
    async commitRename(): Promise<boolean> {
      const rename = state.rename
      if (!rename) return false
      const label = rename.draft.trim()
      const device = deviceOf(rename.deviceId)
      if (!label) return false
      if (label === device?.label) {
        patch({ rename: null })
        return false
      }
      return run(`rename:${rename.deviceId}`, rename.deviceId, () => api.rename({ deviceId: rename.deviceId, label }), () => {
        patch({ rename: null })
        return true
      })
    },

    /** «Disconnect now»: close the device's live sessions; the pairing stays. */
    disconnect: (deviceId: string) => run(`disconnect:${deviceId}`, deviceId, () => api.disconnect({ deviceId })),

    /** «Убрать неактивные»: revoke every device that was not seen for a month. */
    revokeInactive: (now = Date.now()) => {
      const ids = inactiveDevices(state.overview, now).map((device) => device.id)
      if (!ids.length) return Promise.resolve(false)
      return run("revoke-inactive", "", async () => { for (const deviceId of ids) await api.revokeDevice({ deviceId }) })
    },

    /** Revocations need a confirmation step; the last owner cannot be revoked. */
    askConfirm(target: ConfirmTarget): void {
      if (!canManage(state)) return
      if (target.kind === "device") {
        const device = deviceOf(target.id)
        if (!device || device.revokedAt !== null || isLastOwner(device, state.overview)) return
      }
      patch({ confirm: target, actionError: null })
    },

    cancelConfirm(): void {
      patch({ confirm: null })
    },

    async confirm(): Promise<boolean> {
      const target = state.confirm
      if (!target) return false
      const call =
        target.kind === "device"
          ? () => api.revokeDevice({ deviceId: target.id })
          : target.kind === "agent-token"
            ? () => api.revokeAgentToken({ tokenId: target.id })
            : () => api.revokeLockedAssistant({ deviceId: target.id })
      return run(`revoke:${target.id}`, target.id, call, (result) => markRevoked(target.kind, target.id, result))
    },
  }
}

export type DeviceAccessController = ReturnType<typeof createDeviceAccessController>
