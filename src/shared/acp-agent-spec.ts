/**
 * What Gora knows about an agent that speaks the Agent Client Protocol, as
 * data: how to install and launch it, how it signs in, where its models and
 * reasoning levels come from, how Gora's plan mode maps onto its own modes,
 * and what the main agent is told about it. Nothing here is code for one
 * agent: the registry (main/lib/acp-agents/specs.ts) is a list of these, and
 * every consumer reads the fields.
 *
 * Also the capability record: what an agent said about itself in its
 * `initialize` answer, normalised (`parseAcpCaps`). The adapter reads it to
 * skip a resume the agent cannot do, drop an image it cannot take, and keep
 * MCP servers it cannot reach out of the session.
 */

import { acpThoughtReasoning, sortReasoningLevels, type ReasoningCapability } from "./model-config"

export type AcpCostKind = "subscription" | "api" | "local"

/** One way to install a pinned build into the profile (no image rebuild, no root). */
export type AcpInstallRecipe =
  | {
      kind: "npm"
      /** npm package name. */
      pkg: string
      /** The exact version (never a range or a tag). */
      version: string
      /** The package's own `dist.integrity` for that version (sha512-…): checked against the lock after install. */
      integrity: string
      /** Name of the executable under `node_modules/.bin`. */
      bin: string
    }
  | {
      kind: "download"
      version: string
      /** By `${process.platform}-${process.arch}`; a platform without an entry has no managed install. */
      files: Record<string, AcpDownloadFile>
      /** Name the executable gets inside the version folder. */
      bin: string
    }

export interface AcpDownloadFile {
  url: string
  /** How the downloaded file is unpacked: `tar.gz` (one member, `member`), `gz` (a gzipped binary) or `raw`. */
  pack: "tar.gz" | "gz" | "raw"
  member?: string
  /** What the DOWNLOADED file hashes to (the archive of a tar.gz). */
  hash?: { algo: "sha256" | "sha512"; value: string }
  /** Hash of the unpacked executable; at least one of `hash` and `binaryHash` is set, and every one set is checked. */
  binaryHash?: { algo: "sha256" | "sha512"; value: string }
}

/** A value the agent reads from its environment, kept encrypted in the profile. */
export interface AcpEnvField {
  key: string
  /** i18n key of the field label (`settings.acpAgents.env.<key>`). */
  secret: boolean
  optional?: boolean
}

export type AcpAuthOptionKind =
  /** The agent's own login (files in its home folder), started from Settings in a terminal. */
  | "login"
  /** Values for the agent's environment, entered in Settings. */
  | "env"
  /** The OpenRouter key Gora already holds. */
  | "openrouter"

export interface AcpAuthOption {
  id: string
  kind: AcpAuthOptionKind
  /** `login`: the arguments after the binary that run its login (shown to the owner as terminal output). */
  loginArgs?: string[]
  /** `login`: files under the home folder that exist once signed in. */
  files?: string[]
  /** `env`: the variables. */
  env?: AcpEnvField[]
  /** `env`: the ACP auth method the agent expects with these values, if it wants one. */
  methodId?: string
}

export type AcpModelSource =
  /** `session/new` → `configOptions` (category model) or `models.availableModels`. */
  | "acp-session"
  /** `initialize` → `_meta.modelState.availableModels` (the agent lists them before a session). */
  | "acp-initialize"
  /** One model the owner configures (an env field or the launch). */
  | "configured"

export type AcpModelSwitch = "config-option" | "set-model" | "launch-arg" | "env"

