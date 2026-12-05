/** The process-wide registry and plugin state, kept in Gora's data folder. */
import { homedir } from "node:os"
import { join } from "node:path"
import { getRuntime } from "../../runtime"
import { createMcpRegistry, defaultRegistryPath, type McpRegistry } from "./mcp-registry"
import { createPluginState, defaultStatePath, type PluginState } from "./state"

export function dataDir(): string {
  try { return getRuntime().host.paths.data } catch { return join(homedir(), ".gora") }
}

let registry: McpRegistry | null = null
let state: PluginState | null = null
export const getMcpRegistry = (): McpRegistry => (registry ??= createMcpRegistry(defaultRegistryPath(dataDir())))
export const getPluginState = (): PluginState => (state ??= createPluginState(defaultStatePath(dataDir())))
