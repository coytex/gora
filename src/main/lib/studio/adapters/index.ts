/** Студия: the adapter of each provider (one instance each: fal and Replicate remember what they learned from their catalogs). */
import { isBuiltinStudioProvider, type StudioBuiltinProviderId, type StudioKind, type StudioProviderId } from "../../../../shared/studio"
import type { StudioEnginesLocal } from "../engines/service"
import { createFalAdapter } from "./fal"
import { createLocalAdapter } from "./local"
import { createOpenAiAdapter } from "./openai"
import { createOpenRouterAdapter } from "./openrouter"
import { createReplicateAdapter } from "./replicate"
import { StudioFailure } from "../errors"
import type { AdapterDeps, StudioAdapter } from "./types"

/**
 * The built-in adapters, plus `custom`: the lookup of custom providers (added as data; main/lib/studio/custom-providers.ts), which
 * answers null for a provider that is not approved. Use `adapterOf` to reach any provider's adapter.
 */
export type StudioAdapters = Record<StudioBuiltinProviderId, StudioAdapter> & { custom?: (provider: StudioProviderId) => StudioAdapter | null }

export function adapterOf(adapters: StudioAdapters, provider: StudioProviderId): StudioAdapter {
  if (isBuiltinStudioProvider(provider)) return adapters[provider]
  const custom = adapters.custom?.(provider)
  if (!custom) throw new StudioFailure("unsupported", "This provider is not available")
  return custom
}

/**
 * The adapter of a local provider until its engine runtime is wired (wave 1 for the server, wave 2 for the Mac): it offers no
 * models and refuses every call, so nothing can start a local job by accident.
 */
export function createUnavailableAdapter(id: StudioProviderId): StudioAdapter {
  const unavailable = () => new StudioFailure("engine-unavailable", "This local provider is not available")
  return {
    id,
    listModels: async (_key: string, _kind: StudioKind) => [],
    test: async () => { throw unavailable() },
    submit: async () => { throw unavailable() },
    poll: async () => { throw unavailable() },
    available: async () => ({ ok: false, reasonKey: "studio.engines.unavailable" }),
  }
}

/**
 * `local.engines` is the server's engine runtime: with it, `local-server` is the real local adapter; without it (tests, a
 * machine with no agent Docker) that provider offers nothing and refuses every call. `local-mac` stays unavailable until wave 2.
 */
export function createStudioAdapters(deps: AdapterDeps = {}, local: { engines?: StudioEnginesLocal; custom?: (provider: StudioProviderId) => StudioAdapter | null } = {}): StudioAdapters {
  return {
    ...(local.custom ? { custom: local.custom } : {}),
    openrouter: createOpenRouterAdapter(deps),
    fal: createFalAdapter(deps),
    replicate: createReplicateAdapter(deps),
    openai: createOpenAiAdapter(deps),
    "local-server": local.engines ? createLocalAdapter({ id: "local-server", target: "server", engines: local.engines }) : createUnavailableAdapter("local-server"),
    "local-mac": createUnavailableAdapter("local-mac"),
  }
}
