/**
 * Lists that span chats (active runs, subagent runs) for a restricted device
 * whose role has no `hub` area: rows of a Hub chat are left out, like the
 * input guard (./device-input-guard.ts) refuses naming one. The owner, the
 * local renderer and internal callers get every row.
 */
import type { Context } from "./index"
import { isHubChat } from "./device-input-guard"
import { filterByProject, projectIdOfChat, viewerOf } from "../project-visibility"

type HubFilterContext = Pick<Context, "deviceRoleValue" | "devicePermissions"> & Partial<Pick<Context, "identity" | "memberValue">>

/** True when the caller is a restricted device whose role does not open the hub. */
export function hidesHubChats(ctx: HubFilterContext): boolean {
  return Boolean(ctx.deviceRoleValue && ctx.deviceRoleValue.preset !== "owner" && ctx.devicePermissions && ctx.devicePermissions.areas.hub === "none")
}

/** `items` without those whose chat (`chatIdOf`) is a Hub chat, when the caller may not see the hub. */
export function withoutHubChats<T>(ctx: HubFilterContext, items: T[], chatIdOf: (item: T) => string | null | undefined): T[] {
  // Private projects: rows of a chat of a project the caller may not see are left out for every caller but the owner.
  if (ctx.identity) {
    const viewer = viewerOf({ identity: ctx.identity, deviceRoleValue: ctx.deviceRoleValue, memberValue: ctx.memberValue })
    if (!viewer.owner) items = filterByProject(viewer, items, (item) => projectIdOfChat(chatIdOf(item)))
  }
  if (!hidesHubChats(ctx)) return items
  const known = new Map<string, boolean>()
  return items.filter((item) => {
    const chatId = chatIdOf(item)
    if (!chatId) return true
    let hub = known.get(chatId)
    if (hub === undefined) known.set(chatId, (hub = isHubChat(chatId)))
    return !hub
  })
}