export interface AcpAgentSpec {
  /** Stable id: `opencode`, `qwen` (built-in providers) or the part after `acp:`. */
  id: string
  /** The `runs.provider` / catalog id. */
  providerId: string
  label: string
  /** Key of the brand icon (shared/provider-brands). */
  brand: string
  launch: {
    bin: string
    binFallbacks?: string[]
    /** Arguments that start the agent in ACP stdio mode. */
    args: string[]
    /** Prints the version (default `--version`). */
    versionArgs?: string[]
  }
  /** In order of preference; the first one that has an entry for this platform installs. */
  install: AcpInstallRecipe[]
  /** Everything works without signing in (OpenCode serves its free models), so «signed out» does not block it. */
  authOptional?: boolean
  auth: AcpAuthOption[]
  /** An error text that means «sign in first» (rendered as an auth error, not a crash). */
  authErrorPattern?: string
  models: {
    source: AcpModelSource
    switch: AcpModelSwitch
    /** Wire id used when the owner picked none; "" keeps the agent's own current model. */
    default?: string
  }
  /** The ACP config option that carries the reasoning level, when it is not found by its category/name. */
  reasoning?: { optionId?: string }
  /** Plan mode mapping: exact ids when known, else the patterns tried against the advertised modes. */
  modes?: { plan?: string; agent?: string; planPatterns?: string[]; agentPatterns?: string[] }
  /** Text the main agent reads when it picks an executor (English, model-facing). */
  hint: string
  costKind: AcpCostKind
  limits?: { maxProcesses?: number; idleEvictMs?: number }
  /** Tool kinds (ACP `tool_call.kind`) refused in every mode for this agent. */
  denyKinds?: string[]
  /** Environment variables whose presence in Gora's own environment counts as signed in. */
  envSignedIn?: string[]
}

// ── Capabilities ────────────────────────────────────────────────────────────

export interface AcpCaps {
  loadSession: boolean
  image: boolean
  audio: boolean
  embeddedContext: boolean
  mcpHttp: boolean
  mcpSse: boolean
  /** Ids of the session modes (from `session/new`, when known). */
  modes: string[]
  /** How the modes are set: `session/set_mode`, or the `mode` config option (its id in `modeOptionId`). */
  modeVia: "mode" | "config-option" | null
  modeOptionId: string | null
  /** Ids of the config options (model, mode, thought level …). */
  configOptions: string[]
  authMethods: string[]
  agentName: string | null
  version: string | null
  /** The models the agent offers (`initialize` `_meta.modelState`, then `session/new` models or the `model` config option). */
  models: AcpCapModel[]
  /** The model a new session starts on, when the agent said. */
  defaultModelId: string | null
  /** The agent's session-level thought option (its levels), when it has one. */
  reasoning: ReasoningCapability | null
  /** Last `session/new` outcome: true signed in, false asked for auth, null never checked. */
  authenticated: boolean | null
  /** What the record was taken from: binary path/version and the env fingerprint (a change refreshes it). */
  fingerprint: string
  checkedAt: number
}

export interface AcpCapModel {
  id: string
  name: string
  /** Levels this model offers (Grok lists them per model in its model metadata). */
  reasoning?: ReasoningCapability
}

const bool = (value: unknown): boolean => value === true

/** Reasoning levels an agent lists on a model (`_meta.reasoningEfforts: [{ id, default }]`). */
function modelMetaReasoning(meta: any): ReasoningCapability | undefined {
  const efforts = Array.isArray(meta?.reasoningEfforts) ? meta.reasoningEfforts : []
  const levels = sortReasoningLevels(efforts.map((e: any) => String(e?.id ?? e?.value ?? "")))
  if (!levels.length) return undefined
  const preferred = efforts.find((e: any) => e?.default === true)
  const defaultLevel = levels.find((l) => l === String(preferred?.id ?? "")) ?? null
  return { levels, defaultLevel, ultra: null }
}

