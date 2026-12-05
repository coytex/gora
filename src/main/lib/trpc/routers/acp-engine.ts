/**
 * ACP engines settings surface (built-in MCP servers, Cursor's model list,
 * provider cleanup). Turns run through `runs.start` on the shared engine
 * pipeline (lib/runs/engine.ts) with the ACP adapter (lib/engines/acp).
 */
import { z } from "zod"
import { getBuiltinMcpServersRecord } from "../../agent-mcp/builtin-servers"
import { acpChatInputSchema, acpAdapter, type AcpTurnInput } from "../../engines/acp/adapter"
import {
  anyEngineSchema,
  getAcpEngineDefinition,
  isAcpEngineProvider,
  type AcpEngineId,
  type AnyAcpEngine,
  type EngineDefinition,
} from "../../engines/acp/definitions"
import { cleanupAllSubChatProviders, cleanupSubChatProvider, isNonCodexAcpEngine } from "../../engines/acp/provider"
import { acpReasoningCapability } from "../../engines/acp/reasoning"
import { getProviderRuntimeSecrets } from "../../provider-availability"
import { probeCursorRuntime } from "../../provider-runtime"
import { abortEngineRuns, hasActiveEngineRuns, isEngineSubChatStreaming } from "../../runs/engine"
import { publicProcedure, router } from "../index"

export { acpAdapter, acpChatInputSchema, getAcpEngineDefinition, isAcpEngineProvider }
export type { AcpEngineId, AcpTurnInput, AnyAcpEngine, EngineDefinition as AcpEngineDefinition }

/** Zod schema of the engine ids `runs.start` routes to the ACP adapter as its own provider (Codex has its own branch). */
export const acpEngineProviderSchema = anyEngineSchema.refine((value) => value !== "codex", { message: "Unknown ACP engine" })

/** True while an ACP engine turn (other than Codex) is streaming for this sub-chat. */
export function isAcpEngineSubChatStreaming(subChatId: string): boolean {
  return isEngineSubChatStreaming(subChatId, isAcpEngineProvider)
}

export function hasActiveAcpEngineStreams(): boolean {
  return hasActiveEngineRuns(isAcpEngineProvider)
}

/** Abort every ACP engine run (shutdown/reload) and drop every ACP provider process. */
export function abortAllAcpEngineStreams(): void {
  void abortEngineRuns(isAcpEngineProvider)
  cleanupAllSubChatProviders(isNonCodexAcpEngine)
}

export type CursorModelEntry = {
  id: string // the exact ACP modelId (bracket form, e.g. "claude-sonnet-5[...]")
  name: string // pretty display name
  badge: string // config summary (context · effort · thinking)
  family: string // grouping family (Claude, GPT, Codex, …)
}

const CURSOR_FALLBACK_MODELS: CursorModelEntry[] = [
  { id: "default[]", name: "Auto", badge: "", family: "Auto" },
]

function parseCursorAttrs(modelId: string): Record<string, string> {
  const m = modelId.match(/\[([^\]]*)\]/)
  const attrs: Record<string, string> = {}
  if (m && m[1]) {
    for (const pair of m[1].split(",")) {
      const [k, v] = pair.split("=")
      if (k && v !== undefined) attrs[k.trim()] = v.trim()
    }
  }
  return attrs
}

function prettyCursorName(name: string): string {
  if (name.toLowerCase() === "auto") return "Auto"
  return name
    .split("-")
    .map((p) => {
      const low = p.toLowerCase()
      if (low === "gpt") return "GPT"
      if (low === "glm") return "GLM"
      if (/^\d/.test(p)) return p // version numbers stay as-is
      return p.charAt(0).toUpperCase() + p.slice(1)
    })
    .join(" ")
}

function cursorFamily(name: string): string {
  const n = name.toLowerCase()
  if (n === "auto" || n === "default") return "Auto"
  if (n.includes("codex")) return "Codex"
  if (n.startsWith("claude") || n.includes("sonnet") || n.includes("opus") || n.includes("haiku") || n.includes("fable")) return "Claude"
  if (n.startsWith("gpt")) return "GPT"
  if (n.startsWith("gemini")) return "Gemini"
  if (n.startsWith("grok")) return "Grok"
  if (n.startsWith("glm")) return "GLM"
  if (n.startsWith("kimi")) return "Kimi"
  if (n.startsWith("composer")) return "Composer"
  return "Other"
}

