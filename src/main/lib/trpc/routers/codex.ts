/**
 * Codex settings surface: model discovery and MCP configuration. Sign-in,
 * status and sign-out live in `providerConnect` (codexIntegration,
 * startCodexDeviceLogin, signOutCodex). Turns run through `runs.start` on the
 * shared engine pipeline (lib/runs/engine.ts) with the ACP adapter — Codex is
 * one of its engine definitions (lib/engines/acp/definitions.ts).
 */
import { z } from "zod"
import {
  clearCodexMcpCache,
  extractCodexError,
  getAllCodexMcpConfigHandler,
  getCachedCodexIntegrationSnapshot,
  getCodexIntegrationSnapshot,
  getCodexModelCatalog,
  invalidateCodexIntegrationCache,
  resolveBundledCodexCliPath,
  runCodexCliChecked,
} from "../../codex-cli"
import { acpChatInputSchema } from "../../engines/acp/adapter"
import { redactMcpConfigForUi } from "../../mcp-policy/definitions"
import { cleanupSubChatProvider } from "../../engines/acp/provider"
import { abortEngineRuns, hasActiveEngineRuns, isEngineSubChatStreaming } from "../../runs/engine"
import { getRunRegistry } from "../../runs/registry"
import { publicProcedure, router } from "../index"
import { assertDevicePath } from "../../device-file-scope"

export {
  getAllCodexMcpConfigHandler,
  getCachedCodexIntegrationSnapshot,
  getCodexIntegrationSnapshot,
  invalidateCodexIntegrationCache,
  resolveBundledCodexCliPath,
}

/** `runs.provider` of a Codex turn. */
const CODEX_PROVIDER = "codex"
const isCodex = (provider: string) => provider === CODEX_PROVIDER

/** The Codex turn input of `runs.start`: the ACP turn without the engine field. */
export const codexChatInputSchema = acpChatInputSchema.omit({ engine: true })
export type CodexTurnInput = z.infer<typeof codexChatInputSchema>

/** True while a Codex turn is streaming for this sub-chat. */
export function isCodexSubChatStreaming(subChatId: string): boolean {
  return isEngineSubChatStreaming(subChatId, isCodex)
}

/** Check if there are any active Codex streaming sessions */
export function hasActiveCodexStreams(): boolean {
  return hasActiveEngineRuns(isCodex)
}

/** Abort all active Codex streams so their cleanup saves partial state */
export function abortAllCodexStreams(): void {
  void abortEngineRuns(isCodex)
}

export const codexRouter = router({
  models: publicProcedure.query(() => getCodexModelCatalog()),
  getAllMcpConfig: publicProcedure.query(async () => {
    try {
      const result = await getAllCodexMcpConfigHandler()
      // Header / env values stay in main: the screen shows names only.
      return {
        ...result,
        groups: result.groups.map((group) => ({
          ...group,
          mcpServers: group.mcpServers.map((server) => ({ ...server, config: redactMcpConfigForUi(server.config) })),
        })),
      }
    } catch (error) {
      console.error("[codex.getAllMcpConfig] Error:", error)
      return { groups: [], error: extractCodexError(error).message }
    }
  }),

  refreshMcpConfig: publicProcedure.mutation(() => {
    clearCodexMcpCache()
    return { success: true }
  }),

  addMcpServer: publicProcedure
    .input(z.object({
      name: z.string().min(1).regex(/^[a-zA-Z0-9_-]+$/, "Name must contain only letters, numbers, underscores, and hyphens"),
      scope: z.enum(["global", "project"]),
      transport: z.enum(["stdio", "http"]),
      command: z.string().optional(),
      args: z.array(z.string()).optional(),
      url: z.string().url().optional(),
    }))
    .mutation(async ({ input }) => {
      if (input.scope !== "global") throw new Error("Codex MCP currently supports global scope only.")
      const args = ["mcp", "add", input.name.trim()]
      if (input.transport === "http") {
        const url = input.url?.trim()
        if (!url) throw new Error("URL is required for HTTP servers.")
        args.push("--url", url)
      } else {
        const command = input.command?.trim()
        if (!command) throw new Error("Command is required for stdio servers.")
        args.push("--", command, ...(input.args || []))
      }
      await runCodexCliChecked(args)
      clearCodexMcpCache()
      return { success: true }
    }),

  removeMcpServer: publicProcedure
    .input(z.object({ name: z.string().min(1), scope: z.enum(["global", "project"]).default("global") }))
    .mutation(async ({ input }) => {
      if (input.scope !== "global") throw new Error("Codex MCP currently supports global scope only.")
      await runCodexCliChecked(["mcp", "remove", input.name.trim()])
      clearCodexMcpCache()
      return { success: true }
    }),

  startMcpOAuth: publicProcedure
    .input(z.object({ serverName: z.string().min(1), projectPath: z.string().optional() }))
    .mutation(async ({ ctx, input }) => {
      try {
        const projectPath = input.projectPath?.trim()
        if (projectPath) assertDevicePath(ctx, projectPath)
        await runCodexCliChecked(["mcp", "login", input.serverName.trim()], { cwd: projectPath && projectPath.length > 0 ? projectPath : undefined })
        clearCodexMcpCache()
        return { success: true as const }
      } catch (error) {
        return { success: false as const, error: extractCodexError(error).message }
      }
    }),

  logoutMcpServer: publicProcedure
    .input(z.object({ serverName: z.string().min(1), projectPath: z.string().optional() }))
    .mutation(async ({ ctx, input }) => {
      try {
        const projectPath = input.projectPath?.trim()
        if (projectPath) assertDevicePath(ctx, projectPath)
        await runCodexCliChecked(["mcp", "logout", input.serverName.trim()], { cwd: projectPath && projectPath.length > 0 ? projectPath : undefined })
        clearCodexMcpCache()
        return { success: true as const }
      } catch (error) {
        return { success: false as const, error: extractCodexError(error).message }
      }
    }),

  /** Drop the sub-chat's Codex provider process and stop its active Codex run. */
  cleanup: publicProcedure
    .input(z.object({ subChatId: z.string() }))
    .mutation(({ input }) => {
      cleanupSubChatProvider(input.subChatId)
      getRunRegistry().cancelActiveForSubChat(input.subChatId, "Codex session cleaned up", CODEX_PROVIDER)
      return { success: true }
    }),
})
