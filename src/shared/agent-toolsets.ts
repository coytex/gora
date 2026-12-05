/**
 * Agent toolsets: groups of tools the owner turns on or off for Gora's agents, and where each group works.
 * Settings → Инструменты → «Инструменты агентов» is the one place for them.
 *
 * Two kinds:
 * - "gora": tools Gora itself gives every engine in-process (Claude MCP, ACP tool maps, OpenAI-compatible chats): image and
 *   video generation through Студия's providers, and free media processing (ffmpeg on the machine the agent runs on).
 *   Their policy lives in kv `agent_toolsets` (main/lib/agent-toolsets).
 * - "mcp": Gora's built-in MCP servers (Blender, the browser pair, decisions). Their switch and scope are written through to
 *   the existing MCP policy (`claude::__global__::<server>`), so Settings → MCP and this tab never disagree.
 *
 * This file is the contract between main and the renderer. Tool names are stable: agents and prompts refer to them.
 */
import { z } from "zod"
import type { StudioAudioKind, StudioKind } from "./studio"

export const AGENT_TOOLSET_IDS = ["studio-image", "studio-video", "studio-audio", "studio-transcribe", "studio-providers", "media-process", "blender", "browser", "decisions"] as const
export type AgentToolsetId = (typeof AGENT_TOOLSET_IDS)[number]
export const agentToolsetIdSchema = z.enum(AGENT_TOOLSET_IDS)

export interface AgentToolsetSpec {
  id: AgentToolsetId
  kind: "gora" | "mcp"
  /** Tool names the agent sees (gora) — or the MCP server names the set stands for (mcp). */
  tools: readonly string[]
  mcpServers: readonly string[]
  /** Calls cost the owner money (the spend guard applies). */
  paid: boolean
  /** Whether the set can work in the main chat (hub). Gated MCP built-ins never ran there and still do not. */
  hubCapable: boolean
}

export const AGENT_TOOLSETS: Record<AgentToolsetId, AgentToolsetSpec> = {
  "studio-image": { id: "studio-image", kind: "gora", tools: ["studio_models", "generate_image", "studio_job"], mcpServers: [], paid: true, hubCapable: true },
  "studio-video": { id: "studio-video", kind: "gora", tools: ["studio_models", "generate_video", "studio_job"], mcpServers: [], paid: true, hubCapable: true },
  // "paid" means "may cost": a free local model passes the spend guard with an estimate of 0.
  "studio-audio": { id: "studio-audio", kind: "gora", tools: ["studio_models", "generate_speech", "generate_music", "generate_sound", "studio_job"], mcpServers: [], paid: true, hubCapable: true },
  "studio-transcribe": { id: "studio-transcribe", kind: "gora", tools: ["studio_models", "transcribe_audio", "studio_job"], mcpServers: [], paid: true, hubCapable: true },
  // Agents propose Studio providers as data; nothing is enabled until the owner answers a card. A test call may cost, but it goes through the spend guard.
  "studio-providers": {
    id: "studio-providers", kind: "gora",
    tools: ["studio_provider_list", "studio_provider_add", "studio_provider_update", "studio_provider_test", "studio_provider_remove"],
    mcpServers: [], paid: false, hubCapable: true,
  },
  "media-process": {
    id: "media-process", kind: "gora",
    tools: ["media_info", "media_convert", "media_trim", "media_frames", "media_concat", "media_audio"],
    mcpServers: [], paid: false, hubCapable: true,
  },
  blender: { id: "blender", kind: "mcp", tools: [], mcpServers: ["blender"], paid: false, hubCapable: false },
  browser: { id: "browser", kind: "mcp", tools: [], mcpServers: ["interix", "scrapling"], paid: false, hubCapable: true },
  decisions: { id: "decisions", kind: "mcp", tools: [], mcpServers: ["decisions"], paid: false, hubCapable: true },
}

