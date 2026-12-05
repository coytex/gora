/** The hooks of the plugins that are on, from the plugins Gora manages. */
import { getEnabledPlugins } from "../../trpc/routers/claude-settings"
import { getPluginState } from "../singletons"
import { readPluginHooks } from "./config"
import type { HookDef } from "./types"

export async function loadEnabledHooks(): Promise<HookDef[]> {
  const [state, enabled] = await Promise.all([getPluginState().list(), getEnabledPlugins()])
  const defs = await Promise.all(Object.entries(state).filter(([source, plugin]) => plugin.enabled && enabled.includes(source)).map(([source, plugin]) => readPluginHooks(plugin.installPath, source)))
  return defs.flat()
}
