/**
 * The tools of the plugins' remote servers, given to every engine by Gora itself: the hub is the only client of the servers, the
 * engines see ordinary tools. Claude gets one in-process MCP server per plugin (`gora-plugin-<id>`, tool names as the plugin names
 * them), Codex, Kimi, custom ACP agents and API agents get AI SDK tools named `plugin_<id>__<tool>`. No engine config holds an
 * address with a credential, a token or a key.
 *
 * Paid tools (the overlay marks them) are run for an agent only in a project whose owner allowed it, up to 2 directions at a time
 * and a daily cap (design/provider/settings.ts). A tool that waits is cut at 45 s and answers «still running, call again».
 */
import { createHash } from "node:crypto"
import { jsonSchema, tool as aiTool } from "ai"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js"
import { extIdOf } from "../../../../shared/plugin-ext"
import { agentMayRunPaid } from "../../design/provider/settings"
import { createLogger } from "../../log"
import { activeGoraMcpServers } from "../active"
import { getInstalledExt } from "../ext/store"
import { HubError, getPluginHub, type PluginHub } from "./hub"
import { mapToolResult } from "./result"

const log = createLogger("plugin-hub-expose")
const LIST_DEADLINE_MS = 8_000
const BACKOFF_MS = 30_000
const WAIT_CLAMP_MS = 45_000

export interface ExposeContext { projectPath: string | null; signal?: AbortSignal; hub?: PluginHub; now?: () => number }

export interface ExposedTool {
  wire: string
  pluginId: string
  server: string
  name: string
  description: string
  inputSchema: Record<string, unknown>
  paid: boolean
  waits: boolean
}

const failed = new Map<string, { until: number; epoch: number }>()
export const resetExposeBackoff = (): void => failed.clear()

export function wireName(pluginId: string, tool: string, taken: ReadonlySet<string>, server?: string): string {
  const base = `plugin_${pluginId}__${server ? `${server}__` : ""}${tool}`.replace(/[^A-Za-z0-9_-]/g, "_")
  if (base.length <= 64 && !taken.has(base)) return base
  const hash = createHash("sha256").update(`${pluginId}\0${server ?? ""}\0${tool}`).digest("hex").slice(0, 6)
  return `${base.slice(0, 57)}_${hash}`
}

/** Every tool the connected plugin servers of this project offer now. A server that is not signed in or does not answer is left out (retried after 30 s). */
export async function listExposedTools(ctx: ExposeContext): Promise<ExposedTool[]> {
  const hub = ctx.hub ?? getPluginHub()
  const now = ctx.now ?? Date.now
  const servers = await activeGoraMcpServers({ projectPath: ctx.projectPath, hub: "only" })
  const found: ExposedTool[] = []
  const stop = new AbortController()
  const deadline = setTimeout(() => stop.abort(), LIST_DEADLINE_MS)
  const infos = new Map<string, Awaited<ReturnType<typeof getInstalledExt>>>()
  await Promise.all(servers.map(async (server) => {
    const pluginId = extIdOf(server.owner)
    const serverName = server.hubName ?? server.name
    const key = `${pluginId}/${serverName}`
    const earlier = failed.get(key)
    if (earlier && earlier.until > now() && earlier.epoch === hub.epoch) return
    try {
      if (!infos.has(pluginId)) infos.set(pluginId, await getInstalledExt(pluginId))
      const info = infos.get(pluginId)
      if (!info) return
      const listed = await Promise.race([hub.tools(pluginId, serverName), new Promise<never>((_, reject) => stop.signal.addEventListener("abort", () => reject(new Error("timeout")), { once: true }))])
      for (const remote of listed) {
        // What deletes or publishes the owner's work is not an agent tool at all.
        if (info.info.ownerOnlyTools?.includes(remote.name)) continue
        found.push({
          wire: "", pluginId, server: serverName, name: remote.name,
          description: info.info.paidTools.includes(remote.name) ? `${remote.description}\n(Costs the owner's credits: use it only when the work needs it.)` : remote.description,
          inputSchema: remote.inputSchema, paid: info.info.paidTools.includes(remote.name), waits: info.info.capabilities.design?.wait === remote.name,
        })
      }
      failed.delete(key)
    } catch (error) {
      failed.set(key, { until: now() + BACKOFF_MS, epoch: hub.epoch })
      if (!(error instanceof HubError && error.reason === "not_connected")) log.warn(`plugin ${key} left out: ${error instanceof Error ? error.message : String(error)}`)
    }
  }))
  clearTimeout(deadline)
  found.sort((a, b) => (a.pluginId + a.server + a.name).localeCompare(b.pluginId + b.server + b.name))
  const taken = new Set<string>()
  const byPluginTool = new Map<string, number>()
  for (const item of found) byPluginTool.set(`${item.pluginId}/${item.name}`, (byPluginTool.get(`${item.pluginId}/${item.name}`) ?? 0) + 1)
  for (const item of found) {
    item.wire = wireName(item.pluginId, item.name, taken, (byPluginTool.get(`${item.pluginId}/${item.name}`) ?? 1) > 1 ? item.server : undefined)
    taken.add(item.wire)
  }
  return found
}

