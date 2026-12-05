/**
 * Plugin variables: the settings a plugin's MCP servers need (an API token, a region), given by the owner, kept in the
 * secrets vault under the plugin's own name (never in a file, never shown again, never offered to agents), and put into
 * the server's configuration only when it starts. A server whose variables are not all set stays off; the owner is told
 * which are missing.
 */
import { pluginSecretNames, setPluginSecret, deletePluginSecret, deletePluginSecrets } from "../secrets/store"
import { resolvePluginSecrets } from "../secrets/resolve"
import type { GoraMcpServer } from "./mcp-registry"
import { VARIABLE_NAME } from "./parts"

export { VARIABLE_NAME }

export interface PluginVariableStore {
  /** The names that have a value (never the values). */
  names(source: string): string[]
  /** Name -> value, for starting a server. */
  values(source: string): Record<string, string>
  set(source: string, name: string, value: string): void
  /** Removes one variable's value. */
  remove(source: string, name: string): void
  /** Removes every value of the plugin. */
  clear(source: string): void
}

export function defaultVariableStore(): PluginVariableStore {
  return {
    names: pluginSecretNames,
    values: resolvePluginSecrets,
    set: (source, name, value) => { if (!VARIABLE_NAME.test(name)) throw new Error("BAD_NAME"); setPluginSecret(source, name, value) },
    remove: (source, name) => { deletePluginSecret(source, name) },
    clear: (source) => { deletePluginSecrets(source) },
  }
}

/** `${NAME}` and `${NAME:-default}` replaced from `values`; nothing else is read: no environment, no other file. */
export function expandTemplate(text: string, values: Readonly<Record<string, string>>): string {
  return text.replace(/\$\{([^}]*)\}/g, (whole, inner: string) => {
    const [name = "", ...rest] = inner.split(":-")
    if (!VARIABLE_NAME.test(name)) return whole
    if (Object.prototype.hasOwnProperty.call(values, name)) return values[name]!
    return rest.length ? rest.join(":-") : whole
  })
}

export interface ExpandedServer { server: GoraMcpServer; missing: string[] }

/** The server with its variables filled from the plugin's own values, and the required ones that have none. */
export function expandServer(server: GoraMcpServer, values: Readonly<Record<string, string>>): ExpandedServer {
  const missing = (server.variables ?? []).filter((name) => !Object.prototype.hasOwnProperty.call(values, name))
  const map = (record?: Record<string, string>) => (record ? Object.fromEntries(Object.entries(record).map(([key, value]) => [key, expandTemplate(value, values)])) : undefined)
  return {
    missing,
    server: {
      ...server,
      ...(server.url ? { url: expandTemplate(server.url, values) } : {}),
      ...(server.args ? { args: server.args.map((arg) => expandTemplate(arg, values)) } : {}),
      ...(server.env ? { env: map(server.env) } : {}),
      ...(server.headers ? { headers: map(server.headers) } : {}),
    },
  }
}

let shared: PluginVariableStore | null = null
/** The process-wide store (the vault); tests replace it. */
export function getVariableStore(): PluginVariableStore {
  return (shared ??= defaultVariableStore())
}
export function setVariableStoreForTests(store: PluginVariableStore | null): void {
  shared = store
}
