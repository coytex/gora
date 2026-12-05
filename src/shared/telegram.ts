/**
 * Roles of the Telegram bot gateway (src/main/lib/telegram) and what each may do. Same shapes as device roles
 * (src/shared/device-roles.ts): a role is a set of areas with none / read / full, and every bot action names the
 * area and access it needs, like a procedure in device-role-map.ts. `checkTelegramAction` is the one place the bot
 * asks; src/main/lib/telegram/__tests__/auth.test.ts covers the whole matrix.
 */
import type { AreaAccess, DeviceArea, DevicePermissions } from "./device-roles"
import { DEVICE_AREAS } from "./device-roles"

export const TELEGRAM_ROLES = ["owner", "member", "viewer"] as const
export type TelegramRole = (typeof TELEGRAM_ROLES)[number]

export const isTelegramRole = (value: unknown): value is TelegramRole => typeof value === "string" && (TELEGRAM_ROLES as readonly string[]).includes(value)

const areas = (levels: Partial<Record<DeviceArea, AreaAccess>>): DevicePermissions => ({
  areas: Object.fromEntries(DEVICE_AREAS.map((area) => [area, levels[area] ?? "none"])) as Record<DeviceArea, AreaAccess>,
  fileScope: "projects",
})

/** What each role may reach (the device-role shape). The terminal, files, settings, devices and vault are never reachable from Telegram. */
export const TELEGRAM_ROLE_PERMISSIONS: Readonly<Record<TelegramRole, DevicePermissions>> = {
  owner: areas({ chats: "full", projects: "full", hub: "full" }),
  member: areas({ chats: "full", projects: "read" }),
  viewer: areas({ chats: "read", projects: "read" }),
}

export interface TelegramActionSpec {
  /** null: open to everyone who may talk to the bot at all (help). */
  area: DeviceArea | null
  access: "read" | "write"
  /** Stays with the owner whatever the role's areas say (settings of the chat, answers to high-risk questions). */
  ownerOnly?: boolean
}

export const TELEGRAM_ACTIONS = {
  help: { area: null, access: "read" },
  status: { area: "projects", access: "read" },
  projects: { area: "projects", access: "read" },
  tasks: { area: "projects", access: "read" },
  queue: { area: "projects", access: "read" },
  ask: { area: "chats", access: "write" },
  new: { area: "chats", access: "write" },
  agent: { area: "chats", access: "write" },
  task: { area: "chats", access: "write" },
  stop: { area: "chats", access: "write" },
  "stop.any": { area: "chats", access: "write", ownerOnly: true },
  "bind.project": { area: "chats", access: "write" },
  "bind.agent": { area: "chats", access: "write" },
  "bind.hub": { area: "hub", access: "write" },
  "bind.group": { area: "chats", access: "write", ownerOnly: true },
  "use.hub": { area: "hub", access: "write" },
  answer: { area: "chats", access: "write" },
  "answer.high": { area: "chats", access: "write", ownerOnly: true },
  allow: { area: "chats", access: "write", ownerOnly: true },
  mode: { area: "chats", access: "write", ownerOnly: true },
  unbind: { area: "chats", access: "write" },
} as const satisfies Record<string, TelegramActionSpec>

export type TelegramAction = keyof typeof TELEGRAM_ACTIONS

const RANK: Record<AreaAccess, number> = { none: 0, read: 1, full: 2 }

export function checkTelegramAction(role: TelegramRole | null | undefined, action: TelegramAction): boolean {
  if (!role || !isTelegramRole(role)) return false
  const spec: TelegramActionSpec = TELEGRAM_ACTIONS[action]
  if (!spec) return false
  if (spec.ownerOnly && role !== "owner") return false
  if (spec.area === null) return true
  const have = TELEGRAM_ROLE_PERMISSIONS[role].areas[spec.area]
  return RANK[have] >= (spec.access === "write" ? RANK.full : RANK.read)
}
