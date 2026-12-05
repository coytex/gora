import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { isSupportedMatcher } from "./matcher"
import { DEFAULT_HOOK_TIMEOUT_S, HOOK_EVENTS, type HookDef, type HookEvent } from "./types"

const isEvent = (name: string): name is HookEvent => (HOOK_EVENTS as readonly string[]).includes(name)

export interface ParsedHooks {
  defs: HookDef[]
  /** Command hooks of events Gora fires that it cannot run: a matcher outside the regex subset. */
  skipped: number
}

/**
 * Hook definitions of one plugin from a parsed hooks document: `{ "hooks": { Event: [{ matcher, hooks: [{ type, command, timeout }] }] } }`
 * (the event map may also be the document itself). Only `command` hooks are run; prompt and agent hooks, background
 * ones, and events Gora has no moment for, are left out; so is a hook whose matcher is outside the subset Gora can
 * run safely (counted in `skipped`, never silently dead).
 */
export function parseHooksDetailed(json: unknown, plugin: string, root: string): ParsedHooks {
  const holder = json && typeof json === "object" ? (json as Record<string, unknown>) : {}
  const events = holder.hooks && typeof holder.hooks === "object" && !Array.isArray(holder.hooks) ? (holder.hooks as Record<string, unknown>) : holder
  const defs: HookDef[] = []
  let skipped = 0
  for (const [event, groups] of Object.entries(events)) {
    if (!isEvent(event) || !Array.isArray(groups)) continue
    for (const group of groups as Array<{ matcher?: unknown; hooks?: unknown }>) {
      const matcher = typeof group?.matcher === "string" ? group.matcher : ""
      if (!Array.isArray(group?.hooks)) continue
      for (const hook of group.hooks as Array<{ type?: unknown; command?: unknown; timeout?: unknown; if?: unknown; async?: unknown; asyncRewake?: unknown }>) {
        if (hook?.type !== "command" || typeof hook.command !== "string" || !hook.command.trim()) continue
        // A hook that runs in the background and wakes the agent later (`async`, `asyncRewake`) has no moment in Gora's turn: not run.
        if (hook.async === true || hook.asyncRewake === true) continue
        if (!isSupportedMatcher(matcher)) { skipped++; continue }
        const timeout = typeof hook.timeout === "number" && hook.timeout > 0 ? Math.min(hook.timeout, 600) : DEFAULT_HOOK_TIMEOUT_S
        defs.push({ plugin, root, event, matcher, command: hook.command, ...(typeof hook.if === "string" && hook.if.trim() ? { condition: hook.if.trim() } : {}), timeout })
      }
    }
  }
  return { defs, skipped }
}

export const parseHooksConfig = (json: unknown, plugin: string, root: string): HookDef[] => parseHooksDetailed(json, plugin, root).defs

/** The hooks of the plugin installed in `root`: `hooks/hooks.json`, or the manifest's `hooks` (a path, or the hooks inline). */
export async function readPluginHooksDetailed(root: string, plugin: string): Promise<ParsedHooks & { present: boolean }> {
  const json = async (path: string): Promise<unknown> => { try { return JSON.parse(await readFile(path, "utf8")) } catch { return undefined } }
  const file = await json(join(root, "hooks", "hooks.json"))
  const result = parseHooksDetailed(file, plugin, root)
  let present = file !== undefined
  const manifest = (await json(join(root, ".claude-plugin", "plugin.json"))) as { hooks?: unknown } | undefined
  if (manifest?.hooks) {
    present = true
    const more = typeof manifest.hooks === "string" && !manifest.hooks.includes("..") && manifest.hooks.startsWith("./")
      ? parseHooksDetailed(await json(join(root, manifest.hooks)), plugin, root)
      : typeof manifest.hooks === "object" ? parseHooksDetailed(manifest.hooks, plugin, root) : { defs: [], skipped: 0 }
    result.defs.push(...more.defs)
    result.skipped += more.skipped
  }
  return { ...result, present }
}

export async function readPluginHooks(root: string, plugin: string): Promise<HookDef[]> {
  return (await readPluginHooksDetailed(root, plugin)).defs
}