/** The capability record of an `initialize` result (missing parts read as «not supported»). */
export function parseAcpCaps(init: unknown, extra: { fingerprint?: string; now?: number } = {}): AcpCaps {
  const result = (init && typeof init === "object" ? init : {}) as Record<string, any>
  const caps = (result.agentCapabilities && typeof result.agentCapabilities === "object" ? result.agentCapabilities : {}) as Record<string, any>
  const prompt = caps.promptCapabilities ?? {}
  const mcp = caps.mcpCapabilities ?? {}
  const modelState = result._meta?.modelState?.availableModels
  const agentInfo = result.agentInfo ?? {}
  return {
    // agy sends both loadSession and load_session; either one means it.
    loadSession: bool(caps.loadSession) || bool(caps.load_session),
    image: bool(prompt.image),
    audio: bool(prompt.audio),
    embeddedContext: bool(prompt.embeddedContext),
    mcpHttp: bool(mcp.http),
    mcpSse: bool(mcp.sse),
    modes: [],
    modeVia: null,
    modeOptionId: null,
    configOptions: [],
    authMethods: Array.isArray(result.authMethods) ? result.authMethods.map((m: any) => String(m?.id ?? "")).filter(Boolean) : [],
    agentName: typeof agentInfo.title === "string" ? agentInfo.title : typeof agentInfo.name === "string" ? agentInfo.name : null,
    version: typeof agentInfo.version === "string" ? agentInfo.version : typeof result._meta?.agentVersion === "string" ? result._meta.agentVersion : null,
    models: Array.isArray(modelState)
      ? modelState
          .map((m: any): AcpCapModel => ({ id: String(m?.modelId ?? "").trim(), name: String(m?.name ?? m?.modelId ?? "").trim(), ...(modelMetaReasoning(m?._meta) ? { reasoning: modelMetaReasoning(m?._meta)! } : {}) }))
          .filter((m) => m.id)
      : [],
    defaultModelId: typeof result._meta?.modelState?.currentModelId === "string" ? result._meta.modelState.currentModelId : null,
    reasoning: null,
    authenticated: null,
    fingerprint: extra.fingerprint ?? "",
    checkedAt: extra.now ?? Date.now(),
  }
}

/** Adds what `session/new` said: its modes and config options. */
export function withSessionCaps(caps: AcpCaps, session: unknown): AcpCaps {
  const response = (session && typeof session === "object" ? session : {}) as Record<string, any>
  const options = response.configOptions
  const modes = sessionModeChoices(session)
  const models = sessionModelChoices(session)
  const thought = Array.isArray(options) ? options.find((o: any) => o?.category === "thought_level" || o?.id === "thinking") : undefined
  return {
    ...caps,
    // What the session answered replaces what `initialize` listed (names and levels of a listed model are kept).
    models: models.models.length ? models.models.map((m) => ({ ...(caps.models.find((c) => c.id === m.id) ?? {}), ...m })) : caps.models,
    defaultModelId: models.current ?? caps.defaultModelId,
    reasoning: thought ? acpThoughtReasoning(thought) : caps.reasoning,
    modes: modes.choices.length ? modes.choices.map((m) => m.id) : caps.modes,
    modeVia: modes.via ?? caps.modeVia,
    modeOptionId: modes.optionId ?? caps.modeOptionId,
    configOptions: Array.isArray(options) ? options.map((o: any) => String(o?.id ?? "")).filter(Boolean) : caps.configOptions,
  }
}

/** The models a `session/new` answer offers: `models.availableModels`, else the `model` config option's choices. */
export function sessionModelChoices(session: unknown): { current: string | null; models: AcpCapModel[] } {
  const response = (session && typeof session === "object" ? session : {}) as Record<string, any>
  const available = response.models?.availableModels
  if (Array.isArray(available) && available.length) {
    return {
      current: typeof response.models?.currentModelId === "string" ? response.models.currentModelId : null,
      models: available.map((m: any): AcpCapModel => ({ id: String(m?.modelId ?? "").trim(), name: String(m?.name ?? m?.modelId ?? "").trim() })).filter((m) => m.id),
    }
  }
  const option = Array.isArray(response.configOptions) ? response.configOptions.find((o: any) => o?.category === "model" || o?.id === "model") : undefined
  if (option && Array.isArray(option.options)) {
    return {
      current: typeof option.currentValue === "string" ? option.currentValue : null,
      models: option.options.map((o: any): AcpCapModel => ({ id: String(o?.value ?? "").trim(), name: String(o?.name ?? o?.value ?? "").trim() })).filter((m: AcpCapModel) => m.id),
    }
  }
  return { current: null, models: [] }
}

/** A session mode or a `mode` config option choice the agent offers. */
export interface AcpModeChoice {
  id: string
  name: string
  description: string
}

