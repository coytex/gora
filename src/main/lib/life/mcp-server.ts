/**
 * Hub tools for the engines: the Claude MCP server and the ACP tool map are
 * generated from the one registry (hub-tools.ts); the run-scoped trace
 * side-channel lets ACP streams recover tool names and results the agent's
 * own protocol hides.
 */
import { tool as aiTool, type Tool } from "ai"
import { eq } from "drizzle-orm"
import { z } from "zod"
import {
  annotateAcpMcpResult,
  type AcpMcpToolTrace,
  type AcpMcpTraceResolver,
  GORA_LIFE_SERVER,
} from "../../../shared/acp-mcp-tool-normalizer"
import { chats, getDatabase, isDatabaseOpen } from "../db"
import type { WorkspaceAgentToolContext } from "../workspace-agent-tool"
import { hubToolDefinitions, type HubToolExtra } from "./hub-tools"
import { prepareHubContext } from "./hub-turn"

const TRACE_TTL_MS = 10 * 60 * 1000
const MAX_TRACES = 64

/**
 * Traces carry Hub tool results (personal data). Every trace belongs to a
 * scope (one ACP Hub run, e.g. `${subChatId}:${runId}`) and is only visible
 * to resolvers bound to that same scope, so a result can never be attributed
 * to another chat's stream. Tools created without a scope record nothing.
 */
type TraceEntry = AcpMcpToolTrace & {
  scope: string
  keys: string[]
  consumed: boolean
  boundTo?: string
}

const tracesByKey = new Map<string, TraceEntry>()
const recentTraces: TraceEntry[] = []

function scopedKey(scope: string, key: string): string {
  return `${scope}|${key}`
}

function dropTraceEntry(entry: TraceEntry) {
  for (const key of entry.keys) {
    if (tracesByKey.get(key) === entry) tracesByKey.delete(key)
  }
}

function pruneAcpMcpToolTraces(now = Date.now()) {
  while (recentTraces.length > MAX_TRACES) {
    const oldest = recentTraces.shift()
    if (!oldest) break
    dropTraceEntry(oldest)
  }

  for (let i = recentTraces.length - 1; i >= 0; i--) {
    const entry = recentTraces[i]
    if (now - entry.recordedAt <= TRACE_TTL_MS) continue
    recentTraces.splice(i, 1)
    dropTraceEntry(entry)
  }
}

/** Drop every trace of a finished run so its results do not linger. */
export function clearAcpMcpToolTraces(scope: string): void {
  const key = scope.trim()
  if (!key) return
  for (let i = recentTraces.length - 1; i >= 0; i--) {
    const entry = recentTraces[i]
    if (entry.scope !== key) continue
    recentTraces.splice(i, 1)
    dropTraceEntry(entry)
  }
}

function toArgsRecord(args: unknown): Record<string, unknown> {
  if (typeof args === "object" && args !== null && !Array.isArray(args)) {
    return { ...(args as Record<string, unknown>) }
  }
  return {}
}

/**
 * Side-channel for ACP ToolProxy → UI normalizer.
 * Cursor session updates often arrive as title `MCP: tool` with empty args;
 * we record the real server/tool/args/result here when Hub tools execute.
 *
 * Upserts by toolCallId (or latest matching tool name within the same scope)
 * so the early pre-execute record and the post-execute record share one slot.
 */
export function recordAcpMcpToolTrace(input: {
  scope: string
  toolCallId?: string
  server?: string
  tool: string
  args: unknown
  result?: unknown
}): AcpMcpToolTrace | null {
  const scope = input.scope.trim()
  if (!scope) return null
  pruneAcpMcpToolTraces()

  const tool = input.tool.trim()
  const server = input.server?.trim() || GORA_LIFE_SERVER
  const args = toArgsRecord(input.args)
  const idKey =
    input.toolCallId && input.toolCallId.trim()
      ? scopedKey(scope, `id:${input.toolCallId.trim()}`)
      : null

  const existing =
    (idKey ? tracesByKey.get(idKey) : null) ||
    // Prefer an unbound in-flight entry for the same tool (early→late update)
    [...recentTraces]
      .reverse()
      .find(
        (entry) =>
          entry.scope === scope &&
          !entry.consumed &&
          entry.tool === tool &&
          entry.server === server &&
          entry.result === undefined,
      ) ||
    null

  if (existing) {
    existing.server = server
    existing.tool = tool
    existing.args = args
    if (input.result !== undefined) existing.result = input.result
    existing.recordedAt = Date.now()
    existing.consumed = false
    if (idKey && !existing.keys.includes(idKey)) {
      tracesByKey.set(idKey, existing)
      existing.keys.push(idKey)
    }
    return toPublicTrace(existing)
  }

  const trace: TraceEntry = {
    scope,
    server,
    tool,
    args,
    result: input.result,
    recordedAt: Date.now(),
    keys: [],
    consumed: false,
  }

  if (idKey) {
    tracesByKey.set(idKey, trace)
    trace.keys.push(idKey)
  }
  recentTraces.push(trace)
  return toPublicTrace(trace)
}

