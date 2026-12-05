/**
 * Choosing a run's MCP servers under Gora's policy, engine-neutral. The
 * launchers collect candidates (with the config each is defined in) and apply
 * this; nothing here reads or writes an engine's config file.
 */
import { isProjectOrigin, mcpPolicyKey, type McpPolicyEngine, type McpServerRef } from "../../../shared/mcp-policy"
import { CraftOAuth, getMcpBaseUrl } from "../oauth"
import {
  decideMcpServer,
  isMcpServerInScope,
  type McpCredentialFile,
  type McpPolicyFile,
  type McpProjectCredential,
  type McpSkipReason,
} from "./policy"
import { getMcpCredentialStore } from "./store"

export interface McpCandidate<T> {
  name: string
  origin: string
  config: T
}

export interface McpSelection<T> {
  servers: Record<string, T>
  /** Origin of each selected server (for the discovery cache key). */
  origins: Record<string, string>
  skipped: Array<{ name: string; origin: string; reason: McpSkipReason }>
}

/**
 * `candidates` go from the lowest to the highest priority; a later candidate
 * with the same name wins, but only if the policy lets it run here.
 */
export function selectMcpServersForRun<T extends Record<string, unknown>>(params: {
  engine: McpPolicyEngine
  projectPath: string | null
  candidates: Array<McpCandidate<T>>
  policies: McpPolicyFile | null | undefined
  credentials: McpCredentialFile | null | undefined
}): McpSelection<T> {
  const servers: Record<string, T> = {}
  const origins: Record<string, string> = {}
  const skipped: McpSelection<T>["skipped"] = []
  for (const candidate of params.candidates) {
    const ref: McpServerRef = { engine: params.engine, origin: candidate.origin, name: candidate.name }
    const decision = decideMcpServer({ ref, config: candidate.config, projectPath: params.projectPath, policies: params.policies, credentials: params.credentials })
    if (!decision.include) {
      skipped.push({ name: candidate.name, origin: candidate.origin, reason: decision.reason })
      continue
    }
    servers[candidate.name] = decision.config
    origins[candidate.name] = candidate.origin
  }
  return { servers, origins, skipped }
}

/**
 * Servers another project defines that the policy also opens to `projectPath`
 * (made global, or with this project ticked). Only stored policies can do
 * that: by default a project's server stays in its project.
 */
export function importedMcpServers(policies: McpPolicyFile | null | undefined, engine: McpPolicyEngine, projectPath: string | null): McpServerRef[] {
  const refs: McpServerRef[] = []
  for (const [key, policy] of Object.entries(policies?.servers ?? {})) {
    const [keyEngine, origin, ...nameParts] = key.split("::")
    const name = nameParts.join("::")
    if (keyEngine !== engine || !origin || !name || !isProjectOrigin(origin) || origin === projectPath) continue
    if (isMcpServerInScope(policy, projectPath)) refs.push({ engine, origin, name })
  }
  return refs
}

const REFRESH_WINDOW_MS = 5 * 60 * 1000

function expiresSoon(expiresAt: number | undefined): boolean {
  return typeof expiresAt === "number" && Date.now() > expiresAt - REFRESH_WINDOW_MS
}

/**
 * Refresh the project's own OAuth tokens that are about to expire before a
 * launch, for the servers given with their URL. A failed refresh keeps the
 * old token (the server then reports it needs a new login).
 */
export async function refreshProjectOAuthTokens(params: {
  engine: McpPolicyEngine
  projectPath: string | null
  servers: Array<{ origin: string; name: string; url: string | undefined }>
  credentials: McpCredentialFile
}): Promise<McpCredentialFile> {
  if (params.projectPath === null) return params.credentials
  let next = params.credentials
  for (const server of params.servers) {
    const key = mcpPolicyKey({ engine: params.engine, origin: server.origin, name: server.name })
    const credential: McpProjectCredential | undefined = next.servers[key]?.[params.projectPath]
    const oauth = credential?.oauth
    if (!server.url || !oauth?.refreshToken || !oauth.clientId || !expiresSoon(oauth.expiresAt)) continue
    try {
      const tokens = await new CraftOAuth({ mcpBaseUrl: getMcpBaseUrl(server.url) }, { onStatus: () => {}, onError: () => {} })
        .refreshAccessToken(oauth.refreshToken, oauth.clientId)
      const refreshed = { accessToken: tokens.accessToken, refreshToken: tokens.refreshToken ?? oauth.refreshToken, clientId: oauth.clientId, expiresAt: tokens.expiresAt }
      await getMcpCredentialStore().set(key, params.projectPath, { oauth: refreshed })
      next = {
        ...next,
        servers: { ...next.servers, [key]: { ...next.servers[key], [params.projectPath]: { ...credential!, oauth: refreshed } } },
      }
    } catch {
      console.error(`[mcp-policy] could not refresh the project OAuth token of ${server.name}`)
    }
  }
  return next
}
