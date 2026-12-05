/**
 * Members of a Gora server (design «команда», stage 3 foundation).
 *
 * A member is a person with a name and a role; devices and Telegram accounts are their entries
 * (`api_devices.member_id`, `telegram_users.member_id`). The role belongs to the person. A device can only
 * narrow it («this phone is view-only»): the effective right is the smaller of the member's role and the
 * device's restriction, and for anyone but an owner the areas `personal`, `team`, `settings`, `devices`,
 * `mac`, `vault` and the Hub are always closed.
 */
import {
  DEVICE_AREAS,
  permissionsOf,
  type AreaAccess,
  type DeviceArea,
  type DevicePermissions,
  type DeviceRole,
} from "./device-roles"

export const MEMBER_ROLES = ["owner", "member", "observer"] as const
export type MemberRole = (typeof MEMBER_ROLES)[number]

export const MEMBER_STATUSES = ["invited", "active", "disabled"] as const
export type MemberStatus = (typeof MEMBER_STATUSES)[number]

/** Staff count towards the licence, guests (a later stage) do not. */
export const MEMBER_KINDS = ["staff", "guest"] as const
export type MemberKind = (typeof MEMBER_KINDS)[number]

export const INVITE_TTL_DAYS = [1, 3, 7] as const
export const DEFAULT_INVITE_TTL_DAYS = 3
/** Devices one member may pair by default (design §5). */
export const DEFAULT_MEMBER_DEVICE_LIMIT = 2
/** Invite codes are 32 random bytes: 256 bits, far above the 128 the design requires. */
export const INVITE_CODE_BYTES = 32
export const MIN_INVITE_CODE_BITS = 128

/** Areas that no member below owner ever reaches, whatever a device or a custom role says. */
export const MEMBER_CLOSED_AREAS: readonly DeviceArea[] = ["personal", "team", "hub", "settings", "devices", "mac", "vault"]

const LEVEL_ORDER: Record<AreaAccess, number> = { none: 0, read: 1, full: 2 }
const minLevel = (a: AreaAccess, b: AreaAccess): AreaAccess => (LEVEL_ORDER[a] <= LEVEL_ORDER[b] ? a : b)

/** What a member's role allows before the device narrows it. Terminal is a tick box on the member. */
export function memberRolePermissions(role: MemberRole, terminalEnabled: boolean): DevicePermissions {
  const areas = Object.fromEntries(DEVICE_AREAS.map((area) => [area, "none"])) as Record<DeviceArea, AreaAccess>
  if (role === "owner") {
    for (const area of DEVICE_AREAS) areas[area] = "full"
    return { areas, fileScope: "server" }
  }
  if (role === "member") {
    areas.chats = "full"
    areas.projects = "full"
    areas.files = "full"
    areas.terminal = terminalEnabled ? "full" : "none"
  } else {
    areas.chats = "read"
    areas.projects = "read"
    areas.files = "read"
  }
  // Closed for everyone below owner. `devices` is closed too: the device list shows every member's devices.
  for (const area of MEMBER_CLOSED_AREAS) areas[area] = "none"
  return { areas, fileScope: "projects" }
}

/**
 * The role the transport enforces for a device of a member: the smaller of the member's role and the device's
 * restriction. An owner's unrestricted device stays the plain owner role, so nothing changes for it.
 * The result is pre-normalised (`bound: "member"`): `permissionsOf` returns it as is.
 */
export function effectiveDeviceRole(member: { id?: string; role: MemberRole; terminalEnabled: boolean } | null, restriction: DeviceRole): DeviceRole {
  if (!member || member.role === "owner") return restriction
  const base = memberRolePermissions(member.role, member.terminalEnabled)
  const narrow = permissionsOf(restriction)
  const areas = { ...base.areas }
  for (const area of DEVICE_AREAS) areas[area] = minLevel(base.areas[area], narrow.areas[area])
  for (const area of MEMBER_CLOSED_AREAS) areas[area] = "none"
  return { preset: "custom", permissions: { areas, fileScope: "projects" }, bound: "member", ...(member.id ? { memberId: member.id } : {}) }
}

/** Projects stay a read-only area for a device that cannot reach any of its chats: nothing to run. */
export function memberAreaSummary(role: MemberRole, terminalEnabled: boolean): Record<DeviceArea, AreaAccess> {
  return memberRolePermissions(role, terminalEnabled).areas
}

// ---------------------------------------------------------------------------------------------
// Licence counter (design §9, question 5): a reminder, never a block.
// ---------------------------------------------------------------------------------------------