/** The modes a `session/new` answer offers: `modes.availableModes`, else the options of the `mode` config option. */
export function sessionModeChoices(session: unknown): { current: string | null; choices: AcpModeChoice[]; via: "mode" | "config-option" | null; optionId: string | null } {
  const response = (session && typeof session === "object" ? session : {}) as Record<string, any>
  const available = response.modes?.availableModes
  if (Array.isArray(available) && available.length) {
    return {
      current: typeof response.modes?.currentModeId === "string" ? response.modes.currentModeId : null,
      choices: available.map((m: any) => ({ id: String(m?.id ?? ""), name: String(m?.name ?? m?.id ?? ""), description: String(m?.description ?? "") })).filter((m) => m.id),
      via: "mode",
      optionId: null,
    }
  }
  const option = Array.isArray(response.configOptions) ? response.configOptions.find((o: any) => o?.category === "mode" || o?.id === "mode") : undefined
  if (option && Array.isArray(option.options)) {
    return {
      current: typeof option.currentValue === "string" ? option.currentValue : null,
      choices: option.options.map((o: any): AcpModeChoice => ({ id: String(o?.value ?? ""), name: String(o?.name ?? o?.value ?? ""), description: String(o?.description ?? "") })).filter((m: AcpModeChoice) => m.id),
      via: "config-option",
      optionId: typeof option.id === "string" ? option.id : "mode",
    }
  }
  return { current: null, choices: [], via: null, optionId: null }
}

const DEFAULT_PLAN_PATTERNS = ["^plan$", "plan", "read[-_ ]?only", "^ask$"]
const DEFAULT_AGENT_PATTERNS = ["^build$", "^agent$", "^default$", "^code$", "accept[-_ ]?edits", "auto[-_ ]?edit"]

function pick(choices: AcpModeChoice[], exact: string | undefined, patterns: string[]): AcpModeChoice | null {
  if (exact) {
    const found = choices.find((c) => c.id === exact)
    if (found) return found
  }
  for (const pattern of patterns) {
    const re = new RegExp(pattern, "i")
    const found = choices.find((c) => re.test(c.id) || re.test(c.name))
    if (found) return found
  }
  return null
}

/** The agent's mode that Gora's `plan` (read-only) or `agent` (works) mode maps to; null when it has none. */
export function mapGoraMode(mode: "plan" | "agent", choices: AcpModeChoice[], modes: AcpAgentSpec["modes"]): AcpModeChoice | null {
  if (!choices.length) return null
  if (mode === "plan") return pick(choices, modes?.plan, modes?.planPatterns ?? DEFAULT_PLAN_PATTERNS)
  // «agent» is the mode that edits, never the plan one.
  const plan = pick(choices, modes?.plan, modes?.planPatterns ?? DEFAULT_PLAN_PATTERNS)
  const found = pick(choices.filter((c) => c.id !== plan?.id), modes?.agent, modes?.agentPatterns ?? DEFAULT_AGENT_PATTERNS)
  return found
}

// ── Status shown in Settings ────────────────────────────────────────────────

export type AcpAuthState = "signed-in" | "signed-out" | "unknown"

export type AcpBinaryPhase = "idle" | "downloading" | "verifying" | "activating" | "done" | "failed"

export interface AcpBinaryJob {
  kind: "install" | "rollback" | null
  phase: AcpBinaryPhase
  version: string | null
  error: string | null
  finishedAt: number | null
}

export interface AcpAgentStatus {
  id: string
  providerId: string
  label: string
  brand: string
  costKind: AcpCostKind
  /** Where the binary that runs comes from. */
  source: "managed" | "path" | "npx" | "missing"
  activeVersion: string | null
  /** The pinned version this Gora build installs. */
  pinnedVersion: string | null
  updateAvailable: boolean
  /** A managed install exists for this platform. */
  installable: boolean
  downloaded: string[]
  previousVersion: string | null
  auth: AcpAuthState
  authOptional: boolean
  authOptions: Array<{ id: string; kind: AcpAuthOptionKind; hasLogin: boolean; fields: Array<{ key: string; secret: boolean; optional: boolean; set: boolean }> }>
  caps: AcpCaps | null
  job: AcpBinaryJob
  /** Spec agents (`acp:<id>`) are listed as providers on their own; the built-ins OpenCode and Qwen keep their ids. */
  builtin: boolean
}
