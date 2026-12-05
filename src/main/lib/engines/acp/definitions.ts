/**
 * Agents that speak the Agent Client Protocol: the built-in engines (OpenCode,
 * Qwen, Cursor, Kimi, Codex) and user-defined `acp:<id>` agents. One
 * definition per engine; the ACP adapter (./adapter.ts) is the only runner.
 *
 * A definition says how to launch the agent (binary or `npx` fallback, env,
 * the MCP servers of a session), which model id the agent expects, how to
 * recognise its own session ids and errors, and the optional engine-specific
 * extras (Codex: `codex mcp list` session servers, usage from the session log).
 */
import { z } from "zod"
import { existsSync } from "node:fs"
import { homedir } from "node:os"
import { delimiter, isAbsolute, join } from "node:path"
import type { AcpMcpTraceResolver } from "../../../../shared/acp-mcp-tool-normalizer"
import { normalizeAcpMcpAssistantMessage, normalizeAcpMcpStreamChunk } from "../../../../shared/acp-mcp-tool-normalizer"
import { unwrapAcpAssistantMessage } from "../../../../shared/acp-tool-unwrap"
import { normalizeCodexAssistantMessage } from "../../../../shared/codex-tool-normalizer"
import { isCustomAcpProviderId, type CustomAcpProviderId } from "../../../../shared/custom-acp"
import { isLocalCodingProviderId } from "../../../../shared/local-coding"
import { applyBuiltinMcpPolicy, builtinFingerprint } from "../../agent-mcp/builtin-policy"
import { getBuiltinMcpServersForAcp } from "../../agent-mcp/builtin-servers"
import { goraMcpFingerprint, withGoraMcpForAcp } from "../../gora-plugins/active"
import { hubToolsFingerprint } from "../../gora-plugins/hub/expose"
import { getClaudeShellEnvironment } from "../../claude/env"
import { resolveProjectPathFromWorktree } from "../../claude-config"
import {
  buildCodexProviderEnv,
  DEFAULT_CODEX_MODEL,
  extractCodexError,
  extractCodexModelId,
  getCodexAuthFingerprint,
  getCodexAuthMethodId,
  getCodexMcpFingerprint,
  isCodexAuthError,
  pollCodexUsage,
  resolveCodexMcpSnapshot,
  type CodexMcpSnapshot,
} from "../../codex-cli"
import { prepareCodexMcpLaunch } from "../../codex-mcp-preflight"
import { mergeCodexConfigEnv } from "../../mcp-policy/codex"
import { applyCodexLaunchPolicy } from "../../mcp-policy/codex-launch"
import { codexAdapterLaunch } from "../../codex-runtime"
import { codexSessionId } from "../../codex-session"
import { resolveCustomAcpAgent } from "../../custom-acp-agents"
import { createLogger } from "../../log"
import { tm } from "../../i18n"
import { assertProviderAvailable, type getProviderRuntimeSecrets } from "../../provider-availability"
import { kimiApiKeyEnv, resolveKimiBinaryPath } from "../../provider-connect/kimi"
import { getProviderCredentialService } from "../../provider-credentials"
import { capsFingerprint } from "../../acp-agents/capabilities"
import { isSpecAuthError, readStoredEnv } from "../../acp-agents/auth"
import { resolveSpecCommand } from "../../acp-agents/service"
import { getAcpAgentSpec, isSpecAgentProviderId, specForProvider } from "../../acp-agents/specs"
import type { AcpAgentSpec } from "../../../../shared/acp-agent-spec"
import { createHash } from "node:crypto"
import { isOpenRouterBaseUrl } from "../../../../shared/openrouter"

const log = createLogger("acp")

export type RuntimeSecrets = Awaited<ReturnType<typeof getProviderRuntimeSecrets>>

const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1"

export type AcpEngineId = "opencode" | "qwen" | "cursor" | "kimi" | "codex"
/** Built-in engine or a user-defined ACP agent (`acp:<id>`). */
export type AnyAcpEngine = AcpEngineId | CustomAcpProviderId

export interface AcpLaunchContext {
  engine: AnyAcpEngine
  cwd: string
  /** Where MCP configuration is looked up (the project of a worktree). */
  projectPath?: string
  /** The resolved model the provider is created for. */
  model: string
  secrets: RuntimeSecrets
  /** Session name of the built-in browser MCP servers (sub-chat id, or the child run id). */
  sessionName: string
  /** The session is the main chat or a document chat: Blender is left out and the toolsets' «main chat» switches apply. */
  hub?: boolean
}

/** Everything `createACPProvider` needs, plus the identity that decides provider reuse. */
export interface AcpLaunch {
  command: string
  args: string[]
  env: Record<string, string>
  mcpServers: Array<Record<string, unknown>>
  authMethodId?: string
  fingerprint: string
}

