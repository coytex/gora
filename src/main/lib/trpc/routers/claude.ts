/**
 * Claude settings surface: model discovery, MCP configuration (discovery,
 * OAuth, add/update/remove), plugin approvals and the AskUserQuestion answer.
 * Turns run through `runs.start` on the shared engine pipeline
 * (lib/runs/engine.ts) with the Claude adapter (lib/engines/claude).
 */
import { eq } from "drizzle-orm"
import * as fs from "fs/promises"
import { createHash } from "node:crypto"
import * as os from "os"
import path from "path"
import { z } from "zod"
import { getRuntime } from "../../../runtime"
import {
  getMergedGlobalMcpServers,
  getMergedLocalProjectMcpServers,
  GLOBAL_MCP_PATH,
  readClaudeConfig,
  readClaudeDirConfig,
  removeMcpServerConfig,
  updateMcpServerConfig,
  writeClaudeConfig,
  type ClaudeConfig,
  type McpServerConfig,
} from "../../claude-config"
import { createClaudeLaunch, getClaudeQuery } from "../../claude/launch"
import { createClaudeModelCatalog, createClaudeModelSession } from "../../claude/models"
import { anthropicSettings, getDatabase, projects as projectsTable } from "../../db"
import { demoClaudeModelCatalog, isDemoMode } from "../../demo"
import { claudeAdapter, claudeChatInputSchema, CLAUDE_PROVIDER, type ClaudeTurnInput } from "../../engines/claude/adapter"
import { respondToolApproval } from "../../engines/claude/approvals"
import { stopClaudeTails } from "../../engines/claude/background-tail"
import { clearClaudeCaches, clearMcpConfigCaches, mcpCacheKey, readProjectMcpJsonCached, workingMcpServers } from "../../engines/claude/config"
import {
  beginMcpOAuth,
  ensureMcpTokensFresh,
  fetchMcpTools,
  fetchMcpToolsStdio,
  getMcpAuthStatus,
  getMcpOAuthFlow,
  getMcpStdioDiscoveryAvailability,
  handleMcpOAuthCallback,
  hasPendingMcpOAuth,
  startMcpOAuth,
  type McpToolInfo,
} from "../../mcp-auth"
import { getMcpUnavailableMessage, getMcpUnavailableStatus } from "../../mcp-stdio-availability"
import { fetchOAuthMetadata, getMcpBaseUrl } from "../../oauth"
import { discoverPluginMcpServers } from "../../plugins"
import { redactMcpConfigForUi } from "../../mcp-policy/definitions"
import { mcpProjectCredentialTargetSchema, resolveProjectOAuthTarget } from "./mcp-policy"
import { isProjectPathAvailable } from "../../project-runtime-paths"
import { assertProviderAvailable, getProviderRuntimeSecrets } from "../../provider-availability"
import { getProviderCredentialService } from "../../provider-credentials"
import { abortEngineRuns, hasActiveEngineRuns, isEngineSubChatStreaming } from "../../runs/engine"
import { publicProcedure, router, splitProcedure } from "../index"
import { assertDevicePath } from "../../device-file-scope"
import { getApprovedPluginMcpServers, getEnabledPlugins } from "./claude-settings"

export { claudeAdapter, claudeChatInputSchema, clearClaudeCaches, workingMcpServers }
export type { ClaudeTurnInput }

const isClaude = (provider: string) => provider === CLAUDE_PROVIDER

/** True while a Claude turn is streaming for this sub-chat. */
export function isClaudeSubChatStreaming(subChatId: string): boolean {
  return isEngineSubChatStreaming(subChatId, isClaude)
}

/** Check if there are any active Claude streaming sessions */
export function hasActiveClaudeSessions(): boolean {
  return hasActiveEngineRuns(isClaude)
}

/** Abort all active Claude sessions so their cleanup saves partial state */
export function abortAllClaudeSessions(): void {
  void abortEngineRuns(isClaude)
  // CLI processes of ended turns that still hold background jobs have no run to abort.
  stopClaudeTails()
}

// Control-plane discovery over the loaded SDK (the chat's isolated configuration, no MCP, no user settings).
let discoveryQuery: Awaited<ReturnType<typeof getClaudeQuery>> | null = null
const claudeModelCatalog = createClaudeModelCatalog((input) => {
  if (!discoveryQuery) throw new Error("Claude SDK is not loaded")
  return createClaudeModelSession(discoveryQuery, input)
})

