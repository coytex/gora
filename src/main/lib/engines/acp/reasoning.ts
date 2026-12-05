/**
 * Reasoning levels of ACP agents that expose them as a session config option
 * (ACP `configOptions`, category `thought_level`; Kimi Code CLI: `thinking`
 * with off/on, or off plus the model's support_efforts). Codex has its level
 * in the exact model id instead and is not handled here.
 *
 * The option depends on the model (Kimi 2.2.0 builds it from that model's
 * support_efforts / always_thinking), so it is remembered per engine and
 * model. A `session/new` answer describes the model the session was created
 * with (`models.currentModelId`); a chat on another model (the provider
 * switches it right after) goes by what that model answered before, else the
 * Kimi config file for that model.
 */
import { readFileSync } from "node:fs"
import { join } from "node:path"
import type { ACPProvider } from "@mcpc-tech/acp-ai-provider"
import {
  acpThoughtReasoning,
  clampReasoningLevel,
  deepestReasoningLevel,
  sortReasoningLevels,
  type ReasoningCapability,
  type ReasoningLevel,
  type ReasoningSelection,
} from "../../../../shared/model-config"
import { kimiHome } from "../../provider-connect/kimi"

export type AcpThoughtOption = {
  id: string
  category?: string
  currentValue?: unknown
  options: Array<{ value?: unknown; name?: unknown }>
}

type ModelInternals = {
  connection?: { setSessionConfigOption?: (params: { sessionId: string; configId: string; value: string }) => Promise<unknown> } | null
  sessionResponse?: { configOptions?: unknown; models?: { currentModelId?: unknown } | null } | null
  sessionId?: string | null
}

/** @mcpc-tech/acp-ai-provider 0.3.3 keeps the connection and the session answer private; this is the one place that reads them. */
function internals(provider: ACPProvider): ModelInternals | null {
  return ((provider as unknown as { model?: ModelInternals }).model) ?? null
}

/** The thought-level option of a `session/new` answer (null when the agent has none). */
export function findThoughtOption(configOptions: unknown): AcpThoughtOption | null {
  if (!Array.isArray(configOptions)) return null
  const option = configOptions.find((o) => o && typeof o === "object" && ((o as AcpThoughtOption).category === "thought_level" || (o as AcpThoughtOption).id === "thinking"))
  if (!option || typeof (option as AcpThoughtOption).id !== "string" || !Array.isArray((option as AcpThoughtOption).options)) return null
  return option as AcpThoughtOption
}

/** Options per `engine|model`; an empty model is the agent's own default model. */
const seen = new Map<string, AcpThoughtOption>()
const seenKey = (engine: string, model: string | null | undefined) => `${engine}|${model?.trim() ?? ""}`

/** Per provider: the session it applies to, the level it started at and the one Gora last set. */
type SessionLevel = { sessionId: string; baseline: string | null; current: string | null }
const sessions = new WeakMap<ACPProvider, SessionLevel>()

export function rememberThoughtOption(engine: string, option: AcpThoughtOption, model?: string | null): void {
  seen.set(seenKey(engine, model), option)
}

export function resetAcpReasoningForTests(): void {
  seen.clear()
}

/** A model switch changes the options the agent offers: what Gora knows of this session's level is void. */
export function forgetThoughtLevel(provider: ACPProvider): void {
  sessions.delete(provider)
}

/** The model Kimi's config.toml makes the default (its config key, e.g. `kimi-code/k3`); null without one. */
export function kimiConfiguredModel(readConfig: () => string | null = readKimiConfig): string | null {
  return readConfig()?.match(/^\s*default_model\s*=\s*"([^"]+)"/m)?.[1] ?? null
}

/**
 * What the engine offers for a model (empty: its default model): the option
 * that model's last session answered with, else (Kimi) that model's
 * support_efforts / always_thinking in its config.
 */
export function acpReasoningCapability(engine: string, model?: string | null, readConfig: () => string | null = readKimiConfig): ReasoningCapability | null {
  const option = seen.get(seenKey(engine, model))
  if (option) return acpThoughtReasoning(option)
  if (engine !== "kimi") return null
  const text = readConfig()
  return text ? kimiConfigReasoning(text, model) : null
}

function readKimiConfig(): string | null {
  try {
    return readFileSync(join(kimiHome(), "config.toml"), "utf8")
  } catch {
    return null
  }
}

/**
 * Kimi Code CLI's ACP `thinking` option for a model (default: `default_model`),
 * predicted from config.toml: `off` + support_efforts (always_thinking drops
 * `off`), else off/on; none when the model can't think or thinking is turned
 * off in `[thinking]`. `model` is the config key (`kimi-code/k3`) or its last
 * part (`k3`).
 */
