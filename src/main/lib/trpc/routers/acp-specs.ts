import { z } from "zod"
import { isOpenRouterBaseUrl } from "../../../../shared/openrouter"
import type { AcpAgentStatus } from "../../../../shared/acp-agent-spec"
import type { AcpChatAgent } from "../../../../shared/acp-chat-agents"
import { AcpBinaryError } from "../../acp-agents/binary"
import { writeStoredEnv } from "../../acp-agents/auth"
import { allSpecStatuses, checkSpecAgent, discoverSpecModels, getAcpBinaryManager, resolveSpecCommand, specRuntimeEnv, specStatus } from "../../acp-agents/service"
import { cachedAcpModels, listChatAcpAgents } from "../../acp-agents/chat-agents"
import { getAcpAgentSpec, specForProvider } from "../../acp-agents/specs"
import { demoBlocked, isDemoMode } from "../../demo"
import { getProviderCredentialService } from "../../provider-credentials"
import { publicProcedure, router } from "../index"
import { startAcpSpecLoginSession } from "./provider-connect"

/**
 * Settings → ACP agents: the registry agents (OpenCode, Qwen Code, Antigravity, Grok). Install, update and roll back a
 * pinned verified build in the profile, sign in (the agent's own login in a terminal, or its key), check what the agent
 * can do. State lives in the profile; nothing here restarts the server or touches a running session.
 */

const specId = z.string().min(1).max(40)

function specOf(id: string) {
  const spec = getAcpAgentSpec(id)
  if (!spec) throw new Error("Unknown ACP agent")
  return spec
}

function openRouterHeld(): boolean {
  try {
    const custom = getProviderCredentialService().peekSecrets().customModel
    return Boolean(custom?.token && isOpenRouterBaseUrl(custom.baseUrl))
  } catch {
    return false
  }
}

const refuseInDemo = (what: string) => { if (isDemoMode()) demoBlocked(what) }

export const acpSpecsRouter = router({
  status: publicProcedure.query((): AcpAgentStatus[] => allSpecStatuses({ openRouter: openRouterHeld() })),

  /**
   * Every ACP agent a chat can run on, with how ready it is (not installed, signed out, ready) and the models it last
   * listed. Reads files and the capability cache only: it starts no agent.
   */
  chatAgents: publicProcedure.query((): AcpChatAgent[] => listChatAcpAgents({ openRouter: openRouterHeld() })),

  /**
   * The models of one agent (provider id or spec id). A stale or empty cache asks the agent once (no prompt is sent;
   * throttled), so the picker fills in the first time it is opened.
   */
  models: publicProcedure.input(z.object({ id: specId })).query(async ({ input }): Promise<Pick<AcpChatAgent, "models" | "defaultModelId">> => {
    const spec = getAcpAgentSpec(input.id) ?? specForProvider(input.id)
    if (!spec) return cachedAcpModels(input.id)
    const found = await discoverSpecModels(spec).catch(() => null)
    if (!found) return cachedAcpModels(spec.providerId)
    return { models: found.models.map((model) => ({ id: model.id, name: model.name, ...(model.reasoning ? { reasoning: model.reasoning } : {}) })), defaultModelId: found.defaultModelId }
  }),

  /** Starts installing the version this Gora pins; the card polls `status` for the job. */
  install: publicProcedure.input(z.object({ id: specId })).mutation(({ input }): AcpAgentStatus => {
    refuseInDemo("Installing agents")
    const spec = specOf(input.id)
    getAcpBinaryManager().startInstall(spec)
    return specStatus(spec, { openRouter: openRouterHeld() })
  }),

  /** Back to the previous version, or any downloaded one. */
  rollback: publicProcedure.input(z.object({ id: specId, target: z.string().min(1).max(64).default("previous") })).mutation(async ({ input }): Promise<AcpAgentStatus> => {
    refuseInDemo("Rolling back agents")
    const spec = specOf(input.id)
    try {
      await getAcpBinaryManager().rollback(spec, input.target)
    } catch (error) {
      if (!(error instanceof AcpBinaryError)) throw error
    }
    return specStatus(spec, { openRouter: openRouterHeld() })
  }),

  /** Starts the agent, asks what it can do and whether it lets us in; records it. No prompt is sent. */
  check: publicProcedure.input(z.object({ id: specId })).mutation(async ({ input }) => {
    refuseInDemo("Agent checks")
    const spec = specOf(input.id)
    const result = await checkSpecAgent(spec)
    getProviderCredentialService().notifyExternalChange()
    return { ok: result.ok, authenticated: result.authenticated, error: result.error, models: result.models.length, status: specStatus(spec, { openRouter: openRouterHeld() }) }
  }),

  /** Values for the agent's environment (an API key, an endpoint). An empty value clears that key. */
  setEnv: publicProcedure.input(z.object({ id: specId, values: z.record(z.string().regex(/^[A-Z_][A-Z0-9_]*$/), z.string().max(8_000)) })).mutation(async ({ input }) => {
    refuseInDemo("Agent keys")
    const spec = specOf(input.id)
    writeStoredEnv(spec, input.values)
    getProviderCredentialService().notifyExternalChange()
    return specStatus(spec, { openRouter: openRouterHeld() })
  }),

  /** The agent's own login in a terminal; progress and links come through `providerConnect.getSession` / `onSession`. */
  startLogin: publicProcedure.input(z.object({ id: specId, optionId: z.string().min(1).max(60) })).mutation(({ input }) => {
    const spec = specOf(input.id)
    const option = spec.auth.find((o) => o.id === input.optionId && o.kind === "login" && o.loginArgs)
    if (!option) throw new Error("This agent has no terminal sign-in.")
    const found = resolveSpecCommand(spec)
    if (!found || found.source === "npx") throw new Error(`${spec.label} is not installed. Install it first.`)
    return startAcpSpecLoginSession({
      providerKey: `acp-spec:${spec.id}`,
      title: spec.label,
      command: found.command,
      args: option.loginArgs!,
      env: specRuntimeEnv(spec),
      // Signed in or not, the answer is what the next session sees: check the agent and record it.
      onSuccess: async () => { await checkSpecAgent(spec).catch(() => undefined) },
    })
  }),
})