export interface ToolOutput { text: string; images: Array<{ data: string; mimeType: string }>; isError: boolean }

const asText = (text: string, isError = true): ToolOutput => ({ text, images: [], isError })

/** Runs one exposed tool for an agent. Never throws: a failure is the tool's text. */
export async function callExposedTool(item: ExposedTool, args: unknown, ctx: ExposeContext): Promise<ToolOutput> {
  const hub = ctx.hub ?? getPluginHub()
  const input = (args && typeof args === "object" && !Array.isArray(args) ? args : {}) as Record<string, unknown>
  let refund: (() => Promise<void>) | null = null
  if (item.paid) {
    const verdict = await agentMayRunPaid({ root: ctx.projectPath, pluginId: item.pluginId, count: input.count })
    if (!verdict.ok) return asText(verdict.message)
    refund = verdict.refund
  }
  try {
    const result = await hub.call(item.pluginId, item.server, item.name, input, { signal: ctx.signal, ...(item.waits ? { timeoutMs: WAIT_CLAMP_MS } : {}) })
    // The generation is made and paid for once the server accepted it, whatever the answer looks like.
    if (refund && result.isError) await refund()
    return await mapToolResult(result, { root: ctx.projectPath, pluginId: item.pluginId })
  } catch (error) {
    if (error instanceof HubError && error.reason === "not_connected") return asText("The plugin is not signed in. Ask the owner to connect it in Settings → Plugins; do not work around it.")
    if (item.waits && /timed out|timeout|Request timed out/i.test(error instanceof Error ? error.message : "")) return asText(JSON.stringify({ pending: true, message: "Still running. Call this tool again to keep waiting." }), false)
    if (ctx.signal?.aborted) return asText("Cancelled.")
    log.warn(`plugin tool ${item.pluginId}/${item.name} failed: ${error instanceof Error ? error.message : String(error)}`)
    return asText(`The plugin tool failed: ${error instanceof Error ? error.message.slice(0, 300) : "unknown error"}`)
  }
}

/** AI SDK tools for Codex, Kimi, custom ACP agents and API agents: `plugin_<id>__<tool>`. */
export async function hubAiSdkTools(ctx: ExposeContext): Promise<Record<string, any>> {
  const out: Record<string, any> = {}
  for (const item of await listExposedTools(ctx)) {
    out[item.wire] = aiTool({
      description: item.description,
      inputSchema: jsonSchema(item.inputSchema as never),
      execute: async (args: unknown, options?: { abortSignal?: AbortSignal }) => {
        const result = await callExposedTool(item, args, { ...ctx, signal: options?.abortSignal ?? ctx.signal })
        return { content: [{ type: "text", text: result.text }], isError: result.isError }
      },
    })
  }
  return out
}

/** One in-process MCP server per plugin for Claude (`gora-plugin-<id>`); the tools are listed on each request, from the hub's cache. */
export async function hubClaudeMcpServers(ctx: ExposeContext): Promise<Record<string, { type: "sdk"; name: string; instance: McpServer }>> {
  const first = await listExposedTools(ctx)
  const out: Record<string, { type: "sdk"; name: string; instance: McpServer }> = {}
  for (const pluginId of [...new Set(first.map((item) => item.pluginId))]) {
    const name = `gora-plugin-${pluginId}`
    const instance = new McpServer({ name, version: "1.0.0" })
    const nameOf = (item: ExposedTool, all: ExposedTool[]) => (all.filter((other) => other.name === item.name).length > 1 ? `${item.server}__${item.name}` : item.name)
    instance.server.registerCapabilities({ tools: {} })
    instance.server.setRequestHandler(ListToolsRequestSchema, async () => {
      const mine = (await listExposedTools(ctx)).filter((item) => item.pluginId === pluginId)
      return { tools: mine.map((item) => ({ name: nameOf(item, mine), description: item.description, inputSchema: item.inputSchema as { type: "object" } })) }
    })
    instance.server.setRequestHandler(CallToolRequestSchema, async (request) => {
      const mine = (await listExposedTools(ctx)).filter((item) => item.pluginId === pluginId)
      const item = mine.find((candidate) => nameOf(candidate, mine) === request.params.name)
      if (!item) return { content: [{ type: "text" as const, text: "Unknown tool." }], isError: true }
      const result = await callExposedTool(item, request.params.arguments ?? {}, ctx)
      return { content: [{ type: "text" as const, text: result.text }, ...result.images.map((image) => ({ type: "image" as const, data: image.data, mimeType: image.mimeType }))], ...(result.isError ? { isError: true } : {}) }
    })
    out[name] = { type: "sdk", name, instance }
  }
  return out
}

/** Part of an ACP provider's reuse identity: another set of plugin tools is another session. */
export async function hubToolsFingerprint(ctx: ExposeContext): Promise<string> {
  const items = await listExposedTools(ctx).catch(() => [] as ExposedTool[])
  return items.length ? `:hubtools-${createHash("sha256").update(JSON.stringify(items.map((item) => [item.wire, item.description, item.inputSchema]))).digest("hex").slice(0, 12)}` : ""
}
