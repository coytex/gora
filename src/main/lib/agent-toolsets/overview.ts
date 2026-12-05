/**
 * What Settings → Инструменты → «Инструменты агентов» shows: every set with its policy and whether it can run on this server
 * right now. The probes are injected; the defaults look at the real machine.
 */
import { accessSync, constants } from "node:fs"
import { delimiter, join } from "node:path"
import {
  AGENT_TOOLSET_IDS, AGENT_TOOLSETS, type AgentToolsetId, type AgentToolsetsOverview, type AgentToolsetView,
} from "../../../shared/agent-toolsets"
import { studioPresetOf, type StudioKind, type StudioProviderStatus } from "../../../shared/studio"
import type { AgentToolsets } from "./policy"

export interface OverviewProbes {
  providers(): Promise<StudioProviderStatus[]>
  /** ffmpeg and ffprobe are both on PATH. */
  ffmpeg(): boolean
  /** resolveBlenderServer finds the script and the Blender install. */
  blender(): boolean
  /** Names of the built-in MCP servers that have a config on this machine (interix, scrapling, decisions). */
  builtinServers(): string[]
  agentSpend(): { usd: number; includesEstimates: boolean }
}

export function onPath(binary: string, path: string | undefined = process.env.PATH): boolean {
  for (const dir of (path ?? "").split(delimiter)) {
    if (!dir) continue
    try {
      accessSync(join(dir, binary), constants.X_OK)
      return true
    } catch { /* next folder */ }
  }
  return false
}

export async function buildAgentToolsetsOverview(toolsets: AgentToolsets, probes: OverviewProbes): Promise<AgentToolsetsOverview> {
  const providers = await probes.providers().catch(() => [] as StudioProviderStatus[])
  // A cloud provider counts when its key is set; a local one when its engine is installed (a stopped one starts on demand, an
  // offline Mac does not count).
  const usable = providers.filter((provider) => (provider.engine ? ["ready", "stopped", "starting"].includes(provider.engine.state) : provider.connected))
  const hasProviderFor = (kind: StudioKind) => usable.some((provider) => (provider.custom?.kinds ?? studioPresetOf(provider.id)?.kinds ?? []).includes(kind))
  const servers = new Set(probes.builtinServers())

  const availability = (id: AgentToolsetId): { available: boolean; reason: string | null } => {
    switch (id) {
      case "studio-image": return hasProviderFor("image") ? { available: true, reason: null } : { available: false, reason: "no-provider" }
      case "studio-video": return hasProviderFor("video") ? { available: true, reason: null } : { available: false, reason: "no-provider" }
      case "studio-audio": return hasProviderFor("audio") ? { available: true, reason: null } : { available: false, reason: "no-provider" }
      case "studio-transcribe": return hasProviderFor("transcript") ? { available: true, reason: null } : { available: false, reason: "no-provider" }
      case "studio-providers": return { available: true, reason: null }
      case "media-process": return probes.ffmpeg() ? { available: true, reason: null } : { available: false, reason: "no-ffmpeg" }
      case "blender": return probes.blender() ? { available: true, reason: null } : { available: false, reason: "not-installed" }
      case "browser": return AGENT_TOOLSETS.browser.mcpServers.some((name) => servers.has(name)) ? { available: true, reason: null } : { available: false, reason: "not-installed" }
      case "decisions": return servers.has("decisions") ? { available: true, reason: null } : { available: false, reason: "not-installed" }
    }
  }

  const sets: AgentToolsetView[] = []
  for (const id of AGENT_TOOLSET_IDS) {
    const { available, reason } = availability(id)
    sets.push({ id, spec: AGENT_TOOLSETS[id], policy: await toolsets.policy(id), available, unavailableReason: reason })
  }
  const spend = probes.agentSpend()
  return { sets, guard: toolsets.guard(), defaults: toolsets.defaults(), agentMonthUsd: spend.usd, agentMonthIncludesEstimates: spend.includesEstimates }
}

/** The probes of the running machine. */
export async function realOverviewProbes(): Promise<OverviewProbes> {
  const [{ getStudio }, { getBuiltinMcpServersRecord, resolveBlenderServer }] = await Promise.all([import("../studio"), import("../agent-mcp/builtin-servers")])
  const studio = getStudio()
  return {
    providers: () => studio.providers(),
    ffmpeg: () => onPath("ffmpeg") && onPath("ffprobe"),
    blender: () => resolveBlenderServer() !== null,
    builtinServers: () => Object.keys(getBuiltinMcpServersRecord(undefined)),
    agentSpend: () => studio.agentSpend(),
  }
}
