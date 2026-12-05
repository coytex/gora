/** The managed-plugin switch with the real folders and state; the settings router calls it for plugins Gora manages. */
import { ensureSharedSkillsLayout } from "../agent-skills/shared-skills"
import { claudeHomePath } from "../claude-home"
import { setNativePluginEnabled } from "../trpc/routers/claude-settings"
import { getMcpRegistry, getPluginState } from "./singletons"
import { getVariableStore } from "./variables"
import { isExtOwner } from "../../../shared/plugin-ext"
import { extExtras } from "./ext/install-ext"
import { setPluginEnabled, type UnpackPorts } from "./unpack"

export function realUnpackPorts(): UnpackPorts {
  return { skillsDir: () => claudeHomePath("skills"), ensureSkillLayout: ensureSharedSkillsLayout, mcp: getMcpRegistry(), state: getPluginState(), setNative: setNativePluginEnabled, clearVariables: (source) => getVariableStore().clear(source) }
}

/** False when Gora does not manage the plugin (the caller then uses the plain `enabledPlugins` switch). */
export const setManagedPluginEnabled = (source: string, enabled: boolean): Promise<boolean> => setPluginEnabled(realUnpackPorts(), source, enabled, isExtOwner(source) ? extExtras(source.slice("ext:".length)) : undefined)