export interface EngineDefinition {
  /** Executable name(s) looked up on PATH (first match wins). */
  bin: string
  /** Extra binary names to try on PATH (e.g. cursor-agent → agent). */
  binFallbacks?: string[]
  /** npm package used with `npx -y` when the binary is not on PATH (if any). */
  npmPackage?: string
  /** Arguments that start the agent in ACP stdio mode. */
  acpArgs: string[]
  /** Whether the engine is driven by OpenRouter (vs its own auth/models). */
  usesOpenRouter: boolean
  /** Whether the engine authenticates with its own API key (e.g. Cursor). */
  usesApiKey?: boolean
  /** ACP auth method id (e.g. cursor uses "cursor_login"). */
  authMethodId?: string
  /** Model to use when the engine isn't OpenRouter-driven. */
  defaultModel?: string
  /** Build extra env for the engine. */
  buildEnv: (openRouterKey: string, model: string) => Record<string, string>
  /** Map the selected model id to the id the agent expects. */
  toModelId: (model: string) => string
  /**
   * The model id to switch the session to on the wire (`session/set_model`); "" = do not switch, the
   * session already runs it. A launch that pins the model (`--model X`) starts the session on it, and
   * Qwen Code lists that model as `$runtime|openai|X(openai)`, so asking the library to switch to the
   * plain `X` fails with "Model X is not available" and no turn ever starts. Default: the id itself.
   */
  wireModelId?: (modelId: string) => string
  /** Engine label of persisted workspace turns and hub tool attribution. */
  workspaceEngine: "acp" | "codex"
  /** Model id a subagent child drives the provider with (the selection resolved upstream). */
  childModelId?: (model: string | undefined) => string
  /** Engine-specific launch (Codex: native MCP servers + preflight). Default: PATH lookup + built-in servers. */
  launch?: (context: AcpLaunchContext) => Promise<AcpLaunch>
  /** The session id of this engine to resume, if any. Default: the newest `metadata.sessionId` this engine wrote. */
  resumeSessionId?: (messages: any[], requested: string | undefined, secrets: RuntimeSecrets) => string | undefined
  /** Model resolution before acceptance. Default: the OpenRouter/default-model rule below. */
  resolveModel?: (requested: string | undefined, secrets: RuntimeSecrets) => { resolvedModel: string; engineModelId: string }
  /** Human-readable text for a thrown error of this engine. */
  describeError?: (error: unknown) => string
  /** An error that means the agent is not signed in (rendered as `auth-error`). */
  isAuthError?: (error: { message: string; code?: string }) => boolean
  /** Stream/persistence normalisation of tool parts. Default: the ACP MCP normaliser (hub tool traces). */
  normalizeChunk?: (chunk: unknown, traces?: AcpMcpTraceResolver) => unknown
  normalizeMessage?: (message: unknown, traces?: AcpMcpTraceResolver) => unknown
  /** Token usage of a finished turn (Codex reads its session log). */
  usage?: (sessionId: string, startedAt: number) => Promise<Record<string, unknown> | null>
  /** Shown when the agent ends a turn without any output. */
  emptyResponseMessage?: () => string
  /** The registry spec of this agent (acp-agents/specs.ts): where its binary, auth, caps and modes come from. */
  specId?: string
  /** The engine runs through OpenRouter when Gora holds a key, and on its own auth and providers otherwise. */
  openRouterOptional?: boolean
  /** Values the owner stored for the agent's environment (an API key, an endpoint); under the engine's own `buildEnv`. */
  storedEnv?: () => Record<string, string>
}

const emptyResponseMessage = () => tm("srvMisc.acp.emptyResponse")

/** Gora holds an OpenRouter key (the route OpenCode and Qwen Code take when it is there). */
function openRouterActive(): boolean {
  try {
    const custom = getProviderCredentialService().peekSecrets().customModel
    return Boolean(custom?.token && isOpenRouterBaseUrl(custom.baseUrl))
  } catch {
    return false
  }
}

function emptyCodexSnapshot(): CodexMcpSnapshot {
  return { mcpServersForSession: [], groups: [], fingerprint: getCodexMcpFingerprint([]), fetchedAt: Date.now(), toolsResolved: false }
}

