import { findCommandPath } from "./provider-connect/command-path"
import { asc, eq } from "drizzle-orm"
import { z } from "zod"
import { agentProviders, getDatabase } from "./db"
import { getRuntime } from "../runtime"
import {
  customAcpAgentId,
  customAcpProviderId,
  isCustomAcpProviderId,
  type CustomAcpProviderId,
} from "../../shared/custom-acp"
import { isLocalCodingProviderId } from "../../shared/local-coding"
import { specAvailability } from "./acp-agents/availability"
import { specAgents, specForProvider } from "./acp-agents/specs"
import type { AcpAgentSpec } from "../../shared/acp-agent-spec"
import { getLocalCodingAgent, listLocalCodingAgents, resolveLocalCodingAgent, type LocalCodingAgent } from "./local-coding-agents"

export const customAcpAgentInputSchema = z.object({
  label: z.string().trim().min(1).max(80),
  command: z.string().trim().min(1).max(1_000),
  args: z.array(z.string().max(1_000)).max(50).default([]),
  /** Values replace stored ones; omit to keep, null to clear all. */
  env: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/), z.string().max(8_000)).nullable().optional(),
  model: z.string().trim().max(300).nullable().optional(),
  template: z.string().max(40).nullable().optional(),
  enabled: z.boolean().default(true),
})
export type CustomAcpAgentInput = z.infer<typeof customAcpAgentInputSchema>

export interface CustomAcpAgentPublic {
  id: string
  providerId: CustomAcpProviderId
  label: string
  command: string
  args: string[]
  envKeys: string[]
  model: string | null
  template: string | null
  enabled: boolean
  installed: boolean
  available: boolean
  detail: string | null
}

export interface ResolvedCustomAcpAgent {
  providerId: CustomAcpProviderId
  label: string
  command: string
  args: string[]
  env: Record<string, string>
  model: string
  /** Set for a local model connection's Qwen Code wrapper: the model is passed per launch. */
  local?: { baseUrl: string }
}

type Row = typeof agentProviders.$inferSelect

function parseArray(raw: string | null | undefined): string[] {
  try {
    const value = JSON.parse(raw ?? "[]")
    return Array.isArray(value) ? value.filter((v) => typeof v === "string") : []
  } catch {
    return []
  }
}

export { findCommandPath }

function encryptEnv(env: Record<string, string>): string | null {
  if (Object.keys(env).length === 0) return null
  const { secrets } = getRuntime()
  if (!secrets.isProtected()) {
    throw new Error("Secure storage is unavailable, so environment secrets cannot be saved.")
  }
  return secrets.encryptString(JSON.stringify(env)).toString("base64")
}

function decryptEnv(row: Row): Record<string, string> {
  if (!row.envEncrypted) return {}
  try {
    const parsed = JSON.parse(getRuntime().secrets.decryptString(Buffer.from(row.envEncrypted, "base64")))
    return parsed && typeof parsed === "object" ? (parsed as Record<string, string>) : {}
  } catch (error) {
    console.warn(`[custom-acp] could not decrypt env for ${row.id}:`, error)
    return {}
  }
}

function toPublic(row: Row): CustomAcpAgentPublic {
  const path = findCommandPath(row.command)
  const installed = Boolean(path)
  return {
    id: row.id,
    providerId: customAcpProviderId(row.id),
    label: row.label,
    command: row.command,
    args: parseArray(row.args),
    envKeys: parseArray(row.envKeys),
    model: row.model,
    template: row.template,
    enabled: row.enabled,
    installed,
    available: row.enabled && installed,
    detail: !row.enabled
      ? "Disabled in Settings."
      : installed
        ? null
        : `\`${row.command}\` was not found on PATH.`,
  }
}

function slugify(label: string): string {
  return (
    label
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "agent"
  )
}

export function listCustomAcpAgents(): CustomAcpAgentPublic[] {
  return getDatabase().select().from(agentProviders).orderBy(asc(agentProviders.createdAt)).all().map(toPublic)
}

/** A registry agent (Antigravity, Grok) in the custom ACP shape (no secrets; the registry is its definition). */
function specToPublic(spec: AcpAgentSpec): CustomAcpAgentPublic {
  const state = specAvailability(spec)
  return {
    id: spec.providerId.slice("acp:".length),
    providerId: spec.providerId as CustomAcpProviderId,
    label: spec.label,
    command: spec.launch.bin,
    args: spec.launch.args,
    envKeys: [],
    model: null,
    template: "acp-spec",
    enabled: true,
    installed: state.installed,
    available: state.available,
    detail: state.detail,
  }
}

export function getCustomAcpAgent(providerId: string): CustomAcpAgentPublic | null {
  if (!isCustomAcpProviderId(providerId)) return null
  const registry = specForProvider(providerId)
  if (registry) return specToPublic(registry)
  const row = getDatabase()
    .select()
    .from(agentProviders)
    .where(eq(agentProviders.id, customAcpAgentId(providerId)))
    .get()
  if (row) return toPublic(row)
  const local = getLocalCodingAgent(providerId)
  return local ? localToPublic(local) : null
}