/** Where a toolset works. `hub` is ignored for sets that are not hubCapable. */
export const agentToolsetPolicySchema = z.object({
  enabled: z.boolean(),
  hub: z.boolean(),
  projects: z.enum(["all", "selected"]),
  /** Project paths when `projects` is "selected". */
  projectPaths: z.array(z.string().min(1).max(4096)).max(500),
}).strict()
export type AgentToolsetPolicy = z.infer<typeof agentToolsetPolicySchema>

/** Defaults keep today's behaviour: everything on everywhere it already worked. */
export const DEFAULT_AGENT_TOOLSET_POLICY: AgentToolsetPolicy = { enabled: true, hub: true, projects: "all", projectPaths: [] }

/** The agents' spend guard for paid sets. */
export const agentSpendGuardSchema = z.object({
  /** A request whose estimate is above this (or unknown, for video) waits for the owner's «Разрешить» card in the chat. */
  approveAboveUsd: z.number().min(0).max(1000),
  /** Agents together never spend more than this per calendar month (owner's time zone); 0 = agents may not spend. */
  monthlyCapUsd: z.number().min(0).max(100_000),
}).strict()
export type AgentSpendGuard = z.infer<typeof agentSpendGuardSchema>
export const DEFAULT_AGENT_SPEND_GUARD: AgentSpendGuard = { approveAboveUsd: 0.5, monthlyCapUsd: 20 }

/** Default models agents use when a call names none ("<provider>:<model id>"); null: the agent must pick via studio_models. */
export const agentStudioDefaultsSchema = z.object({
  image: z.string().max(260).nullable(),
  video: z.string().max(260).nullable(),
  // Stored defaults from before audio existed lack these keys: they read as null.
  speech: z.string().max(260).nullable().default(null),
  music: z.string().max(260).nullable().default(null),
  sfx: z.string().max(260).nullable().default(null),
  transcribe: z.string().max(260).nullable().default(null),
}).strict()
export type AgentStudioDefaults = z.infer<typeof agentStudioDefaultsSchema>

export interface AgentToolsetView {
  id: AgentToolsetId
  spec: AgentToolsetSpec
  policy: AgentToolsetPolicy
  /** False when the set cannot run on this server right now (no Blender, no ffmpeg, no Studio provider…). */
  available: boolean
  /** Short machine reason when unavailable: "no-provider" | "no-ffmpeg" | "not-installed". */
  unavailableReason: string | null
}

export interface AgentToolsetsOverview {
  sets: AgentToolsetView[]
  guard: AgentSpendGuard
  defaults: AgentStudioDefaults
  /** What agents spent through Студия this month (USD), and whether part of it is an estimate. */
  agentMonthUsd: number
  agentMonthIncludesEstimates: boolean
}

export const agentToolsetsPatchSchema = z.object({
  policies: z.record(agentToolsetIdSchema, agentToolsetPolicySchema).optional(),
  guard: agentSpendGuardSchema.optional(),
  defaults: agentStudioDefaultsSchema.optional(),
}).strict()
export type AgentToolsetsPatch = z.infer<typeof agentToolsetsPatchSchema>

/**
 * A paid agent request waiting for the owner (a card in the chat, like the Mac mirror card). Approve starts the Студия job
 * on the owner's behalf; the result is posted into the same chat when it is done.
 */
export interface StudioAgentRequest {
  id: string
  chatId: string
  subChatId: string
  status: "awaiting" | "approved" | "declined" | "expired"
  kind: StudioKind
  /** Set when kind is "audio". Absent on requests stored before audio existed. */
  audioKind?: StudioAudioKind | null
  provider: string
  model: string
  modelLabel: string
  prompt: string
  params: {
    aspectRatio: string | null; resolution: string | null; duration: number | null; count: number; audio: boolean | null
    /** Audio and transcript requests (absent on older requests). */
    voice?: string | null; language?: string | null; chars?: number | null; audioSeconds?: number | null
  }
  estimateUsd: number | null
  /** The Студия generation started on approval. */
  generationId: string | null
  createdAt: number
  decidedAt: number | null
}