export const ENGINES: Record<AcpEngineId, EngineDefinition> = {
  // OpenCode: its own providers and auth (its free models need none), or OpenRouter when Gora holds a key.
  // The OpenRouter route is chosen per launch by the key; without one the model id is OpenCode's own `provider/model`.
  opencode: {
    bin: "opencode",
    npmPackage: "opencode-ai@1.19.6",
    acpArgs: ["acp"],
    usesOpenRouter: true,
    openRouterOptional: true,
    specId: "opencode",
    workspaceEngine: "acp",
    buildEnv: (key): Record<string, string> => (key ? { OPENROUTER_API_KEY: key } : {}),
    storedEnv: () => readStoredEnv("opencode"),
    // OpenCode addresses OpenRouter models as `openrouter/<model>`.
    toModelId: (model) => (!openRouterActive() || model.startsWith("openrouter/") ? model : `openrouter/${model}`),
    // OpenCode requires its provider prefix even for a child; other adapters take the exact id.
    childModelId: (model) => (model ? ENGINES.opencode.toModelId(model) : ""),
    isAuthError: (error) => isSpecAuthError(getAcpAgentSpec("opencode"), error.message),
  },
  // Qwen Code: an OpenAI-compatible key and endpoint of its own (Settings), its own login, or OpenRouter when Gora holds a key.
  qwen: {
    bin: "qwen",
    npmPackage: "@qwen-code/qwen-code@0.29.0",
    acpArgs: ["--acp"],
    usesOpenRouter: true,
    openRouterOptional: true,
    specId: "qwen",
    workspaceEngine: "acp",
    // Qwen Code is OpenAI-compatible; OpenRouter is one endpoint. Without a key the model alone is passed.
    buildEnv: (key, model): Record<string, string> => key
      ? { OPENAI_API_KEY: key, OPENAI_BASE_URL: OPENROUTER_BASE_URL, OPENAI_MODEL: model, OPENROUTER_API_KEY: key }
      : model ? { OPENAI_MODEL: model } : {},
    storedEnv: () => readStoredEnv("qwen"),
    toModelId: (model) => model,
    isAuthError: (error) => isSpecAuthError(getAcpAgentSpec("qwen"), error.message),
  },
  // Cursor CLI (cursor-agent) — native ACP via `acp`, authenticated with a
  // Cursor API key (passed via CURSOR_API_KEY to `cursor-agent acp`, per
  // Cursor's ACP request-flow docs). Uses Cursor's own models. NOT OpenRouter.
  cursor: {
    bin: "cursor-agent",
    binFallbacks: ["agent"],
    acpArgs: ["acp"],
    usesOpenRouter: false,
    usesApiKey: true,
    workspaceEngine: "acp",
    // Cursor advertises only interactive "cursor_login". The ACP provider
    // defaults lazy auth to that method when authMethodId is omitted, which can
    // hang after an invalid API key. A non-advertised sentinel disables that
    // fallback: valid --api-key sessions go straight to session/new; invalid
    // keys surface the original auth error immediately.
    authMethodId: "__cursor_api_key_only__",
    // NOTE: the model id MUST be one of the exact strings from the ACP
    // session's `models.availableModels[].modelId` (bracket form, e.g.
    // "claude-sonnet-5[thinking=true,context=300k,effort=high]"). The account
    // default / "Auto" is the literal id "default[]". The `cursor-agent models`
    // CLI lists DIFFERENT ids that the ACP rejects, so we never use those.
    defaultModel: "default[]",
    buildEnv: () => ({}),
    toModelId: (model) => {
      const m = (model || "").trim()
      if (!m || m === "auto" || m === "default") return "default[]"
      return m
    },
    describeError: (error) => describeCursorError(describeAcpError(error)),
  },
  // Kimi Code CLI (Moonshot) — native ACP via `kimi acp`. Authenticates with
  // its own login (`kimi login`, run in-app from Settings → Providers) or a
  // Moonshot API key stored in Gora and passed as KIMI_MODEL_* env.
  // An empty model id keeps the account's current model.
  kimi: {
    bin: "kimi",
    acpArgs: ["acp"],
    usesOpenRouter: false,
    defaultModel: "",
    workspaceEngine: "acp",
    buildEnv: () => kimiApiKeyEnv(getProviderCredentialService().peekSecrets().kimi),
    toModelId: (model) => {
      const m = (model || "").trim()
      if (!m || m === "auto" || m === "default") return ""
      return m
    },
    emptyResponseMessage: () => tm("srvMisc.acp.kimiEmptyResponse"),
  },
  // OpenAI Codex through the official `codex-acp` adapter (bundled JS launched
  // by this runtime's Node): the account's CLI login or an app-managed API key,
  // the native `codex mcp list` servers plus Gora's built-ins, usage from the
  // session log. The adapter resolves the account's current model when none is named.
  codex: {
    bin: "codex",
    acpArgs: [],
    usesOpenRouter: false,
    defaultModel: DEFAULT_CODEX_MODEL,
    workspaceEngine: "codex",
    buildEnv: () => ({}),
    toModelId: (model) => model,
    resolveModel: (requested) => {
      const model = extractCodexModelId(requested) || DEFAULT_CODEX_MODEL
      return { resolvedModel: model, engineModelId: model }
    },
    async launch(context) {
      const authConfig = context.secrets.codexApiKey ? { apiKey: context.secrets.codexApiKey } : undefined
      const lookupPath = context.projectPath || resolveProjectPathFromWorktree(context.cwd) || context.cwd
      let snapshot: CodexMcpSnapshot
      try {
        snapshot = await resolveCodexMcpSnapshot({ lookupPath, forceRefresh: true, forSession: true })
      } catch (error) {
        // Best-effort: MCP resolution failures degrade to no extra servers rather than aborting the launch.
        log.error("failed to resolve Codex MCP servers:", error)
        snapshot = emptyCodexSnapshot()
      }
      const launch = codexAdapterLaunch()
      const env: Record<string, string> = { ...buildCodexProviderEnv(authConfig), ...launch.env }
      const existingNames = new Set(snapshot.mcpServersForSession.map((server) => server.name))
      const builtinBase = (await applyBuiltinMcpPolicy(getBuiltinMcpServersForAcp(context.sessionName, { cwd: context.cwd }), context.hub ? null : lookupPath, { hub: context.hub })).filter((server) => !existingNames.has(server.name))
      // The servers the owner's plugins brought (Gora's registry), like the built-ins.
      const builtin = (await withGoraMcpForAcp(builtinBase, lookupPath)).filter((server) => !existingNames.has(server.name))
      const policy = await applyCodexLaunchPolicy(lookupPath, snapshot)
      if (policy.codexConfig) env.CODEX_CONFIG = mergeCodexConfigEnv(env.CODEX_CONFIG, policy.codexConfig)!
      const selected = prepareCodexMcpLaunch([...policy.sessionServers, ...builtin], snapshot.entries ?? [], { cwd: context.cwd, env })
      return {
        command: launch.command,
        args: launch.args,
        env: selected.env,
        mcpServers: selected.mcpServers as Array<Record<string, unknown>>,
        authMethodId: getCodexAuthMethodId(authConfig),
        fingerprint: `codex:${getCodexAuthFingerprint(authConfig) ?? ""}:${selected.fingerprint}${builtinFingerprint(builtin)}${goraMcpFingerprint(builtin, builtinBase)}${context.hub ? "" : await hubToolsFingerprint({ projectPath: lookupPath })}`,
      }
    },
    // Only a Codex-owned session id is ever resumed (legacy metadata included).
    // With app-managed key auth older persisted sessions are not resumed: they
    // can be tied to CLI-auth state and trigger auth loops.
    resumeSessionId: (messages, requested, secrets) => (secrets.codexApiKey ? undefined : codexSessionId(messages, requested)),
    describeError: (error) => extractCodexError(error).message,
    isAuthError: (error) => isCodexAuthError(error),
    normalizeChunk: (chunk) => chunk,
    normalizeMessage: (message) => normalizeCodexAssistantMessage(message, { normalizeState: true }),
    usage: (sessionId, startedAt) => pollCodexUsage(sessionId, { notBeforeTimestampMs: startedAt }).catch(() => null),
  },
}

