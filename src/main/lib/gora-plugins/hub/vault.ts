/**
 * Where the hub keeps what a plugin's server gave it: OAuth client registration and tokens, or an API key the owner typed.
 * Rows of the secrets vault named `plugin::ext:<id>::<name>` (encrypted by the platform keystore, left out of every list
 * the owner or a chat sees, redacted from tool output). The access token, the refresh token, a client secret and an API key
 * are rows of their own so the redactor knows each value as a whole.
 */
import { deletePluginSecret, deletePluginSecrets, pluginSecretNames, setPluginSecret } from "../../secrets/store"
import { resolvePluginSecrets } from "../../secrets/resolve"

export interface HubVault {
  get(source: string, name: string): string | null
  set(source: string, name: string, value: string): void
  delete(source: string, name: string): void
  names(source: string): string[]
  clear(source: string): void
}

export function secretsVault(): HubVault {
  return {
    get: (source, name) => resolvePluginSecrets(source)[name] ?? null,
    set: (source, name, value) => setPluginSecret(source, name, value),
    delete: (source, name) => { deletePluginSecret(source, name) },
    names: (source) => pluginSecretNames(source),
    clear: (source) => { deletePluginSecrets(source) },
  }
}

export function memoryVault(): HubVault & { dump(): Record<string, string> } {
  const rows = new Map<string, string>()
  const key = (source: string, name: string) => `${source}::${name}`
  return {
    get: (source, name) => rows.get(key(source, name)) ?? null,
    set: (source, name, value) => { rows.set(key(source, name), value) },
    delete: (source, name) => { rows.delete(key(source, name)) },
    names: (source) => [...rows.keys()].filter((row) => row.startsWith(`${source}::`)).map((row) => row.slice(source.length + 2)),
    clear: (source) => { for (const row of [...rows.keys()]) if (row.startsWith(`${source}::`)) rows.delete(row) },
    dump: () => Object.fromEntries(rows),
  }
}

let shared: HubVault | null = null
export const getHubVault = (): HubVault => (shared ??= secretsVault())
export const setHubVaultForTests = (vault: HubVault | null): void => { shared = vault }