/** A local model connection's coding agent in the custom ACP shape (no secrets). */
export function localToPublic(agent: LocalCodingAgent): CustomAcpAgentPublic {
  return {
    id: agent.id,
    providerId: agent.providerId,
    label: agent.label,
    command: "qwen",
    args: [],
    envKeys: [],
    model: agent.model,
    template: "local-coding",
    enabled: agent.enabled,
    installed: agent.installed,
    available: agent.available,
    detail: agent.detail,
  }
}

/**
 * Agents a task chat or a managed subagent can run on besides the built-in
 * providers: the owner's custom ACP agents plus one Qwen Code wrapper per
 * local model connection (a real agent with the same id wins).
 */
export function listCodingAcpAgents(): { custom: CustomAcpAgentPublic[]; local: LocalCodingAgent[] } {
  // The registry agents (template `acp-spec`) ride with the owner's custom ones; the catalog lists them from their specs.
  const registry = specAgents()
  const registryIds = new Set(registry.map(spec => spec.providerId))
  // The registry is the definition of its ids (getCustomAcpAgent and the launch read it first): a stored row of the same id stays hidden.
  const custom = [...listCustomAcpAgents().filter(agent => !registryIds.has(agent.providerId)), ...registry.map(specToPublic)]
  const taken = new Set(custom.map(agent => agent.providerId))
  return { custom, local: listLocalCodingAgents().filter(agent => !taken.has(agent.providerId)) }
}

export function createCustomAcpAgent(rawInput: CustomAcpAgentInput): CustomAcpAgentPublic {
  const input = customAcpAgentInputSchema.parse(rawInput)
  const db = getDatabase()
  const base = slugify(input.label)
  let id = base
  for (let n = 2; db.select({ id: agentProviders.id }).from(agentProviders).where(eq(agentProviders.id, id)).get(); n++) {
    id = `${base}-${n}`
  }
  const env = input.env ?? {}
  const now = new Date()
  const row = db
    .insert(agentProviders)
    .values({
      id,
      label: input.label,
      command: input.command,
      args: JSON.stringify(input.args),
      envEncrypted: encryptEnv(env),
      envKeys: JSON.stringify(Object.keys(env)),
      model: input.model || null,
      template: input.template ?? null,
      enabled: input.enabled,
      createdAt: now,
      updatedAt: now,
    })
    .returning()
    .get()
  return toPublic(row)
}

export function updateCustomAcpAgent(id: string, rawInput: CustomAcpAgentInput): CustomAcpAgentPublic {
  const input = customAcpAgentInputSchema.parse(rawInput)
  const db = getDatabase()
  const existing = db.select().from(agentProviders).where(eq(agentProviders.id, id)).get()
  if (!existing) throw new Error("ACP agent not found")
  const values: Partial<typeof agentProviders.$inferInsert> = {
    label: input.label,
    command: input.command,
    args: JSON.stringify(input.args),
    model: input.model || null,
    template: input.template ?? existing.template,
    enabled: input.enabled,
    updatedAt: new Date(),
  }
  if (input.env === null) {
    values.envEncrypted = null
    values.envKeys = "[]"
  } else if (input.env) {
    // Empty values keep the stored secret for that key.
    const merged = { ...decryptEnv(existing) }
    for (const [key, value] of Object.entries(input.env)) {
      if (value) merged[key] = value
    }
    for (const key of Object.keys(merged)) {
      if (!(key in input.env)) delete merged[key]
    }
    values.envEncrypted = encryptEnv(merged)
    values.envKeys = JSON.stringify(Object.keys(merged))
  }
  const row = db.update(agentProviders).set(values).where(eq(agentProviders.id, id)).returning().get()
  return toPublic(row!)
}

export function deleteCustomAcpAgent(id: string): boolean {
  return getDatabase().delete(agentProviders).where(eq(agentProviders.id, id)).run().changes > 0
}

/** Runtime config for an enabled custom agent; throws a readable error otherwise. */
export function resolveCustomAcpAgent(providerId: string): ResolvedCustomAcpAgent {
  if (!isCustomAcpProviderId(providerId)) throw new Error(`Unknown ACP agent: ${providerId}`)
  const registry = specForProvider(providerId)
  if (registry) {
    const state = specAvailability(registry)
    if (!state.available) throw new Error(state.detail ?? `${registry.label} is not available.`)
    return { providerId, label: registry.label, command: registry.launch.bin, args: registry.launch.args, env: {}, model: "" }
  }
  const row = getDatabase()
    .select()
    .from(agentProviders)
    .where(eq(agentProviders.id, customAcpAgentId(providerId)))
    .get()
  if (!row && isLocalCodingProviderId(providerId)) {
    const local = resolveLocalCodingAgent(providerId)
    return { providerId, label: local.label, command: local.command, args: local.args, env: local.env, model: local.model, local: { baseUrl: local.baseUrl } }
  }
  if (!row) throw new Error(`ACP agent ${providerId} no longer exists. Re-add it in Settings → ACP Agents.`)
  if (!row.enabled) throw new Error(`${row.label} is disabled in Settings → ACP Agents.`)
  if (!findCommandPath(row.command)) {
    throw new Error(`${row.label}: \`${row.command}\` was not found. Install it, then try again.`)
  }
  return {
    providerId,
    label: row.label,
    command: row.command,
    args: parseArray(row.args),
    env: decryptEnv(row),
    model: row.model ?? "",
  }
}
