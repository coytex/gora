/**
 * Where the owner's routing policy lives: kv `subagent_routing` (global),
 * `subagent_routing:project:<projectId>` (a project's override) and
 * `model_profiles` (capability overrides). Revision-checked writes like
 * `models_config`; reads never throw (a broken value is an empty policy).
 */
import type Database from "better-sqlite3"
import { eq } from "drizzle-orm"
import { kv } from "../db/kv"
import { chats, getDatabase } from "../db"
import {
  emptyRoutingPolicy,
  mergeRoutingPolicy,
  projectRoutingOverrideSchema,
  routingPolicySchema,
  type EffectiveRoutingPolicy,
  type ProjectRoutingOverride,
  type SaveRoutingPolicyInput,
  type SubagentRoutingPolicy,
} from "../../../shared/subagent-routing"
import { profileOverridesSchema, type ProfileOverrides } from "../../../shared/model-profiles"

export const GLOBAL_ROUTING_KEY = "subagent_routing"
export const PROFILES_KEY = "model_profiles"
export const projectRoutingKey = (projectId: string) => `subagent_routing:project:${projectId}`

type Sqlite = Database.Database | undefined

export function readGlobalRouting(sqlite?: Sqlite): SubagentRoutingPolicy {
  try {
    const parsed = routingPolicySchema.safeParse(kv.getJson(GLOBAL_ROUTING_KEY, sqlite))
    return parsed.success ? parsed.data : emptyRoutingPolicy()
  } catch {
    return emptyRoutingPolicy()
  }
}

export function readProjectRouting(projectId: string, sqlite?: Sqlite): ProjectRoutingOverride | null {
  try {
    const parsed = projectRoutingOverrideSchema.safeParse(kv.getJson(projectRoutingKey(projectId), sqlite))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

/** The policy the gate applies: the global one with the project's override merged in. */
export function getEffectiveRoutingPolicy(projectId?: string | null, sqlite?: Sqlite): EffectiveRoutingPolicy {
  return mergeRoutingPolicy(readGlobalRouting(sqlite), projectId ? readProjectRouting(projectId, sqlite) : null)
}

export type SaveRoutingResult =
  | { ok: true; revision: number }
  | { ok: false; reason: "conflict"; currentRevision: number }

/** Replaces the stored policy of the scope with the saved fields over the current one; the revision must match. */
export function saveRoutingPolicy(input: SaveRoutingPolicyInput, sqlite?: Sqlite, now: () => number = Date.now): SaveRoutingResult {
  const at = now()
  if (input.scope.kind === "global") {
    const current = readGlobalRouting(sqlite)
    if (current.revision !== input.expectedRevision) return { ok: false, reason: "conflict", currentRevision: current.revision }
    const { enabled: _enabled, ...fields } = input.policy
    const next: SubagentRoutingPolicy = {
      ...current,
      ...Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)),
      version: 1, revision: current.revision + 1, updatedAt: at,
    } as SubagentRoutingPolicy
    kv.setJson(GLOBAL_ROUTING_KEY, next, sqlite)
    return { ok: true, revision: next.revision }
  }
  const key = projectRoutingKey(input.scope.projectId)
  const current = readProjectRouting(input.scope.projectId, sqlite)
  const currentRevision = current?.revision ?? 0
  if (currentRevision !== input.expectedRevision) return { ok: false, reason: "conflict", currentRevision }
  const next: ProjectRoutingOverride = {
    ...(current ?? { version: 1 as const, revision: 0, updatedAt: 0, enabled: false }),
    ...Object.fromEntries(Object.entries(input.policy).filter(([, value]) => value !== undefined)),
    version: 1, revision: currentRevision + 1, updatedAt: at,
  } as ProjectRoutingOverride
  kv.setJson(key, next, sqlite)
  return { ok: true, revision: next.revision }
}

export function readProfileOverrides(sqlite?: Sqlite): ProfileOverrides | null {
  try {
    const parsed = profileOverridesSchema.safeParse(kv.getJson(PROFILES_KEY, sqlite))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

export function saveProfileOverrides(input: { expectedRevision: number; overrides: ProfileOverrides["overrides"] }, sqlite?: Sqlite): { ok: true; revision: number } | { ok: false; reason: "conflict"; currentRevision: number } {
  const current = readProfileOverrides(sqlite)
  const currentRevision = current?.revision ?? 0
  if (currentRevision !== input.expectedRevision) return { ok: false, reason: "conflict", currentRevision }
  const next: ProfileOverrides = { revision: currentRevision + 1, overrides: input.overrides }
  kv.setJson(PROFILES_KEY, next, sqlite)
  return { ok: true, revision: next.revision }
}

/** The project a chat belongs to, or null (no project, no database). */
export function projectIdOfChat(chatId: string | null | undefined): string | null {
  if (!chatId) return null
  try {
    return getDatabase().select({ projectId: chats.projectId }).from(chats).where(eq(chats.id, chatId)).get()?.projectId ?? null
  } catch {
    return null
  }
}

/** The effective policy for the project a chat belongs to. */
export function getEffectiveRoutingPolicyForChat(chatId: string | null | undefined): EffectiveRoutingPolicy {
  return getEffectiveRoutingPolicy(projectIdOfChat(chatId))
}

/** A cache key that changes with the policy and the profile overrides. */
export function routingCacheKey(projectId?: string | null): string {
  return `${getEffectiveRoutingPolicy(projectId).revisionKey}/${readProfileOverrides()?.revision ?? 0}`
}
