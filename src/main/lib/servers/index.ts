import * as registry from "./registry"
import { secretsApi } from "./secrets"
import type { ServerScopeApi, ServersBackend } from "./types"

export * from "./types"
export { ServerRegistryError } from "./registry"

let backend: ServersBackend | null = null

/** Workstream B calls this once at startup (domain runtime) with the real ssh pool + keygen/known-hosts. Tests inject fakes. */
export function registerServersBackend(next: ServersBackend | null): void {
  backend = next
}
export function getServersBackend(): ServersBackend | null {
  return backend
}

export interface ServersService extends ServerScopeApi {
  registry: typeof registry
  secrets: typeof secretsApi
  backend(): ServersBackend | null
}

/** Facade used by the router and the agent tools. */
export function getServersService(): ServersService {
  return {
    registry,
    secrets: secretsApi,
    backend: getServersBackend,
    attachedServers: registry.attachedServers,
    resolveAttached: registry.resolveAttached,
  }
}