const engineIdSchema = z.enum(["opencode", "qwen", "cursor", "kimi", "codex"])

export const anyEngineSchema = z.union([
  engineIdSchema,
  z.custom<CustomAcpProviderId>((value) => isCustomAcpProviderId(value), { message: "Unknown ACP engine" }),
])

/** True for a `runs.provider` value the ACP adapter runs (Codex included). */
export function isAcpFamilyProvider(provider: string): provider is AnyAcpEngine {
  return engineIdSchema.safeParse(provider).success || isCustomAcpProviderId(provider)
}

/** True for the ACP engines other than Codex (the `acpEngine.*` settings surface). */
export function isAcpEngineProvider(provider: string): provider is Exclude<AnyAcpEngine, "codex"> {
  return provider !== "codex" && isAcpFamilyProvider(provider)
}

/** The model a launch pins with `--model X`, `--model=X`, `-m X` or `-m=X`; null when it does not. */
export function launchPinnedModel(args: readonly string[]): string | null {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? ""
    const inline = /^(?:--model|-m)=(.+)$/.exec(arg)
    if (inline) return inline[1]!.trim() || null
    if ((arg === "--model" || arg === "-m") && typeof args[i + 1] === "string") return args[i + 1]!.trim() || null
  }
  return null
}

/** A registry agent (`acp:antigravity`, `acp:grok`): launched from its spec, no stored row. */
function specAgentDefinition(spec: AcpAgentSpec): EngineDefinition {
  return {
    bin: spec.launch.bin,
    ...(spec.launch.binFallbacks ? { binFallbacks: spec.launch.binFallbacks } : {}),
    acpArgs: spec.launch.args,
    usesOpenRouter: false,
    specId: spec.id,
    defaultModel: spec.models.default ?? "",
    workspaceEngine: "acp",
    buildEnv: () => ({}),
    storedEnv: () => readStoredEnv(spec.id),
    toModelId: (model) => {
      const m = (model || "").trim()
      return !m || m === "auto" || m === "default" ? spec.models.default ?? "" : m
    },
    isAuthError: (error) => isSpecAuthError(spec, error.message),
  }
}

