/**
 * The model a running ACP session answers with, kept in step with the one the
 * chat is configured for.
 *
 * An agent process is cached between turns, sometimes for days, and a session
 * keeps the model it started on: when the owner changed Kimi's default model
 * the cached chats went on with the old one (traced on Nov 8: 178 requests on
 * the old model after the change). The provider library only switches to a
 * model that is NAMED (`toModelId` gives "" for Kimi's default), and it
 * discards the answer of `session/load`, so what a resumed session runs on is
 * not visible to it. Here the wanted model is the chat's explicit one, else
 * Kimi's configured default; before each prompt it is compared with what the
 * session last reported and set through the `model` config option
 * (`session/set_config_option`, traced on Kimi Code CLI 2.5.2: the answer
 * carries the new current value). The value the agent reports is what the run
 * and the message record as the model that ran.
 */
import type { ACPProvider } from "@mcpc-tech/acp-ai-provider"
import { forgetThoughtLevel, kimiConfiguredModel } from "./reasoning"

type ConfigOption = { id?: unknown; category?: unknown; currentValue?: unknown; options?: Array<{ value?: unknown }> }
type ModelInternals = {
  connection?: { setSessionConfigOption?: (params: { sessionId: string; configId: string; value: string }) => Promise<unknown> } | null
  sessionResponse?: { configOptions?: unknown } | null
  currentModelId?: unknown
  sessionId?: string | null
}

const internals = (provider: ACPProvider): ModelInternals | null => ((provider as unknown as { model?: ModelInternals }).model) ?? null

/** The `model` option of a config-option list, with the values the agent offers. */
export function findModelOption(configOptions: unknown): { id: string; current: string | null; values: string[] } | null {
  if (!Array.isArray(configOptions)) return null
  const option = configOptions.find((o: ConfigOption) => o && (o.category === "model" || o.id === "model")) as ConfigOption | undefined
  if (!option || typeof option.id !== "string") return null
  return {
    id: option.id,
    current: typeof option.currentValue === "string" ? option.currentValue : null,
    values: (option.options ?? []).map((o) => o?.value).filter((v): v is string => typeof v === "string"),
  }
}

/** Per provider: the session the model was learned for and the model it runs. */
const known = new WeakMap<ACPProvider, { sessionId: string; model: string }>()

export interface SyncModelOptions {
  engine: string
  /** The model id of the turn; empty = the agent's default. */
  model: string
  log?: { debug(...args: unknown[]): void; warn(...args: unknown[]): void }
  /** The default the agent is configured with (Kimi: config.toml); injectable for tests. */
  configuredDefault?: () => string | null
}

/**
 * Switch the session to the chat's model when it runs another one; returns the
 * model the session runs on afterwards as the agent reported it (null: unknown).
 * Never throws: a refused switch is logged and the session keeps its model.
 */
export async function syncAcpSessionModel(provider: ACPProvider, options: SyncModelOptions): Promise<string | null> {
  const internal = internals(provider)
  const sessionId = internal?.sessionId ?? provider.getSessionId()
  if (!internal || !sessionId) return null
  const fresh = findModelOption(internal.sessionResponse?.configOptions)
  const previous = known.get(provider)
  const current = (previous?.sessionId === sessionId ? previous.model : null)
    ?? (typeof internal.currentModelId === "string" && internal.currentModelId ? internal.currentModelId : null)
    ?? fresh?.current
    ?? null
  const remember = (model: string | null) => {
    if (model) known.set(provider, { sessionId, model })
    return model
  }
  const wanted = options.model.trim() || (options.engine === "kimi" ? (options.configuredDefault ?? kimiConfiguredModel)() : null) || null
  if (!wanted || current === wanted) return remember(current)
  // A session answer that lists the options without a model one: this agent switches models its own way (the library does).
  const answered = Array.isArray(internal.sessionResponse?.configOptions)
  if (answered && !fresh) return remember(current)
  if (fresh && fresh.values.length > 0 && !fresh.values.includes(wanted)) {
    options.log?.warn(`${options.engine} does not offer the model ${wanted}; the session stays on ${current ?? "its own"}`)
    return remember(current)
  }
  const set = internal.connection?.setSessionConfigOption
  if (typeof set !== "function") return remember(current)
  try {
    const response = await set.call(internal.connection, { sessionId, configId: fresh?.id ?? "model", value: wanted }) as { configOptions?: unknown } | null | undefined
    const reported = findModelOption(response?.configOptions)?.current ?? wanted
    options.log?.debug(`${options.engine} model ${current ?? "?"} → ${reported}`)
    // The agent's levels belong to the model: Gora's idea of the session's level starts over.
    forgetThoughtLevel(provider)
    return remember(reported)
  } catch (error) {
    options.log?.warn(`${options.engine} refused the model ${wanted}:`, error instanceof Error ? error.message : error)
    return remember(current)
  }
}

/** The model this provider's session last reported (null: never learned). */
export function reportedAcpSessionModel(provider: ACPProvider): string | null {
  const sessionId = internals(provider)?.sessionId ?? provider.getSessionId()
  const state = known.get(provider)
  return state && state.sessionId === sessionId ? state.model : null
}

/**
 * The model id as the owner knows it. Qwen Code (0.2x) lists a model it was started with (`--model X`) as
 * `$runtime|<auth>|X(<auth>)`; every other id is returned as it is.
 */
export function plainAcpModelId<T extends string | null>(id: T): T {
  if (!id) return id
  const match = /^\$runtime\|[^|]*\|(.+)\([^()]*\)$/.exec(id)
  return (match?.[1] ?? id) as T
}