/**
 * Determine server status based on config
 * - If authType is "none" -> "connected" (no auth required)
 * - If has Authorization header -> "connected" (OAuth completed, SDK can use it)
 * - If has _oauth but no headers -> "needs-auth" (legacy config, needs re-auth to migrate)
 * - If HTTP server (has URL) with explicit authType -> "needs-auth"
 * - HTTP server without authType -> "connected" (assume public)
 * - Local stdio server -> "connected"
 */
function getServerStatusFromConfig(serverConfig: McpServerConfig): string {
  const headers = serverConfig.headers as Record<string, string> | undefined
  const { _oauth: oauth, authType } = serverConfig

  // If authType is explicitly "none", no auth required
  if (authType === "none") {
    return "connected"
  }

  // If has Authorization header, it's ready for SDK to use
  if (headers?.Authorization) {
    return "connected"
  }

  // If has _oauth but no headers, this is a legacy config that needs re-auth
  // (old format that SDK can't use)
  if (oauth?.accessToken && !headers?.Authorization) {
    return "needs-auth"
  }

  // If HTTP server with explicit authType (oauth/bearer), needs auth
  if (serverConfig.url && ["oauth", "bearer"].includes(authType ?? "")) {
    return "needs-auth"
  }

  // HTTP server without authType - assume no auth required (public endpoint)
  // Local stdio server - also connected
  return "connected"
}

const MCP_FETCH_TIMEOUT_MS = 40_000

/**
 * Fetch tools from an MCP server (HTTP or stdio transport)
 * Times out after MCP_FETCH_TIMEOUT_MS seconds to prevent slow MCPs from blocking the cache update
 */
async function fetchToolsForServer(
  serverConfig: McpServerConfig,
): Promise<McpToolInfo[]> {
  const timeoutPromise = new Promise<McpToolInfo[]>((_, reject) =>
    setTimeout(() => reject(new Error("Timeout")), MCP_FETCH_TIMEOUT_MS),
  )

  const fetchPromise = (async () => {
    // HTTP transport
    if (serverConfig.url) {
      const headers = serverConfig.headers as Record<string, string> | undefined
      try {
        return await fetchMcpTools(serverConfig.url, headers)
      } catch {
        return []
      }
    }

    // Stdio transport
    const command = (serverConfig as any).command as string | undefined
    if (command) {
      try {
        return await fetchMcpToolsStdio({
          command,
          args: (serverConfig as any).args,
          env: (serverConfig as any).env,
        })
      } catch {
        return []
      }
    }

    return []
  })()

  try {
    return await Promise.race([fetchPromise, timeoutPromise])
  } catch {
    return []
  }
}

/** The settings read probes every MCP server (stdio spawns, remote fetches): the answer is reused for a few minutes. */
const ALL_MCP_CONFIG_TTL_MS = 3 * 60_000
let allMcpConfigCache: { at: number; value: Awaited<ReturnType<typeof computeAllMcpConfig>> } | null = null
let allMcpConfigInFlight: ReturnType<typeof computeAllMcpConfig> | null = null

/** Drop the reused answer: a config write, an OAuth change or an explicit refresh. */
export function invalidateAllMcpConfigCache(): void {
  allMcpConfigCache = null
}

/** The last discovery's answer however old, without starting one (the status bar's MCP count); null before the first. */
export function peekAllMcpConfig(): { at: number; value: Awaited<ReturnType<typeof computeAllMcpConfig>> } | null {
  return allMcpConfigCache
}

/**
 * Handler for getAllMcpConfig - exported so it can be called on app startup. Concurrent and repeated
 * reads share one probe for ALL_MCP_CONFIG_TTL_MS (an error answer is not kept).
 */
export async function getAllMcpConfigHandler() {
  if (allMcpConfigCache && Date.now() - allMcpConfigCache.at < ALL_MCP_CONFIG_TTL_MS) return allMcpConfigCache.value
  if (allMcpConfigInFlight) return allMcpConfigInFlight
  const run = computeAllMcpConfig()
  allMcpConfigInFlight = run
  try {
    const value = await run
    if (!("error" in value)) allMcpConfigCache = { at: Date.now(), value }
    return value
  } finally {
    if (allMcpConfigInFlight === run) allMcpConfigInFlight = null
  }
}