/** Engine definition for a built-in engine or a custom ACP agent. */
export function getAcpEngineDefinition(engine: AnyAcpEngine): EngineDefinition {
  if (!isCustomAcpProviderId(engine)) return ENGINES[engine]
  if (isSpecAgentProviderId(engine)) return specAgentDefinition(specForProvider(engine)!)
  const agent = resolveCustomAcpAgent(engine)
  const toModelId = (model: string) => {
    const m = (model || "").trim()
    if (!m || m === "auto" || m === "default") return agent.model
    return m
  }
  const pinned = launchPinnedModel(agent.args)
  const definition: EngineDefinition = {
    bin: agent.command,
    acpArgs: agent.args,
    usesOpenRouter: false,
    defaultModel: agent.model,
    workspaceEngine: "acp",
    buildEnv: () => agent.env,
    toModelId,
    // The launch arguments already start the session on this model.
    wireModelId: (modelId) => (pinned && modelId === pinned ? "" : modelId),
  }
  if (!agent.local) return definition
  // A local model connection through Qwen Code: the model of this task or
  // child is a launch argument, so a provider process never serves another model.
  const local = agent.local
  return {
    ...definition,
    // The launch below passes the task's model as `--model`: the session starts on it.
    wireModelId: () => "",
    buildEnv: (_key, model) => ({ ...agent.env, OPENAI_MODEL: toModelId(model) }),
    childModelId: (model) => toModelId(model ?? ""),
    async launch(context) {
      const model = toModelId(context.model)
      const env = buildAcpProviderEnv(definition, "", model)
      env.OPENAI_MODEL = model
      const builtinBase = await applyBuiltinMcpPolicy(getBuiltinMcpServersForAcp(context.sessionName, { cwd: context.cwd }), context.hub ? null : context.projectPath ?? context.cwd, { hub: context.hub })
      const mcpServers = await withGoraMcpForAcp(builtinBase, context.projectPath ?? context.cwd)
      return {
        command: agent.command,
        args: [...agent.args, ...(model ? ["--model", model] : [])],
        env,
        mcpServers,
        fingerprint: `${context.engine}:${local.baseUrl}:${model}:${agent.command} ${agent.args.join(" ")}${builtinFingerprint(builtinBase)}${goraMcpFingerprint(mcpServers, builtinBase)}${context.hub ? "" : await hubToolsFingerprint({ projectPath: context.projectPath ?? context.cwd })}`,
      }
    },
  }
}

/** Availability gate for built-in engines and custom ACP agents. */
export async function assertAcpEngineAvailable(engine: AnyAcpEngine): Promise<void> {
  if (isSpecAgentProviderId(engine)) {
    const { assertSpecAgentAvailable } = await import("../../acp-agents/availability")
    return assertSpecAgentAvailable(specForProvider(engine)!)
  }
  if (isCustomAcpProviderId(engine)) {
    // A local model connection's wrapper reads the connection from the secrets cache.
    if (isLocalCodingProviderId(engine)) await getProviderCredentialService().getSecrets()
    resolveCustomAcpAgent(engine)
    return
  }
  await assertProviderAvailable(engine)
}

/**
 * Normalize away legacy/invalid model ids (older clients may still send
 * "auto"/"default" from a stale stored preference). For Cursor the valid
 * default is the ACP id "default[]".
 */
export function resolveAcpModel(engine: AnyAcpEngine, requested: string | undefined, secrets: RuntimeSecrets): { resolvedModel: string; engineModelId: string } {
  const definition = getAcpEngineDefinition(engine)
  if (definition.resolveModel) return definition.resolveModel(requested, secrets)
  const rawModel = requested?.trim()
  const isCursorEngine = engine === "cursor"
  // OpenCode and Qwen Code without an OpenRouter key run on their own providers: the model id is theirs, untouched.
  if (definition.openRouterOptional && !secrets.openRouterApiKey) {
    const own = !rawModel || rawModel === "auto" || rawModel === "default" ? "" : rawModel
    return { resolvedModel: own, engineModelId: own }
  }
  const resolvedModel =
    !rawModel || rawModel === "auto" || (!definition.usesOpenRouter && rawModel === "default")
      ? isCursorEngine
        ? definition.defaultModel || "default[]"
        : !definition.usesOpenRouter
          ? definition.defaultModel ?? ""
          : secrets.openRouterModel || definition.defaultModel || "default[]"
      : rawModel
  return { resolvedModel, engineModelId: definition.toModelId(resolvedModel) }
}