export function lookupAcpMcpToolTrace(
  scope: string,
  toolCallId: string,
): AcpMcpToolTrace | null {
  pruneAcpMcpToolTraces()
  const key = toolCallId.trim()
  if (!key || !scope) return null
  const entry = tracesByKey.get(scopedKey(scope, `id:${key}`)) || null
  return entry ? toPublicTrace(entry) : null
}

function toPublicTrace(entry: TraceEntry): AcpMcpToolTrace {
  return {
    server: entry.server,
    tool: entry.tool,
    args: entry.args,
    result: entry.result,
    recordedAt: entry.recordedAt,
  }
}

function findTraceEntry(
  scope: string,
  hint?: {
    toolCallId?: string
    tool?: string
  },
): TraceEntry | null {
  if (!scope) return null
  const toolCallId = hint?.toolCallId?.trim()

  if (toolCallId) {
    const byId = tracesByKey.get(scopedKey(scope, `id:${toolCallId}`))
    if (byId && !byId.consumed) return byId
  }

  // Positional fallback only inside this run's own traces (Cursor's MCP proxy
  // uses different ids than the in-process tool call). Never cross scopes.
  for (const entry of recentTraces) {
    if (entry.scope !== scope) continue
    if (entry.consumed) continue
    if (entry.boundTo && (!toolCallId || entry.boundTo !== toolCallId)) continue
    if (hint?.tool && entry.tool !== hint.tool) continue
    return entry
  }

  return null
}

/** Non-destructive match for live stream chunks (persist will consume). */
export function peekAcpMcpToolTrace(
  scope: string,
  hint?: {
    toolCallId?: string
    tool?: string
  },
): AcpMcpToolTrace | null {
  pruneAcpMcpToolTraces()
  const entry = findTraceEntry(scope, hint)
  return entry ? toPublicTrace(entry) : null
}

export function consumeAcpMcpToolTrace(
  scope: string,
  hint?: {
    toolCallId?: string
    tool?: string
  },
): AcpMcpToolTrace | null {
  pruneAcpMcpToolTraces()
  const entry = findTraceEntry(scope, hint)
  if (!entry) return null
  entry.consumed = true
  return toPublicTrace(entry)
}

export function bindAcpMcpToolTrace(
  scope: string,
  toolCallId: string,
  trace: AcpMcpToolTrace,
): void {
  const key = toolCallId.trim()
  if (!key || !scope) return
  pruneAcpMcpToolTraces()

  // Only ever bind a trace that was recorded in this scope.
  const existing =
    recentTraces.find(
      (entry) =>
        entry.scope === scope &&
        entry.tool === trace.tool &&
        entry.recordedAt === trace.recordedAt &&
        entry.server === trace.server,
    ) || null
  if (!existing) return

  existing.boundTo = key
  const idKey = scopedKey(scope, `id:${key}`)
  tracesByKey.set(idKey, existing)
  if (!existing.keys.includes(idKey)) existing.keys.push(idKey)
}

/**
 * Resolver bound to one run's trace scope. `peek` for the live stream path
 * (persist will consume), `consume` for the persist path.
 */
export function getAcpMcpToolTraceResolver(
  scope: string,
  mode: "peek" | "consume" = "consume",
): AcpMcpTraceResolver {
  return {
    lookup: (toolCallId) => lookupAcpMcpToolTrace(scope, toolCallId),
    consume: (hint) =>
      mode === "peek"
        ? peekAcpMcpToolTrace(scope, hint)
        : consumeAcpMcpToolTrace(scope, hint),
    bind: (toolCallId, trace) => bindAcpMcpToolTrace(scope, toolCallId, trace),
  }
}