export const FREE_STAFF_LIMIT = 5

export interface LicenseCount {
  /** Active staff: owners, members and observers, not guests, not invited-but-unaccepted, not disabled. */
  staff: number
  free: number
  /** True from the sixth person on: show the notice; nothing is blocked. */
  overLimit: boolean
}

export function licenseCount(members: ReadonlyArray<{ status: MemberStatus; kind: MemberKind }>): LicenseCount {
  const staff = members.filter((member) => member.status === "active" && member.kind === "staff").length
  return { staff, free: FREE_STAFF_LIMIT, overLimit: staff > FREE_STAFF_LIMIT }
}

// ---------------------------------------------------------------------------------------------
// Invite link: `gora-invite:` + base64url(JSON). The role is NOT in the link: it lives on the server.
// ---------------------------------------------------------------------------------------------

export const INVITE_LINK_PREFIX = "gora-invite:"

export interface InviteLinkPayload {
  /** Server address as the invitee reaches it. */
  host: string
  sshPort: number
  /** SHA256 fingerprint of the server's SSH host key. */
  hostFingerprint: string
  code: string
  /** Who invites and the name of the team, for the confirmation screen. */
  inviter: string
  title: string
}

const CODE_PATTERN = /^[A-Za-z0-9_-]{43,128}$/

/** Bits of entropy of a base64url code of this length (6 per character, a fair upper bound for random codes). */
export const inviteCodeBits = (code: string): number => Math.floor((code.length * 6) / 8) * 8

function toBase64Url(text: string): string {
  const bytes = new TextEncoder().encode(text)
  let binary = ""
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
}

function fromBase64Url(text: string): string {
  const padded = text.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (text.length % 4)) % 4)
  const binary = atob(padded)
  return new TextDecoder().decode(Uint8Array.from(binary, (char) => char.charCodeAt(0)))
}

export function encodeInviteLink(payload: InviteLinkPayload): string {
  return INVITE_LINK_PREFIX + toBase64Url(JSON.stringify(payload))
}

/** Null for anything that is not a well-formed invite link (the screen shows one generic error). */
export function parseInviteLink(text: string): InviteLinkPayload | null {
  const trimmed = text.trim()
  if (!trimmed.startsWith(INVITE_LINK_PREFIX)) return null
  try {
    const parsed = JSON.parse(fromBase64Url(trimmed.slice(INVITE_LINK_PREFIX.length))) as Record<string, unknown>
    const { host, sshPort, hostFingerprint, code, inviter, title } = parsed
    if (typeof host !== "string" || !host || host.length > 255) return null
    if (typeof sshPort !== "number" || !Number.isInteger(sshPort) || sshPort < 1 || sshPort > 65535) return null
    if (typeof hostFingerprint !== "string" || !hostFingerprint || hostFingerprint.length > 128) return null
    if (typeof code !== "string" || !CODE_PATTERN.test(code)) return null
    if (typeof inviter !== "string" || inviter.length > 120 || typeof title !== "string" || title.length > 120) return null
    return { host, sshPort, hostFingerprint, code, inviter, title }
  } catch {
    return null
  }
}

// ---------------------------------------------------------------------------------------------
// What `runtime.team.overview` returns (the Settings → Команда page reads it).
// ---------------------------------------------------------------------------------------------

export interface TeamMemberView {
  id: string
  name: string
  role: MemberRole
  status: MemberStatus
  kind: MemberKind
  terminalEnabled: boolean
  nameSource: string
  createdAt: number
  lastSeenAt: number | null
  devices: Array<{ id: string; label: string; platform: string; lastSeenAt: number | null; restriction: string }>
  telegram: Array<{ userId: string; displayName: string; username: string | null }>
}

export interface TeamInviteView {
  id: string
  memberId: string
  memberName: string
  expiresAt: number
  status: "pending" | "exchanged" | "used" | "revoked"
  deviceLimit: number
}

export interface TeamOverview {
  me: { id: string; name: string } | null
  members: TeamMemberView[]
  invites: TeamInviteView[]
  license: LicenseCount
  telegram: { count: number; dismissed: boolean }
  projects: Array<{ id: string; name: string; access: "owner" | "all"; visibility: string }>
  invitesAvailable: boolean
  ownerNameMissing: boolean
}

export interface TeamInviteResult {
  inviteId: string
  memberId: string
  memberName: string
  expiresAt: number
  link: string
}