async function computeAllMcpConfig() {
  // Demo mode: no MCP servers (no ~/.claude.json, plugins, stdio spawns or remote fetches).
  if (isDemoMode()) return { groups: [] }
  try {
    const totalStart = Date.now()

    // Clear cache before repopulating
    workingMcpServers.clear()

    const config = await readClaudeConfig()

    const convertServers = async (
      servers: Record<string, McpServerConfig> | undefined,
      scope: string | null,
    ) => {
      if (!servers) return []

      const results = await Promise.all(
        Object.entries(servers).map(async ([name, serverConfig]) => {
          const configObj = serverConfig as Record<string, unknown>
          // Discovery uses the SDK transport's own cwd/env. Do not cache a
          // negative filesystem result: the executable may appear later.
          if (!serverConfig.url && serverConfig.command) {
            const availability = getMcpStdioDiscoveryAvailability({
              command: serverConfig.command,
              args: serverConfig.args,
              env: serverConfig.env as Record<string, string> | undefined,
            })
            if (!availability.available) {
              return { name, status: getMcpUnavailableStatus(availability), tools: [], needsAuth: false,
                error: getMcpUnavailableMessage(availability, "discovery"), config: redactMcpConfigForUi(configObj) }
            }
          }
          let status = getServerStatusFromConfig(serverConfig)
          const headers = serverConfig.headers as
            | Record<string, string>
            | undefined

          let tools: McpToolInfo[] = []
          let needsAuth = false

          try {
            tools = await fetchToolsForServer(serverConfig)
          } catch (error) {
            console.error(`[MCP] Failed to fetch tools for ${name}:`, error)
          }

          const cacheKey = mcpCacheKey(scope, name)
          if (tools.length > 0) {
            status = "connected"
            workingMcpServers.set(cacheKey, true)
          } else {
            workingMcpServers.set(cacheKey, false)
            if (serverConfig.url) {
              try {
                const baseUrl = getMcpBaseUrl(serverConfig.url)
                const metadata = await fetchOAuthMetadata(baseUrl)
                needsAuth = !!metadata && !!metadata.authorization_endpoint
              } catch {
                // If probe fails, assume no auth needed
              }
            } else if (
              serverConfig.authType === "oauth" ||
              serverConfig.authType === "bearer"
            ) {
              needsAuth = true
            }

            if (needsAuth && !headers?.Authorization) {
              status = "needs-auth"
            } else {
              // No tools and doesn't need auth - server failed to connect or has no tools
              status = "failed"
            }
          }

          return { name, status, tools, needsAuth, config: redactMcpConfigForUi(configObj) }
        }),
      )

      return results
    }

    // Build list of all groups to process with timing
    const groupTasks: Array<{
      groupName: string
      projectPath: string | null
      promise: Promise<{
        mcpServers: Array<{
          name: string
          status: string
          tools: McpToolInfo[]
          needsAuth: boolean
          error?: string
          config: Record<string, unknown>
        }>
        duration: number
      }>
    }> = []

    // Read ~/.claude/.claude.json once for reuse across global + project merging
    let claudeDirConfig: ClaudeConfig = {}
    try {
      claudeDirConfig = await readClaudeDirConfig()
    } catch { /* ignore */ }

    // Global MCPs (merged from ~/.claude.json + ~/.claude/.claude.json + ~/.claude/mcp.json)
    const mergedGlobalServers = await getMergedGlobalMcpServers(config, claudeDirConfig)
    if (Object.keys(mergedGlobalServers).length > 0) {
      groupTasks.push({
        groupName: "Global",
        projectPath: null,
        promise: (async () => {
          const start = Date.now()
          const freshServers = await ensureMcpTokensFresh(
            mergedGlobalServers,
            GLOBAL_MCP_PATH,
          )
          const mcpServers = await convertServers(freshServers, null) // null = global scope
          return { mcpServers, duration: Date.now() - start }
        })(),
      })
    } else {
      groupTasks.push({
        groupName: "Global",
        projectPath: null,
        promise: Promise.resolve({ mcpServers: [], duration: 0 }),
      })
    }

    // Project MCPs from ~/.claude.json + ~/.claude/.claude.json (per-project configs)
    // Collect all known project paths from both configs
    const allProjectPaths = new Set<string>()
    if (config.projects) {
      for (const p of Object.keys(config.projects)) allProjectPaths.add(p)
    }
    if (claudeDirConfig.projects) {
      for (const p of Object.keys(claudeDirConfig.projects)) allProjectPaths.add(p)
    }

    for (const projectPath of allProjectPaths) {
      const mergedProjectServers = await getMergedLocalProjectMcpServers(projectPath, config, claudeDirConfig)

      // Also read .mcp.json from project root
      const projectMcpJsonServers = await readProjectMcpJsonCached(projectPath)

      // Merge: per-project config servers override .mcp.json
      const allProjectServers = { ...projectMcpJsonServers, ...mergedProjectServers }

      if (Object.keys(allProjectServers).length > 0) {
        const groupName = path.basename(projectPath) || projectPath
        groupTasks.push({
          groupName,
          projectPath,
          promise: (async () => {
            const start = Date.now()
            const freshServers = await ensureMcpTokensFresh(
              allProjectServers,
              projectPath,
            )
            const mcpServers = await convertServers(freshServers, projectPath)
            return { mcpServers, duration: Date.now() - start }
          })(),
        })
      }
    }

    // DB project discovery: find projects with .mcp.json that aren't in configs
    try {
      const db = getDatabase()
      const dbProjects = db.select({ path: projectsTable.path }).from(projectsTable).all()
      for (const proj of dbProjects) {
        if (!proj.path || allProjectPaths.has(proj.path)) continue
        // Kept with a path from another machine: nothing to read or spawn there.
        if (!isProjectPathAvailable(proj.path, { purpose: "MCP discovery" })) continue
        const mcpJsonServers = await readProjectMcpJsonCached(proj.path)
        if (Object.keys(mcpJsonServers).length > 0) {
          const groupName = path.basename(proj.path) || proj.path
          groupTasks.push({
            groupName,
            projectPath: proj.path,
            promise: (async () => {
              const start = Date.now()
              const mcpServers = await convertServers(mcpJsonServers, proj.path)
              return { mcpServers, duration: Date.now() - start }
            })(),
          })
        }
      }
    } catch (dbErr) {
      console.error("[MCP] DB project discovery error:", dbErr)
    }

    // Process all groups in parallel
    const results = await Promise.all(groupTasks.map((t) => t.promise))

    // Build groups with timing info
    const groupsWithTiming = groupTasks.map((task, i) => ({
      groupName: task.groupName,
      projectPath: task.projectPath,
      mcpServers: results[i].mcpServers,
      duration: results[i].duration,
    }))

    // Log performance (sorted by duration DESC)
    const totalDuration = Date.now() - totalStart
    const workingCount = [...workingMcpServers.values()].filter((v) => v).length
    const sortedByDuration = [...groupsWithTiming].sort(
      (a, b) => b.duration - a.duration,
    )

    console.log(
      `[MCP] Cache updated in ${totalDuration}ms. Working: ${workingCount}/${workingMcpServers.size}`,
    )
    for (const g of sortedByDuration) {
      if (g.mcpServers.length > 0) {
        console.log(
          `[MCP]   ${g.groupName}: ${g.duration}ms (${g.mcpServers.length} servers)`,
        )
      }
    }

    // Return groups without timing info
    const groups = groupsWithTiming.map(
      ({ groupName, projectPath, mcpServers }) => ({
        groupName,
        projectPath,
        mcpServers,
      }),
    )

    // Plugin MCPs (from installed plugins)
    const [enabledPluginSources, pluginMcpConfigs, approvedServers] =
      await Promise.all([
        getEnabledPlugins(),
        discoverPluginMcpServers(),
        getApprovedPluginMcpServers(),
      ])

    for (const pluginConfig of pluginMcpConfigs) {
      // Only show MCP servers from enabled plugins
      if (!enabledPluginSources.includes(pluginConfig.pluginSource)) continue

      const globalServerNames = Object.keys(mergedGlobalServers)
      if (Object.keys(pluginConfig.mcpServers).length > 0) {
        const pluginMcpServers = (
          await Promise.all(
            Object.entries(pluginConfig.mcpServers).map(
              async ([name, serverConfig]) => {
                // Skip servers that have been promoted to ~/.claude.json (e.g., after OAuth)
                if (globalServerNames.includes(name)) return null

                const configObj = serverConfig as Record<string, unknown>
                const identifier = `${pluginConfig.pluginSource}:${name}`
                const isApproved = approvedServers.includes(identifier)

                if (!isApproved) {
                  return {
                    name,
                    status: "pending-approval",
                    tools: [] as McpToolInfo[],
                    needsAuth: false,
                    config: redactMcpConfigForUi(configObj),
                    isApproved,
                  }
                }

                // Try to get status and tools for approved servers
                let status = getServerStatusFromConfig(serverConfig)
                const headers = serverConfig.headers as
                  | Record<string, string>
                  | undefined
                let tools: McpToolInfo[] = []
                let needsAuth = false

                try {
                  tools = await fetchToolsForServer(serverConfig)
                } catch (error) {
                  console.error(
                    `[MCP] Failed to fetch tools for plugin ${name}:`,
                    error,
                  )
                }

                if (tools.length > 0) {
                  status = "connected"
                } else {
                  // Same OAuth detection logic as regular MCP servers
                  if (serverConfig.url) {
                    try {
                      const baseUrl = getMcpBaseUrl(serverConfig.url)
                      const metadata = await fetchOAuthMetadata(baseUrl)
                      needsAuth =
                        !!metadata && !!metadata.authorization_endpoint
                    } catch {
                      // If probe fails, assume no auth needed
                    }
                  } else if (
                    serverConfig.authType === "oauth" ||
                    serverConfig.authType === "bearer"
                  ) {
                    needsAuth = true
                  }

                  if (needsAuth && !headers?.Authorization) {
                    status = "needs-auth"
                  } else {
                    status = "failed"
                  }
                }

                return {
                  name,
                  status,
                  tools,
                  needsAuth,
                  config: redactMcpConfigForUi(configObj),
                  isApproved,
                }
              },
            ),
          )
        ).filter((s): s is NonNullable<typeof s> => s !== null)

        groups.push({
          groupName: `Plugin: ${pluginConfig.pluginSource}`,
          projectPath: null,
          mcpServers: pluginMcpServers,
        })
      }
    }

    return { groups }
  } catch (error) {
    console.error("[getAllMcpConfig] Error:", error)
    return { groups: [], error: String(error) }
  }
}
export const claudeRouter = router({
  models: publicProcedure
    .input(z.object({ refresh: z.boolean().optional() }).optional())
    .query(async ({ input }) => {
      // Demo mode: a canned catalog, no claude CLI spawn.
      if (isDemoMode()) return demoClaudeModelCatalog()
      await assertProviderAvailable(CLAUDE_PROVIDER)
      discoveryQuery = await getClaudeQuery()
      const secrets = await getProviderRuntimeSecrets()
      // Match the chat's isolated configuration: account auth is passed explicitly;
      // unrelated user/project settings and MCP configuration cannot select models.
      const configDir = await fs.mkdtemp(path.join(os.tmpdir(), "gora-claude-models-"))
      try {
        const launch = createClaudeLaunch({ cwd: configDir, mode: "agent", customModel: secrets.customModel, enableTasks: false, configDir })
        const settings = getDatabase().select().from(anthropicSettings).where(eq(anthropicSettings.id, "singleton")).get()
        const binaryStat = await fs.stat(launch.binaryPath)
        const scope = createHash("sha256").update(JSON.stringify({
          profileRoot: getRuntime().host.paths.profileRoot,
          credentialRevision: getProviderCredentialService().revision,
          binaryModified: binaryStat.mtimeMs,
          account: settings?.activeAccountId ?? null,
          oauth: launch.env.CLAUDE_CODE_OAUTH_TOKEN ?? null,
          api: launch.env.ANTHROPIC_API_KEY ?? null,
          auth: launch.env.ANTHROPIC_AUTH_TOKEN ?? null,
          endpoint: launch.env.ANTHROPIC_BASE_URL ?? null,
          binary: launch.binaryPath,
        })).digest("hex")
        return await claudeModelCatalog.get({
          scope,
          refresh: input?.refresh,
          options: { env: launch.env, cwd: configDir, pathToClaudeCodeExecutable: launch.binaryPath },
        })
      } finally {
        await fs.rm(configDir, { recursive: true, force: true })
      }
    }),
  /**
   * Get MCP servers configuration for a project
   * This allows showing MCP servers in UI before starting a chat session
   * NOTE: Does NOT fetch OAuth metadata here - that's done lazily when user clicks Auth
   */
  getMcpConfig: publicProcedure
    .input(z.object({ projectPath: z.string() }))
    .query(async ({ ctx, input }) => {
      assertDevicePath(ctx, input.projectPath)
      try {
        const config = await readClaudeConfig()
        const dirConfig = await readClaudeDirConfig()

        // Merged global servers from all user-level sources
        const globalServers = await getMergedGlobalMcpServers(config, dirConfig)

        // Per-project servers from config files
        const projectConfigServers = await getMergedLocalProjectMcpServers(input.projectPath, config, dirConfig)

        // .mcp.json from project root
        const projectMcpJsonServers = await readProjectMcpJsonCached(input.projectPath)

        // Merge: project config > .mcp.json > global
        const merged = {
          ...globalServers,
          ...projectMcpJsonServers,
          ...projectConfigServers,
        }

        // Add plugin MCP servers (enabled + approved only)
        const [enabledPluginSources, pluginMcpConfigs, approvedServers] =
          await Promise.all([
            getEnabledPlugins(),
            discoverPluginMcpServers(),
            getApprovedPluginMcpServers(),
          ])

        for (const pluginConfig of pluginMcpConfigs) {
          if (!enabledPluginSources.includes(pluginConfig.pluginSource))
            continue
          for (const [name, serverConfig] of Object.entries(
            pluginConfig.mcpServers,
          )) {
            if (!merged[name]) {
              const identifier = `${pluginConfig.pluginSource}:${name}`
              if (approvedServers.includes(identifier)) {
                merged[name] = serverConfig
              }
            }
          }
        }

        // Convert to array format - determine status from config (no caching)
        const mcpServers = Object.entries(merged).map(
          ([name, serverConfig]) => {
            const configObj = serverConfig as Record<string, unknown>
            const status = getServerStatusFromConfig(configObj)
            const hasUrl = !!configObj.url

            return {
              name,
              status,
              config: { ...redactMcpConfigForUi(configObj), _hasUrl: hasUrl },
            }
          },
        )

        return { mcpServers, projectPath: input.projectPath }
      } catch (error) {
        console.error("[getMcpConfig] Error reading config:", error)
        return {
          mcpServers: [],
          projectPath: input.projectPath,
          error: String(error),
        }
      }
    }),

  /**
   * Get ALL MCP servers configuration (global + all projects)
   * Returns grouped data for display in settings
   * Also populates the workingMcpServers cache
   */
  getAllMcpConfig: publicProcedure.query(getAllMcpConfigHandler),

  refreshMcpConfig: publicProcedure.mutation(() => {
    clearMcpConfigCaches()
    invalidateAllMcpConfigCache()
    return { success: true }
  }),

  /** The renderer's answer to an AskUserQuestion of a running Claude turn. */
  respondToolApproval: publicProcedure
    .input(
      z.object({
        toolUseId: z.string(),
        approved: z.boolean(),
        message: z.string().optional(),
        updatedInput: z.unknown().optional(),
      }),
    )
    .mutation(({ input }) => ({ ok: respondToolApproval(input) })),

  /**
   * Start MCP OAuth flow for a server
   * Fetches OAuth metadata internally when needed
   */
  startMcpOAuth: splitProcedure
    .input(
      z.object({
        serverName: z.string(),
        projectPath: z.string(),
        /** A project's own login (per-project auth): tokens go to Gora's credential store. */
        credential: mcpProjectCredentialTargetSchema.optional(),
      }),
    )
    .mutation(async ({ input }) => {
      if (!input.credential) return startMcpOAuth(input.serverName, input.projectPath)
      const credential = await resolveProjectOAuthTarget(input.serverName, input.credential)
      if (!credential) return { success: false, error: `MCP server "${input.serverName}" URL not configured` }
      return startMcpOAuth(input.serverName, input.projectPath, { credential })
    }),

  /**
   * Get MCP auth status for a server
   */
  getMcpAuthStatus: splitProcedure
    .input(
      z.object({
        serverName: z.string(),
        projectPath: z.string(),
      }),
    )
    .query(async ({ input }) => {
      return getMcpAuthStatus(input.serverName, input.projectPath)
    }),

  /**
   * Server half of `claude.startMcpOAuth` (S16): prepare the flow here and
   * hand the authorization URL to the desktop, which opens it on the Mac.
   * The browser's callback reaches the Mac's listener and is relayed to
   * `completeMcpOAuth`; the desktop polls `getMcpOAuthFlow` for the outcome.
   */
  beginMcpOAuth: publicProcedure
    .input(z.object({ serverName: z.string(), projectPath: z.string(), credential: mcpProjectCredentialTargetSchema.optional() }))
    .mutation(async ({ input }) => {
      const credential = input.credential ? await resolveProjectOAuthTarget(input.serverName, input.credential) : undefined
      if (credential === null) return { success: false as const, error: `MCP server "${input.serverName}" URL not configured` }
      const begun = await beginMcpOAuth(input.serverName, input.projectPath, credential ? { credential } : {})
      if (!begun.success) return { success: false as const, error: begun.error }
      // `result` is awaited by whoever polls; never serialize the promise.
      return { success: true as const, authUrl: begun.authUrl, state: begun.state }
    }),

  /** The OAuth callback (`code`, `state`) a desktop received for a flow this runtime owns. */
  completeMcpOAuth: publicProcedure
    .input(z.object({ code: z.string().min(1).max(4096), state: z.string().min(1).max(512) }))
    .mutation(async ({ input }) => {
      const accepted = hasPendingMcpOAuth(input.state)
      if (accepted) await handleMcpOAuthCallback(input.code, input.state)
      invalidateAllMcpConfigCache()
      return { accepted }
    }),

  getMcpOAuthFlow: publicProcedure
    .input(z.object({ state: z.string().min(1).max(512) }))
    .query(({ input }) => getMcpOAuthFlow(input.state)),

  addMcpServer: publicProcedure
    .input(
      z.object({
        name: z
          .string()
          .min(1)
          .regex(
            /^[a-zA-Z0-9_-]+$/,
            "Name must contain only letters, numbers, underscores, and hyphens",
          ),
        scope: z.enum(["global", "project"]),
        projectPath: z.string().optional(),
        transport: z.enum(["stdio", "http"]),
        command: z.string().optional(),
        args: z.array(z.string()).optional(),
        env: z.record(z.string()).optional(),
        url: z.string().url().optional(),
        authType: z.enum(["none", "oauth", "bearer"]).optional(),
        bearerToken: z.string().optional(),
      }),
    )
    .mutation(async ({ input }) => {
      const serverName = input.name.trim()

      if (input.transport === "stdio" && !input.command?.trim()) {
        throw new Error("Command is required for stdio servers")
      }
      if (input.transport === "http" && !input.url?.trim()) {
        throw new Error("URL is required for HTTP servers")
      }
      if (input.scope === "project" && !input.projectPath) {
        throw new Error("Project path required for project-scoped servers")
      }

      const serverConfig: McpServerConfig = {}
      if (input.transport === "stdio") {
        serverConfig.command = input.command!.trim()
        if (input.args && input.args.length > 0) {
          serverConfig.args = input.args
        }
        if (input.env && Object.keys(input.env).length > 0) {
          serverConfig.env = input.env
        }
      } else {
        serverConfig.url = input.url!.trim()
        if (input.authType) {
          serverConfig.authType = input.authType
        }
        if (input.bearerToken) {
          serverConfig.headers = {
            Authorization: `Bearer ${input.bearerToken}`,
          }
        }
      }

      // Check existence before writing
      const existingConfig = await readClaudeConfig()
      const projectPath = input.projectPath
      if (input.scope === "project" && projectPath) {
        if (existingConfig.projects?.[projectPath]?.mcpServers?.[serverName]) {
          throw new Error(
            `Server "${serverName}" already exists in this project`,
          )
        }
      } else {
        if (existingConfig.mcpServers?.[serverName]) {
          throw new Error(`Server "${serverName}" already exists`)
        }
      }

      const config = updateMcpServerConfig(
        existingConfig,
        input.scope === "project" ? (projectPath ?? null) : null,
        serverName,
        serverConfig,
      )
      await writeClaudeConfig(config)
      invalidateAllMcpConfigCache()

      return { success: true, name: serverName }
    }),

  updateMcpServer: publicProcedure
    .input(
      z.object({
        name: z.string(),
        scope: z.enum(["global", "project"]),
        projectPath: z.string().optional(),
        newName: z
          .string()
          .regex(/^[a-zA-Z0-9_-]+$/)
          .optional(),
        command: z.string().optional(),
        args: z.array(z.string()).optional(),
        env: z.record(z.string()).optional(),
        url: z.string().url().optional(),
        authType: z.enum(["none", "oauth", "bearer"]).optional(),
        bearerToken: z.string().optional(),
        disabled: z.boolean().optional(),
      }),
    )
    .mutation(async ({ input }) => {
      const config = await readClaudeConfig()
      const projectPath =
        input.scope === "project" ? input.projectPath : undefined

      // Check server exists
      let servers: Record<string, McpServerConfig> | undefined
      if (projectPath) {
        servers = config.projects?.[projectPath]?.mcpServers
      } else {
        servers = config.mcpServers
      }
      if (!servers?.[input.name]) {
        throw new Error(`Server "${input.name}" not found`)
      }

      const existing = servers[input.name]

      // Handle rename: create new, remove old
      if (input.newName && input.newName !== input.name) {
        if (servers[input.newName]) {
          throw new Error(`Server "${input.newName}" already exists`)
        }
        const updated = removeMcpServerConfig(
          config,
          projectPath ?? null,
          input.name,
        )
        const finalConfig = updateMcpServerConfig(
          updated,
          projectPath ?? null,
          input.newName,
          existing,
        )
        await writeClaudeConfig(finalConfig)
        invalidateAllMcpConfigCache()
        return { success: true, name: input.newName }
      }

      // Build update object from provided fields
      const update: Partial<McpServerConfig> = {}
      if (input.command !== undefined) update.command = input.command
      if (input.args !== undefined) update.args = input.args
      if (input.env !== undefined) update.env = input.env
      if (input.url !== undefined) update.url = input.url
      if (input.disabled !== undefined) update.disabled = input.disabled

      // Handle bearer token
      if (input.bearerToken) {
        update.authType = "bearer"
        update.headers = { Authorization: `Bearer ${input.bearerToken}` }
      }

      // Handle authType changes
      if (input.authType) {
        update.authType = input.authType
        if (input.authType === "none") {
          // Clear auth-related fields
          update.headers = undefined
          update._oauth = undefined
        }
      }

      const merged = { ...existing, ...update }
      const updatedConfig = updateMcpServerConfig(
        config,
        projectPath ?? null,
        input.name,
        merged,
      )
      await writeClaudeConfig(updatedConfig)
      invalidateAllMcpConfigCache()

      return { success: true, name: input.name }
    }),

  removeMcpServer: publicProcedure
    .input(
      z.object({
        name: z.string(),
        scope: z.enum(["global", "project"]),
        projectPath: z.string().optional(),
      }),
    )
    .mutation(async ({ input }) => {
      const config = await readClaudeConfig()
      const projectPath =
        input.scope === "project" ? input.projectPath : undefined

      // Check server exists
      let servers: Record<string, McpServerConfig> | undefined
      if (projectPath) {
        servers = config.projects?.[projectPath]?.mcpServers
      } else {
        servers = config.mcpServers
      }
      if (!servers?.[input.name]) {
        throw new Error(`Server "${input.name}" not found`)
      }

      const updated = removeMcpServerConfig(
        config,
        projectPath ?? null,
        input.name,
      )
      await writeClaudeConfig(updated)
      invalidateAllMcpConfigCache()

      return { success: true }
    }),

  setMcpBearerToken: publicProcedure
    .input(
      z.object({
        name: z.string(),
        scope: z.enum(["global", "project"]),
        projectPath: z.string().optional(),
        token: z.string(),
      }),
    )
    .mutation(async ({ input }) => {
      const config = await readClaudeConfig()
      const projectPath =
        input.scope === "project" ? input.projectPath : undefined

      // Check server exists
      let servers: Record<string, McpServerConfig> | undefined
      if (projectPath) {
        servers = config.projects?.[projectPath]?.mcpServers
      } else {
        servers = config.mcpServers
      }
      if (!servers?.[input.name]) {
        throw new Error(`Server "${input.name}" not found`)
      }

      const existing = servers[input.name]
      const updated: McpServerConfig = {
        ...existing,
        authType: "bearer",
        headers: { Authorization: `Bearer ${input.token}` },
      }

      const updatedConfig = updateMcpServerConfig(
        config,
        projectPath ?? null,
        input.name,
        updated,
      )
      await writeClaudeConfig(updatedConfig)
      invalidateAllMcpConfigCache()

      return { success: true }
    }),

  getPendingPluginMcpApprovals: publicProcedure
    .input(z.object({ projectPath: z.string().optional() }))
    .query(async ({ ctx, input }) => {
      if (input.projectPath) assertDevicePath(ctx, input.projectPath)
      const [enabledPluginSources, pluginMcpConfigs, approvedServers] =
        await Promise.all([
          getEnabledPlugins(),
          discoverPluginMcpServers(),
          getApprovedPluginMcpServers(),
        ])

      // Read global/project servers from all sources for conflict check
      const config = await readClaudeConfig()
      const dirConfig = await readClaudeDirConfig()
      const globalServers = await getMergedGlobalMcpServers(config, dirConfig)
      let projectServers: Record<string, McpServerConfig> = {}
      if (input.projectPath) {
        const projectConfigServers = await getMergedLocalProjectMcpServers(input.projectPath, config, dirConfig)
        const projectMcpJsonServers = await readProjectMcpJsonCached(input.projectPath)
        projectServers = { ...projectMcpJsonServers, ...projectConfigServers }
      }

      const pending: Array<{
        pluginSource: string
        serverName: string
        identifier: string
        config: Record<string, unknown>
      }> = []

      for (const pluginConfig of pluginMcpConfigs) {
        if (!enabledPluginSources.includes(pluginConfig.pluginSource)) continue

        for (const [name, serverConfig] of Object.entries(
          pluginConfig.mcpServers,
        )) {
          const identifier = `${pluginConfig.pluginSource}:${name}`
          if (
            !approvedServers.includes(identifier) &&
            !globalServers[name] &&
            !projectServers[name]
          ) {
            pending.push({
              pluginSource: pluginConfig.pluginSource,
              serverName: name,
              identifier,
              config: serverConfig as Record<string, unknown>,
            })
          }
        }
      }

      return { pending }
    }),
})