/**
 * @deprecated Unscoped resolvers never match anything (traces are run-scoped).
 * Use `getAcpMcpToolTraceResolver(scope, mode)` with the run's trace scope.
 */
export const acpMcpToolSideChannel = getAcpMcpToolTraceResolver("", "consume")

/** @deprecated See {@link acpMcpToolSideChannel}. */
export const acpMcpToolStreamSideChannel = getAcpMcpToolTraceResolver(
  "",
  "peek",
)

function withAcpMcpTrace<TArgs extends Record<string, unknown>, TResult>(
  toolName: string,
  execute: (args: TArgs, options: { toolCallId?: string; signal?: AbortSignal }) => Promise<TResult>,
  traceScope?: string,
) {
  return async (
    args: TArgs,
    options?: { toolCallId?: string; abortSignal?: AbortSignal },
  ): Promise<TResult> => {
    const toolCallId =
      typeof options?.toolCallId === "string" ? options.toolCallId : undefined

    if (traceScope) {
      // Record early so stream normalisation can peek before the call finishes.
      recordAcpMcpToolTrace({
        scope: traceScope,
        toolCallId,
        server: GORA_LIFE_SERVER,
        tool: toolName,
        args,
      })
    }

    const result = await execute(args, { toolCallId, signal: options?.abortSignal })

    if (traceScope) {
      recordAcpMcpToolTrace({
        scope: traceScope,
        toolCallId,
        server: GORA_LIFE_SERVER,
        tool: toolName,
        args,
        result,
      })
    }

    // Embed server/tool in the MCP payload so live UI can recover the name
    // even when Cursor's session title stays the opaque "MCP: tool".
    return annotateAcpMcpResult(result, toolName, GORA_LIFE_SERVER) as TResult
  }
}

export function isHubChat(chatId: string): boolean {
  if (!isDatabaseOpen()) return false
  try {
    const db = getDatabase()
    const row = db
      .select({ kind: chats.kind })
      .from(chats)
      .where(eq(chats.id, chatId))
      .get()
    return row?.kind === "hub"
  } catch {
    return false
  }
}

/** @deprecated Prefer prepareHubContext().systemPrompt for Hub turns. */
export function buildLifeGuideAppend(): string {
  return prepareHubContext().systemPrompt
}

/** Claude Code forwards the tool_use id in `_meta`; the phone reports device actions by it. */
function mcpExtra(extra: unknown): HubToolExtra {
  const e = extra as { _meta?: Record<string, unknown>; signal?: AbortSignal } | undefined
  const toolCallId = e?._meta?.["claudecode/toolUseId"]
  return { toolCallId: typeof toolCallId === "string" ? toolCallId : undefined, signal: e?.signal }
}

/**
 * In-process Claude Agent SDK MCP server for the hub tools (`gora-life`).
 * Call only for hub and document chats.
 */
export async function createGoraLifeMcpServer(context: WorkspaceAgentToolContext) {
  const { createSdkMcpServer, tool } = await import("@anthropic-ai/claude-agent-sdk")
  return createSdkMcpServer({
    name: GORA_LIFE_SERVER,
    version: "1.0.0",
    tools: hubToolDefinitions(context).map((definition) =>
      tool(definition.name, definition.description, definition.shape, async (args, extra) => {
        const { toolCallId, signal } = mcpExtra(extra)
        return withAcpMcpTrace(definition.name, definition.handler)(args as Record<string, unknown>, { toolCallId, abortSignal: signal })
      }),
    ),
  })
}

/**
 * The same tools as AI SDK tools for the ACP engines and compatible endpoints
 * (merge into `acpTools({ ... })`). Each execute records a run-scoped trace so
 * ACP streams can recover the tool name and result for the UI.
 */
export function createLifeAcpTools(
  context: WorkspaceAgentToolContext,
  options?: {
    /** Run-scoped trace key; only ACP Hub streams that normalize need it. */
    traceScope?: string
  },
): Record<string, Tool<any, any>> {
  return Object.fromEntries(hubToolDefinitions(context).map((definition) => [
    definition.name,
    aiTool({
      description: definition.description,
      inputSchema: z.object(definition.shape),
      execute: withAcpMcpTrace(definition.name, (args, extra) => definition.handler(args, { toolCallId: extra.toolCallId, signal: extra.signal }), options?.traceScope),
    }),
  ]))
}

