/**
 * Студия: the model catalog. Each provider's list is fetched once an hour per kind (the providers' lists are long and the
 * owner opens the picker often); one provider failing shows as an error for that provider while the rest still list. A
 * provider without a key is simply not listed: that is «not connected», not an error.
 */
import { isCustomStudioProvider, STUDIO_KINDS, STUDIO_PROVIDERS, STUDIO_PROVIDER_PRESETS, studioPresetOf, type StudioCatalog, type StudioError, type StudioKind, type StudioModel, type StudioProviderId } from "../../../shared/studio"
import { adapterOf, type StudioAdapters } from "./adapters"
import type { CustomProviders } from "./custom-providers"
import { asFailure } from "./errors"
import type { StudioKeys } from "./keys"

export const CATALOG_TTL_MS = 60 * 60_000

interface Entry { models: StudioModel[]; fetchedAt: number }

export interface StudioCatalogs {
  get(kind: StudioKind, refresh?: boolean): Promise<StudioCatalog>
  /** One model for `generate`, from the same cache. Throws the provider's failure when its catalog cannot be had. */
  find(provider: StudioProviderId, kind: StudioKind, model: string): Promise<StudioModel | null>
  forget(provider: StudioProviderId): void
  /** The last catalog or key-test failure per provider (cleared by the next success), for the provider list. */
  lastError(provider: StudioProviderId): StudioError | null
  noteError(provider: StudioProviderId, error: StudioError | null): void
}

export interface CatalogDeps {
  adapters: StudioAdapters
  keys: StudioKeys
  /** Custom providers (added as data): listed only while approved and enabled. */
  custom?: Pick<CustomProviders, "isActive" | "ids" | "kindsOf">
  now?: () => number
  ttlMs?: number
}

export function createStudioCatalogs(deps: CatalogDeps): StudioCatalogs {
  const now = deps.now ?? Date.now
  const ttl = deps.ttlMs ?? CATALOG_TTL_MS
  const cache = new Map<string, Entry>()
  const inFlight = new Map<string, Promise<Entry>>()
  const errors = new Map<StudioProviderId, StudioError>()
  const cacheKey = (provider: StudioProviderId, kind: StudioKind) => `${provider}:${kind}`

  async function load(provider: StudioProviderId, kind: StudioKind, refresh: boolean): Promise<Entry | null> {
    if (isCustomStudioProvider(provider) && !deps.custom?.isActive(provider)) return null
    const resolved = await deps.keys.resolve(provider)
    if (!resolved) return null
    // A keyless (local) provider is listed only while its engines can take work: otherwise it is «not connected», not an error.
    if (studioPresetOf(provider)?.needsKey === false) {
      const available = await adapterOf(deps.adapters, provider).available?.().catch(() => null)
      if (available && !available.ok) return null
    }
    const id = cacheKey(provider, kind)
    const cached = cache.get(id)
    if (cached && !refresh && now() - cached.fetchedAt < ttl) return cached
    let pending = inFlight.get(id)
    if (!pending) {
      pending = adapterOf(deps.adapters, provider).listModels(resolved.key, kind).then((models) => {
        const entry = { models, fetchedAt: now() }
        // A list that was asked for before `forget` (a key change) must not land in the cache of the new key.
        if (inFlight.get(id) === pending) {
          cache.set(id, entry)
          errors.delete(provider)
        }
        return entry
      }, (error) => {
        const failure = asFailure(error, resolved.key)
        errors.set(provider, failure.toError())
        throw failure
      }).finally(() => { if (inFlight.get(id) === pending) inFlight.delete(id) })
      inFlight.set(id, pending)
    }
    return pending
  }

  return {
    async get(kind, refresh = false) {
      const providers: StudioProviderId[] = [
        ...STUDIO_PROVIDERS.filter((id) => STUDIO_PROVIDER_PRESETS[id].kinds.includes(kind)),
        ...(deps.custom?.ids().filter((id) => deps.custom!.isActive(id) && deps.custom!.kindsOf(id).includes(kind)) ?? []),
      ]
      const results = await Promise.allSettled(providers.map((provider) => load(provider, kind, refresh)))
      const models: StudioModel[] = []
      const failures: StudioCatalog["errors"] = []
      let fetchedAt = Infinity
      results.forEach((result, index) => {
        const provider = providers[index]!
        if (result.status === "rejected") failures.push({ provider, error: errors.get(provider) ?? { code: "internal", message: null } })
        else if (result.value) {
          models.push(...result.value.models)
          fetchedAt = Math.min(fetchedAt, result.value.fetchedAt)
        }
      })
      return { kind, models, errors: failures, fetchedAt: Number.isFinite(fetchedAt) ? fetchedAt : now() }
    },

    async find(provider, kind, model) {
      let entry: Entry | null
      try {
        entry = await load(provider, kind, false)
      } catch (error) {
        // The refresh failed (outage, rate limit): an older list is still a good answer for one model.
        entry = cache.get(cacheKey(provider, kind)) ?? null
        if (!entry) throw error
      }
      return entry?.models.find((candidate) => candidate.id === model) ?? null
    },

    forget(provider) {
      for (const kind of STUDIO_KINDS) {
        cache.delete(cacheKey(provider, kind))
        inFlight.delete(cacheKey(provider, kind))
      }
      errors.delete(provider)
    },

    lastError: (provider) => errors.get(provider) ?? null,

    noteError(provider, error) {
      if (error) errors.set(provider, error)
      else errors.delete(provider)
    },
  }
}
