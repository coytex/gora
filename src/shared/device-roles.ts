/**
 * Roles of paired devices (phone, Mac, any client holding a device token).
 *
 * A device's role decides which published procedures it may call. It is
 * stored on the server next to the device (`api_devices.role` and
 * `api_devices.permissions`, migration 0057) and checked on every call by
 * `requireIdentity` (src/main/lib/trpc/index.ts) through
 * `decideDeviceProcedure`, on every transport (HTTP batches, WebSocket
 * subscriptions) and for the authenticated non-tRPC paths
 * (`decideDeviceHttpPath`, src/server/http.ts).
 *
 *  - Every published procedure has an entry in `DEVICE_PROCEDURE_AREAS`
 *    (src/shared/device-role-map.ts): its area and whether it reads or
 *    writes. A test fails when a published procedure has none.
 *  - The owner (`owner`) may call everything, mapped or not: devices paired
 *    before roles existed are owners, so nothing they did stops working.
 *  - Every other role is refused a procedure without an entry, so a new
 *    procedure is closed to restricted devices until someone classifies it.
 *  - `devices` writes (roles, rename, disconnect, revoke, pairing codes,
 *    agent tokens) are owner-only whatever a custom role says, so no
 *    restricted device can grant itself more.
 *
 * Roles limit what a client can ask the server to do. A shell (terminal) or an
 * agent run is still a shell on the server: a role that grants them grants
 * what a shell can do. Path checks (`DeviceFileScope`) confine the file and
 * terminal procedures' own path inputs, not commands typed into a shell.
 */

/** Areas a role switches on or off, in the order the settings screen shows them. */
export const DEVICE_AREAS = [
  "chats",
  "projects",
  "terminal",
  "files",
  "hub",
  /** Personal sections (Today, People/Contacts, Finance, Memory, Growth, the personal calendar, notes): the owner's only. */
  "personal",
  /** The team page: members, invites, access. Owner only. */
  "team",
  "settings",
  "devices",
  "mac",
  "vault",
] as const
export type DeviceArea = (typeof DEVICE_AREAS)[number]

/** `core`: what every paired device needs to work at all (who am I, events, interface language). */
export type ProcedureArea = DeviceArea | "core"

/** What a role allows in one area. */
export const AREA_ACCESS_LEVELS = ["none", "read", "full"] as const
export type AreaAccess = (typeof AREA_ACCESS_LEVELS)[number]

/**
 * Where a device's file and terminal paths may point.
 *  - `server`: anywhere (the owner).
 *  - `files-and-projects`: projects, worktrees, the approved roots and the shared Files tree.
 *  - `projects`: projects, worktrees and the approved project roots only.
 */
export const DEVICE_FILE_SCOPES = ["server", "files-and-projects", "projects"] as const
export type DeviceFileScope = (typeof DEVICE_FILE_SCOPES)[number]

export interface DevicePermissions {
  areas: Record<DeviceArea, AreaAccess>
  /** Path scope of `files` (and of the terminal's working directory). */
  fileScope: DeviceFileScope
  /** A member below owner (from `DeviceRole.memberId`): path checks hide every project not shared with them. */
  memberId?: string
}

export const DEVICE_ROLE_PRESETS = ["owner", "projects", "viewer", "custom"] as const
export type DeviceRolePreset = (typeof DEVICE_ROLE_PRESETS)[number]

/** A device's stored role: a preset, plus the switches when it is `custom`. */
export interface DeviceRole {
  preset: DeviceRolePreset
  /** Only for `custom`; ignored otherwise. */
  permissions?: DevicePermissions
  /**
   * Set only by the server for a device of a non-owner member (`effectiveDeviceRole`, src/shared/members.ts):
   * `permissions` are already the narrowed, normalised result and are used as they are. Never read from input.
   */
  bound?: "member"
  /** With `bound`: the member, so path checks can leave out the projects not shared with them. */
  memberId?: string
  /**
   * Set only by the server (never read from input or stored): areas closed to this device whatever its preset says,
   * even for the owner preset. A browser session (platform «web») has the terminal closed until the owner enables it
   * for that device (src/server/web/).
   */
  denyAreas?: readonly DeviceArea[]
}