/**
 * The `agentToolsets` tRPC router (main/lib/trpc/routers/agent-toolsets.ts):
 *   overview()                     → AgentToolsetsOverview      query
 *   update(agentToolsetsPatchSchema) → AgentToolsetsOverview    mutation, owner only
 * and on the `studio` router, for the chat card:
 *   agentRequest({ id })           → StudioAgentRequest | null  query
 *   approveAgentRequest({ id })    → StudioAgentRequest          mutation, owner only
 *   declineAgentRequest({ id })    → StudioAgentRequest          mutation, owner only
 */
export const AGENT_TOOLSETS_PROCEDURES = ["overview", "update"] as const
export const STUDIO_AGENT_REQUEST_PROCEDURES = ["agentRequest", "approveAgentRequest", "declineAgentRequest"] as const

/** The tool result of a paid call that waits for the owner; the renderer mounts the card from it. */
export interface StudioPendingApprovalResult {
  ok: true
  pendingApproval: true
  requestId: string
  note: string
}
export const isStudioPendingApproval = (value: unknown): value is StudioPendingApprovalResult =>
  typeof value === "object" && value !== null && (value as { pendingApproval?: unknown }).pendingApproval === true &&
  typeof (value as { requestId?: unknown }).requestId === "string"

const MAX_RESULT_DEPTH = 6
const parseJsonObject = (text: string): unknown => {
  const trimmed = text.trim()
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return undefined
  try { return JSON.parse(trimmed) } catch { return undefined }
}

/**
 * Every object a tool result may carry its answer in, outermost first. Engines hand the same answer over in different
 * wrappers: the plain object (Claude in-process), a JSON string (ACP), MCP content (`{ content: [{ type: "text", text }] }`
 * or the bare array, each text possibly JSON; OpenAI-compatible engines store it so), the AI SDK's `{ type: "json", value }`
 * / `{ value }`, and a level of `output` or `result` around any of them.
 */
export function toolResultObjects(output: unknown): Record<string, unknown>[] {
  const found: Record<string, unknown>[] = []
  const visit = (value: unknown, depth: number): void => {
    if (value === null || value === undefined || depth > MAX_RESULT_DEPTH) return
    if (typeof value === "string") return visit(parseJsonObject(value), depth + 1)
    if (Array.isArray(value)) {
      const texts: string[] = []
      for (const item of value) {
        if (item && typeof item === "object" && typeof (item as { text?: unknown }).text === "string") texts.push((item as { text: string }).text)
        else visit(item, depth + 1)
      }
      for (const text of texts) visit(text, depth + 1)
      // One JSON answer split over several text items
      if (texts.length > 1) visit(texts.join(""), depth + 1)
      return
    }
    if (typeof value !== "object") return
    const record = value as Record<string, unknown>
    found.push(record)
    if (typeof record.text === "string") visit(record.text, depth + 1)
    for (const key of ["content", "value", "structuredContent", "output", "result"] as const) {
      if (record[key] !== undefined) visit(record[key], depth + 1)
    }
  }
  visit(output, 0)
  return found
}

/** The pending-approval answer inside a tool result of any engine (null when the result is anything else). */
export function findStudioPendingApproval(output: unknown): StudioPendingApprovalResult | null {
  for (const candidate of toolResultObjects(output)) {
    if (isStudioPendingApproval(candidate) && candidate.requestId) return candidate
  }
  return null
}

/**
 * The tool result of studio_provider_add / studio_provider_update when the owner must answer: the renderer mounts the «Подключить
 * провайдера» card from it. `id` is the spec id (for example acme-media), the argument of the studio.customProvider query.
 */
export interface StudioPendingProviderResult {
  ok: true
  pendingProvider: true
  id: string
  providerId: string
  note: string
}
export const isStudioPendingProvider = (value: unknown): value is StudioPendingProviderResult =>
  typeof value === "object" && value !== null && (value as { pendingProvider?: unknown }).pendingProvider === true &&
  typeof (value as { id?: unknown }).id === "string"

/** The pending-provider answer inside a tool result of any engine (null when the result is anything else). */
export function findStudioPendingProvider(output: unknown): StudioPendingProviderResult | null {
  for (const candidate of toolResultObjects(output)) {
    if (isStudioPendingProvider(candidate) && candidate.id) return candidate
  }
  return null
}