/**
 * Turn any thrown value into a human-readable message. ACP/JSON-RPC failures
 * arrive as plain objects (`{ code, message, data: { message } }`), which
 * `String(err)` renders as the useless "[object Object]".
 */
/** The agent's own explanation of a JSON-RPC error (`data.details` or `data.message`), when it has one. */
function rpcDetails(error: unknown): string {
  const data = (error as { data?: { details?: unknown; message?: unknown } } | null)?.data
  for (const value of [data?.details, data?.message]) if (typeof value === "string" && value.trim()) return value.trim()
  return ""
}

export function describeAcpError(error: unknown): string {
  // An Error without a message serialises to "{}", which says nothing.
  if (error instanceof Error) {
    // A JSON-RPC error keeps the agent's own words in `data` ("Invalid params" + "Session not found"): say both.
    const details = rpcDetails(error)
    return (details && !error.message.includes(details) ? `${error.message || "Unknown engine error"}: ${details}` : error.message) || "Unknown engine error"
  }
  if (error && typeof error === "object") {
    const e = error as { code?: number; message?: unknown; data?: { message?: unknown }; errorText?: unknown }
    const inner =
      (typeof e.errorText === "string" && e.errorText) ||
      (typeof e.data?.message === "string" && e.data.message) ||
      (typeof e.message === "string" && e.message) ||
      ""
    if (inner) return inner
    try {
      return JSON.stringify(error)
    } catch {
      return "Unknown engine error"
    }
  }
  const text = String(error)
  return text === "[object Object]" ? "Unknown engine error" : text
}

/**
 * Cursor's `session/new` returns a generic -32603 "Internal error" with
 * `data.message: "Failed to initialize session services"` when the
 * CURSOR_API_KEY is missing, invalid, or the account can't be reached.
 */
function describeCursorError(message: string): string {
  if (/failed to initialize session services/i.test(message)) {
    return "Cursor session failed to start. Your Cursor API key is missing or invalid — open Settings → Cursor and set a valid API key, then try again."
  }
  if (/^internal error$/i.test(message.trim())) {
    return "Cursor returned an internal error. This usually means the Cursor API key is missing or invalid — open Settings → Cursor and set a valid API key."
  }
  return message
}

export const engineHooks = {
  describeError: (definition: EngineDefinition, error: unknown) => (definition.describeError ?? describeAcpError)(error),
  isAuthError: (definition: EngineDefinition, error: { message: string; code?: string }) => definition.isAuthError?.(error) ?? false,
  normalizeChunk: (definition: EngineDefinition, chunk: unknown, traces?: AcpMcpTraceResolver) =>
    definition.normalizeChunk ? definition.normalizeChunk(chunk, traces) : normalizeAcpMcpStreamChunk(chunk, { traces }),
  normalizeMessage: (definition: EngineDefinition, message: unknown, traces?: AcpMcpTraceResolver) =>
    definition.normalizeMessage ? definition.normalizeMessage(message, traces) : unwrapAcpAssistantMessage(normalizeAcpMcpAssistantMessage(message, { normalizeState: true, traces })),
  wireModelId: (definition: EngineDefinition, modelId: string) => (definition.wireModelId ? definition.wireModelId(modelId) : modelId),
  childModelId: (definition: EngineDefinition, model: string | undefined) => (definition.childModelId ? definition.childModelId(model) : model ?? ""),
  emptyResponseMessage: (definition: EngineDefinition) => definition.emptyResponseMessage?.() ?? emptyResponseMessage(),
}

/**
 * Index of the newest answer another engine gave in this sub-chat; -1 when
 * none did. Messages without a provider (legacy) are nobody's.
 */
export function lastAnswerOfAnotherEngine(engine: AnyAcpEngine, messages: any[]): number {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]
    const provider = message?.metadata?.provider
    if (message?.role === "assistant" && typeof provider === "string" && provider !== engine) return i
  }
  return -1
}

/**
 * The agent session this turn continues: the newest session THIS engine had in
 * the sub-chat since another engine last answered; undefined = a new session.
 *
 * Sub-chats switch providers in place (Claude → Kimi → …). A session of this
 * engine from before another engine's answer knows nothing of the turns in
 * between, so it is never resumed: the turn would run on a stale picture of
 * the work. Since that answer, a turn of this engine names its session in its
 * saved answer, or — when it left none (interrupted, failed) — in its run
 * record (`runSessions`: user message id → the session of the run it started).
 * The id the client asks for is not used here: it is the session of whatever
 * answer the client saw last, possibly another engine's or an older one.
 */