const all = (access: AreaAccess): Record<DeviceArea, AreaAccess> =>
  Object.fromEntries(DEVICE_AREAS.map((area) => [area, access])) as Record<DeviceArea, AreaAccess>

/** The fixed presets. `custom` starts from `projects` in the editor. */
export const PRESET_PERMISSIONS: Readonly<Record<Exclude<DeviceRolePreset, "custom">, DevicePermissions>> = {
  owner: { areas: all("full"), fileScope: "server" },
  projects: {
    areas: { ...all("none"), chats: "full", projects: "full", terminal: "full", files: "full" },
    fileScope: "files-and-projects",
  },
  viewer: {
    areas: { ...all("none"), chats: "read", projects: "read", files: "read", hub: "read", personal: "read" },
    fileScope: "files-and-projects",
  },
}

export const DEFAULT_DEVICE_ROLE: DeviceRole = { preset: "owner" }

/** Areas whose writes stay with the owner even when a custom role switches them to `full`. */
export const OWNER_ONLY_WRITE_AREAS: ReadonlySet<DeviceArea> = new Set(["devices"])

/** Normalize untrusted input (DB row, API input) into permissions; unknown values become the most restrictive ones. */
export function normalizePermissions(value: unknown): DevicePermissions {
  const source = (value && typeof value === "object" ? value : {}) as { areas?: unknown; fileScope?: unknown }
  const areasIn = (source.areas && typeof source.areas === "object" ? source.areas : {}) as Record<string, unknown>
  const areas = all("none")
  for (const area of DEVICE_AREAS) {
    // Roles stored before the `personal` area existed carried the personal sections under `hub`: keep their rights.
    const level = area === "personal" && areasIn.personal === undefined ? areasIn.hub : areasIn[area]
    if (typeof level === "string" && (AREA_ACCESS_LEVELS as readonly string[]).includes(level)) areas[area] = level as AreaAccess
  }
  const fileScope =
    typeof source.fileScope === "string" && (DEVICE_FILE_SCOPES as readonly string[]).includes(source.fileScope)
      ? (source.fileScope as DeviceFileScope)
      : "projects"
  // Git and project setup run repository-controlled code (hooks, worktree
  // setup commands), so writing projects is only offered together with the
  // terminal: without it, projects stay read-only.
  if (areas.projects === "full" && areas.terminal !== "full") areas.projects = "read"
  return { areas, fileScope }
}

/** Normalize a stored or submitted role. An unknown preset is NOT the owner: it falls back to `viewer`. */
export function normalizeRole(preset: unknown, permissions?: unknown): DeviceRole {
  if (preset === "owner" || preset === "projects" || preset === "viewer") return { preset }
  if (preset === "custom") return { preset, permissions: normalizePermissions(permissions) }
  return { preset: "viewer" }
}

/** Effective permissions of a role. */
export function permissionsOf(role: DeviceRole): DevicePermissions {
  const permissions = basePermissionsOf(role)
  for (const area of role.denyAreas ?? []) permissions.areas[area] = "none"
  return permissions
}

function basePermissionsOf(role: DeviceRole): DevicePermissions {
  if (role.bound === "member" && role.permissions) {
    return { areas: { ...role.permissions.areas }, fileScope: role.permissions.fileScope, ...(role.memberId ? { memberId: role.memberId } : {}) }
  }
  if (role.preset === "custom") return normalizePermissions(role.permissions)
  const preset = PRESET_PERMISSIONS[role.preset]
  return { areas: { ...preset.areas }, fileScope: preset.fileScope }
}

export const isOwnerRole = (role: DeviceRole): boolean => role.preset === "owner"

