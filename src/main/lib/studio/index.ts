/**
 * «Студия» on the server: the owner's own image, video, sound and transcript generation, cloud and local (shared/studio.ts is the contract). The service is built
 * on first use from the real database, asset store and credentials; `startStudio` resumes the jobs a restart interrupted. It
 * runs wherever the profile lives (the headless server, a desktop in local mode) because it starts with the domain services.
 * Agents use the same service through their tools (main/lib/agent-toolsets): their jobs carry a source and post their result
 * to the chat from the job runner's «settled» hook.
 */
import { isDemoMode } from "../demo"
import { kv } from "../db/kv"
import { getAssetStore } from "../assets/service"
import { ownerTimeZone } from "../life/turn-context"
import { getRuntime } from "../../runtime"
import { getProviderCredentialService } from "../provider-credentials"
import { createStudioAdapters } from "./adapters"
import { createCustomProviders, type CustomProviders } from "./custom-providers"
import { createStudioCatalogs, type StudioCatalogs } from "./catalog"
import { createStudioEngines, type StudioEnginesLocal } from "./engines/service"
import { createStudioJobs } from "./jobs"
import { createStudioKeys } from "./keys"
import { createStudioLanes } from "./lanes"
import { probeAudio, sniffMime } from "./media"
import { createStudioService, type StudioService } from "./service"
import { createStudioStore } from "./store"

let service: StudioService | null = null
let customProviders: CustomProviders | null = null
/** The server's engine runtime (local models). Null in demo mode: nothing there may start a container. */
let engines: StudioEnginesLocal | null = null
const settledHooks = new Set<(id: string) => void>()

/** Called when a generation reaches an end state in this process. Returns the way to unhook. */
export function onStudioSettled(hook: (id: string) => void): () => void {
  settledHooks.add(hook)
  return () => { settledHooks.delete(hook) }
}

/**
 * The custom providers (shared/studio-custom-providers.ts): data specs agents propose and the owner approves. Agents' tools call
 * `propose`; the router's owner-only procedures do the rest. Keys live in the encrypted secrets and never leave this module's callers.
 */
export function getCustomProviders(): CustomProviders {
  if (customProviders) return customProviders
  const credentials = () => getProviderCredentialService()
  customProviders = createCustomProviders({
    kv: { get: (key) => kv.get(key), set: (key, value) => (value === null ? kv.remove(key) : kv.set(key, value)) },
    keys: {
      get: async (id, slot) => (await credentials().getSecrets()).studioCustom?.[id]?.[slot] ?? null,
      set: (id, slot, value) => credentials().setStudioCustomKey(id, slot, value),
      clear: (id) => credentials().clearStudioCustomKeys(id),
    },
    demo: isDemoMode,
  })
  return customProviders
}

export function getStudio(): StudioService {
  if (service) return service
  const store = createStudioStore()
  // Engines are built first: the local adapter talks through them, and a change of their models empties the catalog cache.
  let catalogs: StudioCatalogs | null = null
  const hfToken = {
    get: async () => (await getProviderCredentialService().getSecrets()).huggingface ?? null,
    set: (token: string) => getProviderCredentialService().setHuggingFaceToken(token),
    clear: () => getProviderCredentialService().setHuggingFaceToken(""),
  }
  engines = isDemoMode() ? null : createStudioEngines({ profileDir: getRuntime().host.paths.data, onChange: () => catalogs?.forget("local-server"), hfToken: hfToken.get })
  // Providers added as data (by agents, approved by the owner, or by the owner): their own registry, adapters and keys.
  const custom = getCustomProviders()
  const adapters = createStudioAdapters({ kv: { get: (key) => kv.get(key), set: (key, value) => (value === null ? kv.remove(key) : kv.set(key, value)) } }, { ...(engines ? { engines } : {}), custom: (provider) => custom.adapter(provider) })
  const keys = createStudioKeys(custom)
  catalogs = createStudioCatalogs({ adapters, keys, custom })
  custom.attach(catalogs)
  const assets = getAssetStore()
  const jobs = createStudioJobs({
    store, adapters, keys, catalogs, assets, probeAudio, lanes: createStudioLanes(), ...(engines ? { engines } : {}),
    onSettled: (id) => { for (const hook of [...settledHooks]) { try { hook(id) } catch { /* a hook never stops the runner */ } } },
  })
  service = createStudioService({ store, adapters, keys, catalogs, jobs, assets, engines, hfToken, custom, probeAudio, sniffMime, timeZone: () => ownerTimeZone() })
  return service
}

/** Demo mode never calls a provider: the section stays empty and no job can start. */
export function startStudio(): void {
  if (isDemoMode()) return
  const studio = getStudio()
  // The engines first: adopt the containers a restart left running and repair any that were tampered with; then every 10 minutes.
  if (engines) {
    void engines.reconcile().catch((error) => console.warn("[studio] engine reconcile failed:", error instanceof Error ? error.message : error))
    engines.startMaintenance()
  }
  studio.start()
  // The agents' side: jobs that ended while the server was down post their result, and later ones post it when they end.
  void import("../agent-toolsets/studio-wiring").then(({ startStudioAgent }) => startStudioAgent()).catch((error) => console.warn("[studio] agent side not started:", error instanceof Error ? error.message : error))
}

export function stopStudio(): void {
  service?.stop()
  engines?.dispose()
  void import("../agent-toolsets/studio-wiring").then(({ stopStudioAgent }) => stopStudioAgent()).catch(() => {})
}