export function resumeSessionIdFor(
  engine: AnyAcpEngine,
  messages: any[],
  requested: string | undefined,
  secrets: RuntimeSecrets,
  runSessions: ReadonlyMap<string, string> = new Map(),
): string | undefined {
  const definition = getAcpEngineDefinition(engine)
  const own = messages.slice(lastAnswerOfAnotherEngine(engine, messages) + 1)
  if (definition.resumeSessionId) return definition.resumeSessionId(own, requested, secrets)
  for (let i = own.length - 1; i >= 0; i--) {
    const message = own[i]
    if (message?.metadata?.provider !== engine) continue
    const sessionId = message.role === "assistant" ? message.metadata.sessionId : runSessions.get(message.id)
    if (typeof sessionId === "string" && sessionId.length > 0) return sessionId
  }
  return undefined
}

/** True when an error (its text, or the error itself with its JSON-RPC details) means the resumed ACP session no longer exists. */
export function isSessionNotFoundError(error: unknown): boolean {
  const text = typeof error === "string" ? error : error == null ? "" : [describeAcpError(error), rpcDetails(error)].join("\n")
  if (!text.trim()) return false
  const t = text.toLowerCase()
  return (t.includes("session") && t.includes("not found")) || t.includes("no such session")
}

/**
 * True when the agent refused a session because another process of it still
 * holds it (Kimi: "This session is in use by another Kimi Code CLI instance",
 * "write guard declined") — the previous agent process has not exited yet.
 * The detail arrives in the message, the agent's stderr or the JSON-RPC `data`.
 */
export function isSessionInUseError(error: unknown): boolean {
  const data = (error as { data?: { details?: unknown; message?: unknown } } | null)?.data
  const text = [typeof error === "string" ? error : describeAcpError(error), data?.details, data?.message]
    .filter((part): part is string => typeof part === "string")
    .join("\n")
  return /in use by another|write guard declined/i.test(text)
}

// ── Launch ──────────────────────────────────────────────────────────────────

function candidateBinaryNames(definition: EngineDefinition): string[] {
  const bins = [definition.bin, ...(definition.binFallbacks ?? [])]
  return process.platform === "win32" ? bins.flatMap((b) => [b, `${b}.cmd`, `${b}.exe`]) : bins
}

/** Locate an engine binary on PATH (or ~/.local/bin), without npx fallback. */
export function findAcpEngineBinaryPath(definition: EngineDefinition, env: Record<string, string>): string | null {
  if (definition.bin === "kimi") return resolveKimiBinaryPath(env)
  const spec = definition.specId ? getAcpAgentSpec(definition.specId) : null
  if (spec) {
    const found = resolveSpecCommand(spec, env)
    return found && found.source !== "npx" ? found.command : null
  }
  const pathValue = env.PATH || env.Path || process.env.PATH || ""
  const extraDirs = [join(homedir(), ".local", "bin")]
  for (const dir of [...pathValue.split(delimiter), ...extraDirs]) {
    if (!dir) continue
    for (const name of candidateBinaryNames(definition)) {
      const full = join(dir, name)
      try {
        if (existsSync(full)) return full
      } catch {
        // Ignore unreadable PATH entries
      }
    }
  }
  return null
}

/**
 * Resolve the command + args to launch the engine as an ACP agent. Prefers a
 * binary already on PATH, otherwise falls back to `npx -y <package>` so the
 * user does not need a global install.
 */
export function resolveAcpEngineCommand(definition: EngineDefinition, env: Record<string, string>): { command: string; args: string[] } {
  if (definition.bin === "kimi") {
    const binary = resolveKimiBinaryPath(env)
    if (binary) return { command: binary, args: [...definition.acpArgs] }
  }
  // A registry agent: the managed (pinned, verified) install first, then PATH, then a pinned npx run.
  const spec = definition.specId ? getAcpAgentSpec(definition.specId) : null
  if (spec) {
    const found = resolveSpecCommand(spec, env)
    if (found) return { command: found.command, args: found.args }
    throw new Error(`${spec.label} is not installed. Install it in Settings → ACP agents, then try again.`)
  }
  if (isAbsolute(definition.bin)) {
    if (existsSync(definition.bin)) return { command: definition.bin, args: [...definition.acpArgs] }
    throw new Error(`${definition.bin} does not exist.`)
  }
  const pathValue = env.PATH || env.Path || process.env.PATH || ""
  // Also probe common per-user install dirs (cursor installs to ~/.local/bin).
  const extraDirs = [join(homedir(), ".local", "bin"), "/opt/homebrew/bin", "/usr/local/bin"]
  for (const dir of [...pathValue.split(delimiter), ...extraDirs]) {
    if (!dir) continue
    for (const name of candidateBinaryNames(definition)) {
      const full = join(dir, name)
      try {
        if (existsSync(full)) return { command: full, args: [...definition.acpArgs] }
      } catch {
        // Ignore unreadable PATH entries
      }
    }
  }
  if (definition.npmPackage) {
    return { command: process.platform === "win32" ? "npx.cmd" : "npx", args: ["-y", definition.npmPackage, ...definition.acpArgs] }
  }
  throw new Error(
    definition.bin === "kimi"
      ? "Kimi Code CLI is not installed. Install it and sign in from Settings → Providers, then try again."
      : `${definition.bin} is not installed. Install it and try again (Cursor CLI: run the Cursor install script, then \`cursor-agent login\`).`,
  )
}