/** One published procedure's classification: its area and whether it changes anything. */
export interface ProcedureAccessSpec {
  /** One area, or several of which any one opens the procedure. */
  area: ProcedureArea | readonly DeviceArea[]
  access: "read" | "write"
  /** A write only the owner may make, whatever a custom role says. */
  ownerOnly?: boolean
}

/** Stable error code a refused device sees in `error.data.cause`. */
export const DEVICE_ROLE_FORBIDDEN = "DEVICE_ROLE_FORBIDDEN"

export type DeviceDenyReason =
  /** The procedure has no classification: closed to every role but the owner. */
  | "unclassified"
  /** The role switches the area off. */
  | "area"
  /** The role allows the area read-only and the procedure writes. */
  | "read-only"
  /** Only an owner device may do this. */
  | "owner-only"
  /** The path lies outside the role's file scope. */
  | "path"

export type DeviceDecision = { allowed: true } | { allowed: false; reason: DeviceDenyReason; area: ProcedureArea | null }

/**
 * May a device with `role` call `path`? `spec` is the procedure's entry in
 * the map (undefined when it has none).
 */
export function decideDeviceProcedure(role: DeviceRole, spec: ProcedureAccessSpec | undefined): DeviceDecision {
  // Areas the server closed for this device (the terminal of a browser session) stay closed for the owner preset too.
  if (role.denyAreas?.length && spec && spec.area !== "core") {
    const needed: readonly DeviceArea[] = typeof spec.area === "string" ? [spec.area] : spec.area
    if (needed.length > 0 && needed.every((area) => role.denyAreas!.includes(area))) return { allowed: false, reason: "area", area: needed[0]! }
  }
  if (isOwnerRole(role)) return { allowed: true }
  if (!spec) return { allowed: false, reason: "unclassified", area: null }
  if (spec.area === "core") return { allowed: true }
  const areas: readonly DeviceArea[] = typeof spec.area === "string" ? [spec.area] : spec.area
  if (areas.length === 0) return { allowed: false, reason: "unclassified", area: null }
  const first = areas[0]!
  if (spec.access === "write" && (spec.ownerOnly || areas.some((area) => OWNER_ONLY_WRITE_AREAS.has(area)))) {
    return { allowed: false, reason: "owner-only", area: first }
  }
  const permissions = permissionsOf(role)
  const levels = areas.map((area) => permissions.areas[area])
  if (levels.every((level) => level === "none")) return { allowed: false, reason: "area", area: first }
  if (spec.access === "write" && !levels.includes("full")) {
    const readable = areas.find((area) => permissions.areas[area] !== "none") ?? first
    return { allowed: false, reason: "read-only", area: readable }
  }
  return { allowed: true }
}

/** May a device with `role` receive an event of a channel classified `area` (undefined: unknown channel)? */
export function deviceMayReceiveEvent(role: DeviceRole, area: ProcedureAccessSpec["area"] | undefined): boolean {
  if (isOwnerRole(role)) return area === undefined || decideDeviceProcedure(role, { area, access: "read" }).allowed
  if (area === undefined) return false
  return decideDeviceProcedure(role, { area, access: "read" }).allowed
}

/** The area a device needs to hold (at `need` or more) for an authenticated non-tRPC path; null = no such rule (refused). */
export interface HttpPathRule {
  /** Any one of these areas at the level is enough. */
  anyOf: readonly DeviceArea[] | "core"
  need: "read" | "write"
}

/**
 * Authenticated non-tRPC paths of the server (src/server/http.ts). `/files`
 * additionally checks the path against the role's file scope in its handler.
 */