function cursorBadge(attrs: Record<string, string>): string {
  const parts: string[] = []
  if (attrs.context) parts.push(attrs.context.replace(/k$/i, "K").replace(/m$/i, "M"))
  const effort = attrs.effort || attrs.reasoning
  if (effort) {
    const map: Record<string, string> = { none: "None", minimal: "Minimal", low: "Low", medium: "Medium", high: "High", xhigh: "Extra High", max: "Max" }
    parts.push(map[effort.toLowerCase()] || effort)
  }
  if (attrs.thinking === "true") parts.push("Thinking")
  if (attrs.fast === "true") parts.push("Fast")
  return parts.join(" · ")
}

export const acpEngineRouter = router({
  /**
   * Built-in MCP servers Gora injects into every agent session (interix,
   * scrapling). Exposed so the Settings → MCP tab can show them as read-only.
   */
  builtinMcpServers: publicProcedure.query(() => {
    const record = getBuiltinMcpServersRecord()
    return Object.entries(record).map(([name, cfg]) => ({ name, command: [cfg.command, ...(cfg.args ?? [])].join(" ") }))
  }),

  /**
   * List the Cursor account's available models. Returns `{ installed, models }`.
   * Degrades to just "Auto" when the CLI is missing or the call fails, so the
   * picker always has a valid default.
   */
  cursorModels: publicProcedure.query(async () => {
    try {
      const secrets = await getProviderRuntimeSecrets()
      const probe = await probeCursorRuntime(secrets.cursorApiKey)
      if (!probe.installed) return { installed: false, needsKey: !secrets.cursorApiKey, authenticated: false, detail: probe.detail, models: CURSOR_FALLBACK_MODELS }
      if (!probe.authenticated) return { installed: true, needsKey: true, authenticated: false, detail: probe.detail, models: CURSOR_FALLBACK_MODELS }

      // The ACP session is the ONLY reliable source of the modelIds that
      // `session/set_model` accepts (bracket form). The `cursor-agent models`
      // CLI lists different, incompatible ids.
      const available = probe.models
      if (!available || available.length === 0) return { installed: true, needsKey: false, authenticated: true, detail: null, models: CURSOR_FALLBACK_MODELS }

      const models: CursorModelEntry[] = []
      const seen = new Set<string>()
      for (const m of available) {
        const id = String(m.modelId || "").trim()
        if (!id || seen.has(id)) continue
        seen.add(id)
        const isAuto = id === "default[]" || /^default(\[\])?$/.test(id)
        const rawName = String(m.name || "").trim()
        const attrs = parseCursorAttrs(id)
        models.push({
          id,
          name: isAuto ? "Auto" : prettyCursorName(rawName || id.replace(/\[.*$/, "")),
          badge: isAuto ? "Picks the best model" : cursorBadge(attrs),
          family: isAuto ? "Auto" : cursorFamily(rawName || id),
        })
      }
      if (models.length === 0) return { installed: true, needsKey: false, authenticated: true, detail: null, models: CURSOR_FALLBACK_MODELS }

      // Guarantee the Auto (default[]) entry is present and first.
      const withoutAuto = models.filter((x) => x.family !== "Auto")
      const auto = models.find((x) => x.family === "Auto") ?? CURSOR_FALLBACK_MODELS[0]
      return { installed: true, needsKey: false, authenticated: true, detail: null, models: [auto, ...withoutAuto] }
    } catch {
      return { installed: false, needsKey: false, authenticated: false, detail: "Cursor provider status is unavailable.", models: CURSOR_FALLBACK_MODELS }
    }
  }),

  /**
   * The reasoning levels an ACP agent offers for a model (Kimi: its `thinking`
   * option; no model = the agent's default one), as that model's last session
   * answered, else from the agent's own config. Null when it has none: the
   * composer then shows no reasoning control. Starts nothing.
   */
  reasoningOptions: publicProcedure
    .input(z.object({ engine: anyEngineSchema, model: z.string().max(200).optional() }))
    .query(({ input }) => ({ reasoning: input.engine === "codex" ? null : acpReasoningCapability(input.engine, input.model) })),

  cleanup: publicProcedure
    .input(z.object({ subChatId: z.string() }))
    .mutation(({ input }) => {
      cleanupSubChatProvider(input.subChatId)
      return { success: true }
    }),
})
