/**
 * Settings → MCP → a server's «Где работает» and «Авторизация»: Gora's own
 * policy per server (src/main/lib/mcp-policy). Secrets come in here and never
 * go back out: the screen gets masked previews only. A project's OAuth login
 * runs through `claude.startMcpOAuth` with a `credential` target.
 */
import { z } from "zod"
import {
  maskSecret,
  MCP_CREDENTIAL_KEY_PATTERN,
  mcpPolicyKey,
  type McpCredentialStatus,
  type McpServerPolicyView,
  type McpServerRef,
} from "../../../../shared/mcp-policy"
import { resolveMcpServerUrl } from "../../mcp-policy/definitions"
import { effectiveMcpPolicy, normalizeMcpPolicy, storedMcpPolicy, type McpProjectCredential } from "../../mcp-policy/policy"
import { getMcpCredentialStore, getMcpPolicyStore } from "../../mcp-policy/store"
import { publicProcedure, router } from "../index"

export const mcpServerRefSchema = z.object({
  engine: z.enum(["claude", "codex"]),
  origin: z.string().min(1).max(4096),
  name: z.string().min(1).max(256),
})

export const mcpProjectCredentialTargetSchema = z.object({
  engine: z.enum(["claude", "codex"]),
  origin: z.string().min(1).max(4096),
  projectPath: z.string().min(1).max(4096),
})

const policySchema = z.object({
  scope: z.enum(["global", "projects"]),
  projects: z.array(z.string().min(1).max(4096)).max(500),
  auth: z.enum(["shared", "per-project"]),
})

const keyValuesSchema = z.record(z.string().regex(MCP_CREDENTIAL_KEY_PATTERN), z.string().max(16_384)).refine((value) => Object.keys(value).length <= 32)

async function policyView(ref: McpServerRef): Promise<McpServerPolicyView> {
  const policies = await getMcpPolicyStore().load()
  const key = mcpPolicyKey(ref)
  let byProject: Record<string, McpProjectCredential> = {}
  try {
    byProject = (await getMcpCredentialStore().load()).servers[key] ?? {}
  } catch {
    // Unreadable store: every project shows «Не авторизован».
  }
  const credentials: McpCredentialStatus[] = Object.entries(byProject).map(([projectPath, credential]) => ({
    projectPath,
    oauth: Boolean(credential.oauth?.accessToken),
    ...(credential.oauth?.expiresAt && Date.now() > credential.oauth.expiresAt ? { expired: true } : {}),
    keys: Object.fromEntries([
      ...Object.entries(credential.headers ?? {}),
      ...Object.entries(credential.env ?? {}),
    ].map(([name, value]) => [name, maskSecret(value)])),
  }))
  return { policy: effectiveMcpPolicy(policies, ref), stored: Boolean(storedMcpPolicy(policies, ref)), credentials }
}

/** A project login's target: the policy key and the server URL from its definition. */
export async function resolveProjectOAuthTarget(serverName: string, target: z.infer<typeof mcpProjectCredentialTargetSchema>) {
  const ref: McpServerRef = { engine: target.engine, origin: target.origin, name: serverName }
  const serverUrl = await resolveMcpServerUrl(ref)
  if (!serverUrl) return null
  return { key: mcpPolicyKey(ref), projectPath: target.projectPath, serverUrl }
}

export const mcpPolicyRouter = router({
  get: publicProcedure.input(mcpServerRefSchema).query(({ input }) => policyView(input)),

  setPolicy: publicProcedure
    .input(z.object({ ref: mcpServerRefSchema, policy: policySchema }))
    .mutation(async ({ input }) => {
      const key = mcpPolicyKey(input.ref)
      await getMcpPolicyStore().update((file) => {
        file.servers[key] = normalizeMcpPolicy(input.policy)
      })
      return policyView(input.ref)
    }),

  /** Set a project's own header / env values; an empty value leaves that key as it is. */
  setProjectKeys: publicProcedure
    .input(z.object({
      ref: mcpServerRefSchema,
      projectPath: z.string().min(1).max(4096),
      kind: z.enum(["headers", "env"]),
      values: keyValuesSchema,
    }))
    .mutation(async ({ input }) => {
      const key = mcpPolicyKey(input.ref)
      const store = getMcpCredentialStore()
      const current = (await store.get(key, input.projectPath))?.[input.kind] ?? {}
      const next = { ...current }
      for (const [name, value] of Object.entries(input.values)) if (value.trim()) next[name] = value.trim()
      await store.set(key, input.projectPath, { [input.kind]: next })
      return policyView(input.ref)
    }),

  /** «Выйти»: forget the project's own token and keys. */
  clearProjectCredential: publicProcedure
    .input(z.object({ ref: mcpServerRefSchema, projectPath: z.string().min(1).max(4096) }))
    .mutation(async ({ input }) => {
      await getMcpCredentialStore().clear(mcpPolicyKey(input.ref), input.projectPath)
      return policyView(input.ref)
    }),
})