export const DEVICE_HTTP_PATH_RULES: Readonly<Record<string, { read: HttpPathRule; write: HttpPathRule }>> = {
  "/assets": { read: { anyOf: ["chats", "hub", "projects", "files"], need: "read" }, write: { anyOf: ["chats", "hub", "projects", "files"], need: "write" } },
  "/uploads": { read: { anyOf: ["chats", "hub", "projects", "files"], need: "write" }, write: { anyOf: ["chats", "hub", "projects", "files"], need: "write" } },
  "/files": { read: { anyOf: ["files"], need: "read" }, write: { anyOf: ["files"], need: "write" } },
  "/models": { read: { anyOf: "core", need: "read" }, write: { anyOf: "core", need: "read" } },
  "/updates": { read: { anyOf: "core", need: "read" }, write: { anyOf: "core", need: "read" } },
  // GET /voice/status|pronunciation/<id> read; every other method (POST transcribe/synthesize, which also write
  // lesson attempts, and POST /voice/clones*, see DEVICE_HTTP_SUBPATH_RULES) needs a write right.
  "/voice": { read: { anyOf: ["chats", "hub"], need: "read" }, write: { anyOf: ["chats", "hub"], need: "write" } },
  "/executor": { read: { anyOf: ["mac"], need: "write" }, write: { anyOf: ["mac"], need: "write" } },
  "/vault-objects": { read: { anyOf: ["vault"], need: "read" }, write: { anyOf: ["vault"], need: "write" } },
  // Dev-server preview: pages with projects read, forms and WebSocket upgrades (HMR) with projects at full.
  "/preview": { read: { anyOf: ["projects"], need: "read" }, write: { anyOf: ["projects"], need: "write" } },
}

const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"])

/**
 * Sub-paths of a reserved prefix that need a stricter rule than the prefix's own, whatever the method.
 * `/voice/clones*` registers a new server voice from an uploaded recording: the same right as the
 * `voice.clones.*` procedures (`settings` write), which a «projects» or «viewer» role does not have.
 */
export const DEVICE_HTTP_SUBPATH_RULES: Readonly<Record<string, ReadonlyArray<{ path: string; rule: HttpPathRule }>>> = {
  "/voice": [{ path: "/voice/clones", rule: { anyOf: ["settings"], need: "write" } }],
}

function subpathRule(prefix: string, pathname: string | undefined): HttpPathRule | undefined {
  if (!pathname || !Object.hasOwn(DEVICE_HTTP_SUBPATH_RULES, prefix)) return undefined
  const path = pathname.replace(/\/{2,}/g, "/").replace(/\/+$/, "").toLowerCase()
  return DEVICE_HTTP_SUBPATH_RULES[prefix]?.find((entry) => path === entry.path || path.startsWith(`${entry.path}/`))?.rule
}

/**
 * May a device with `role` use the authenticated path `prefix` with `method`? Pass the request's `pathname` so
 * sub-paths with their own rule (DEVICE_HTTP_SUBPATH_RULES) are judged by it; without it only the prefix rule applies.
 */
export function decideDeviceHttpPath(role: DeviceRole, prefix: string, method: string | undefined, pathname?: string): DeviceDecision {
  if (isOwnerRole(role)) return { allowed: true }
  const rules = Object.hasOwn(DEVICE_HTTP_PATH_RULES, prefix) ? DEVICE_HTTP_PATH_RULES[prefix] : undefined
  if (!rules) return { allowed: false, reason: "unclassified", area: null }
  const rule = subpathRule(prefix, pathname) ?? (READ_METHODS.has((method ?? "GET").toUpperCase()) ? rules.read : rules.write)
  if (rule.anyOf === "core") return { allowed: true }
  const permissions = permissionsOf(role)
  const ok = rule.anyOf.some((area) => {
    const level = permissions.areas[area]
    return rule.need === "read" ? level !== "none" : level === "full"
  })
  return ok ? { allowed: true } : { allowed: false, reason: "area", area: rule.anyOf[0] ?? null }
}

/** The file scope a device's terminal working directory is checked against. */
export function terminalScopeOf(permissions: DevicePermissions): DeviceFileScope {
  return permissions.areas.files === "none" ? "projects" : permissions.fileScope
}