export function kimiConfigReasoning(toml: string, model?: string | null): ReasoningCapability | null {
  const wanted = model?.trim() || toml.match(/^\s*default_model\s*=\s*"([^"]+)"/m)?.[1]
  if (!wanted) return null
  const keys = [...toml.matchAll(/^\[models\."([^"]+)"\]\s*$/gm)].map((m) => m[1]!)
  const key = keys.find((k) => k === wanted) ?? keys.find((k) => k.endsWith(`/${wanted}`))
  if (!key) return null
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  const section = toml.match(new RegExp(`^\\[models\\."${escaped}"\\]\\s*$([\\s\\S]*?)(?=^\\[|$(?![\\s\\S]))`, "m"))?.[1]
  if (section === undefined) return null
  const list = (name: string) => {
    const raw = section.match(new RegExp(`^\\s*${name}\\s*=\\s*\\[([^\\]]*)\\]`, "m"))?.[1]
    return raw ? [...raw.matchAll(/"([^"]+)"/g)].map((m) => m[1]!) : []
  }
  const capabilities = list("capabilities")
  if (!capabilities.includes("thinking") && !capabilities.includes("always_thinking")) return null
  const always = capabilities.includes("always_thinking")
  const efforts = list("support_efforts")
  const values = [...(always ? [] : ["off"]), ...(efforts.length ? efforts : ["on"])]
  const levels = sortReasoningLevels(values)
  if (!levels.length) return null
  const thinkingOff = /^\[thinking\][^[]*?^\s*enabled\s*=\s*false/m.test(toml)
  const configured = section.match(/^\s*default_effort\s*=\s*"([^"]+)"/m)?.[1]
  const defaultLevel = (thinkingOff && levels.includes("off") ? "off" : configured && (levels as string[]).includes(configured) ? configured : efforts.length ? null : "on") as ReasoningLevel | null
  return { levels, defaultLevel, ultra: levels.some((l) => l !== "off" && l !== "on") ? "fanout" : null }
}

/**
 * Sets the session's thought level for the chat's selection (call after
 * `initSession`; `model` is the model the turn runs, empty = the agent's
 * default). A level → that level (the nearest the model has); «Ультракод» →
 * the chosen level, else the deepest; «По умолчанию» → back to the level the
 * session started at once Gora changed it. Unknown values and agents without
 * the option are left alone; returns the value sent, if any.
 */
export async function applyAcpThoughtLevel(
  provider: ACPProvider,
  engine: string,
  selection: ReasoningSelection | null | undefined,
  log?: { debug(...args: unknown[]): void; warn(...args: unknown[]): void },
  model?: string | null,
): Promise<string | null> {
  const internal = internals(provider)
  const turnModel = model?.trim() ?? ""
  const fresh = findThoughtOption(internal?.sessionResponse?.configOptions)
  // The answer describes the model the session was created with; the provider may switch it right after.
  const createdWith = typeof internal?.sessionResponse?.models?.currentModelId === "string" ? internal.sessionResponse.models.currentModelId : null
  const freshIsOurs = Boolean(fresh) && (!turnModel || !createdWith || createdWith === turnModel)
  if (fresh) {
    if (createdWith) rememberThoughtOption(engine, fresh, createdWith)
    if (freshIsOurs) rememberThoughtOption(engine, fresh, turnModel)
    else if (!createdWith) rememberThoughtOption(engine, fresh)
  }
  const sessionId = internal?.sessionId ?? provider.getSessionId()
  if (!sessionId) return null
  // A resumed session carries no configOptions: what this model answered before stands in.
  const option = (freshIsOurs ? fresh : null) ?? seen.get(seenKey(engine, turnModel)) ?? null
  const capability = option ? acpThoughtReasoning(option) : acpReasoningCapability(engine, turnModel)
  let state = sessions.get(provider)
  if (!state || state.sessionId !== sessionId) {
    // A new session starts at the model's own level: what it answered, else its configured default.
    const started = freshIsOurs && typeof fresh!.currentValue === "string" ? fresh!.currentValue : null
    state = { sessionId, baseline: started ?? capability?.defaultLevel ?? null, current: started }
    sessions.set(provider, state)
  }
  if (!capability) return null
  const level = selection?.level ? clampReasoningLevel(selection.level, capability) : null
  const wanted = selection?.ultra ? level ?? deepestReasoningLevel(capability) : level ?? (state.current !== null && state.current !== state.baseline ? state.baseline : null)
  if (!wanted || !capability.levels.includes(wanted as ReasoningLevel)) return null
  if (state.current === wanted) return null
  const setOption = internal?.connection?.setSessionConfigOption
  if (typeof setOption !== "function") return null
  try {
    await setOption.call(internal!.connection, { sessionId, configId: option?.id ?? "thinking", value: wanted })
    state.current = wanted
    log?.debug(`${engine} thought level → ${wanted}${selection?.level || selection?.ultra ? "" : " (default)"}`)
    return wanted
  } catch (error) {
    log?.warn(`${engine} thought level ${wanted} was refused:`, error instanceof Error ? error.message : error)
    return null
  }
}