/** Shell env + process env + the engine's own variables (PATH from the login shell wins). */
export function buildAcpProviderEnv(definition: EngineDefinition, openRouterKey: string, model: string): Record<string, string> {
  const merged: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === "string") merged[key] = value
  }
  for (const [key, value] of Object.entries(getClaudeShellEnvironment())) {
    if (typeof value === "string") merged[key] = value
  }
  // What the owner stored for the agent comes first; the engine's own variables (an OpenRouter route) win over it.
  if (definition.storedEnv) Object.assign(merged, definition.storedEnv())
  Object.assign(merged, definition.buildEnv(openRouterKey, model))
  return merged
}

/** Launch of a built-in or custom engine; Codex overrides this with its native MCP resolution. */
export async function resolveAcpLaunch(context: AcpLaunchContext): Promise<AcpLaunch> {
  const definition = getAcpEngineDefinition(context.engine)
  if (definition.launch) return definition.launch(context)
  const env = buildAcpProviderEnv(definition, context.secrets.openRouterApiKey ?? "", context.model)
  const { command, args } = resolveAcpEngineCommand(definition, env)
  // API-key engines (Cursor): the official CURSOR_API_KEY environment
  // variable. Never put secrets in argv where they are visible via ps.
  if (definition.usesApiKey && context.secrets.cursorApiKey) env.CURSOR_API_KEY = context.secrets.cursorApiKey
  const kimiKey = context.engine === "kimi" ? getProviderCredentialService().peekSecrets().kimi?.apiKey ?? "" : ""
  const authFingerprint = (context.secrets.openRouterApiKey || context.secrets.cursorApiKey || kimiKey).slice(-8)
  const spec = definition.specId ? getAcpAgentSpec(definition.specId) : null
  // What else decides whether a cached agent is still the right one: the binary and its version, the environment the owner
  // stored (hashed, never the values) and, for an agent whose launch pins the model through its environment, that model.
  const identity = capsFingerprint([command, ...args, spec ? resolveSpecCommand(spec, env)?.version : "", envFingerprint(definition, env), spec?.models.switch === "env" ? context.model : ""])
  const builtinBase = context.engine === "cursor" ? [] : await applyBuiltinMcpPolicy(getBuiltinMcpServersForAcp(context.sessionName, { cwd: context.cwd }), context.hub ? null : context.projectPath ?? context.cwd, { hub: context.hub })
  // Plugin servers from Gora's registry reach every ACP agent, Cursor too (it reads no Gora config).
  const mcpServers = await withGoraMcpForAcp(builtinBase, context.projectPath ?? context.cwd)
  return {
    command,
    args,
    env,
    authMethodId: definition.authMethodId ?? specAuthMethodId(spec, env),
    // Cursor CLI already loads user/project MCP config (including Interix)
    // from ~/.cursor/mcp.json. Passing the same servers through session/new
    // spawned duplicate browser-control processes. The others still need the built-ins.
    mcpServers,
    fingerprint: `${context.engine}:${authFingerprint}:${definition.bin} ${definition.acpArgs.join(" ")}:${identity}${builtinFingerprint(builtinBase)}${goraMcpFingerprint(mcpServers, builtinBase)}${context.hub ? "" : await hubToolsFingerprint({ projectPath: context.projectPath ?? context.cwd })}`,
  }
}

/** The ACP auth method of a spec's env option whose required values are all set (the agent is told to use it when it asks). */
function specAuthMethodId(spec: AcpAgentSpec | null, env: Record<string, string>): string | undefined {
  for (const option of spec?.auth ?? []) {
    if (option.kind !== "env" || !option.methodId || !option.env) continue
    if (option.env.filter((field) => !field.optional).every((field) => env[field.key])) return option.methodId
  }
  return undefined
}

/** A hash of the environment values the engine itself sets or the owner stored (not the whole process environment). */
function envFingerprint(definition: EngineDefinition, env: Record<string, string>): string {
  const keys = new Set([...Object.keys(definition.storedEnv?.() ?? {}), ...Object.keys(definition.buildEnv("x", "x"))])
  const hash = createHash("sha256")
  for (const key of [...keys].sort()) hash.update(`${key}=${env[key] ?? ""}\u0000`)
  return hash.digest("hex").slice(0, 12)
}
