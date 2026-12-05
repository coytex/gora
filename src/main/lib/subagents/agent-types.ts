/**
 * The owner's own subagent types (agent definition files of the user, the
 * project and the enabled plugins) for every engine's Task tool: the catalog
 * lists them, and a Task that names one gets the definition's instructions as
 * the child's brief, whichever engine the child runs on (Claude also loads them
 * natively as its own subagents). The three built-ins keep their own handling.
 */
import { discoverInstalledPlugins, getPluginComponentPaths } from "../plugins"
import { getEnabledPlugins } from "../trpc/routers/claude-settings"
import { BUILTIN_SUBAGENTS, loadAgent, projectAgentDirs, scanAgentsDirectory, userAgentDirs, type FileAgent } from "../trpc/routers/agent-utils"

const BUILTIN = new Set(BUILTIN_SUBAGENTS.map((agent) => agent.name))

export interface ConfiguredAgentType {
  name: string
  description: string
  source: FileAgent["source"]
  plugin?: string
  /** What the definition file asks for, so the agent that picks an engine knows (frontmatter `model`, `tools`, `readonly`). */
  model?: string
  tools?: string[]
  readonly?: boolean
}

/** Project, user and enabled-plugin agent definitions, the first of a name winning (project, user, plugin). */
export async function configuredAgentTypes(cwd?: string | null): Promise<ConfiguredAgentType[]> {
  const [enabled, installed] = await Promise.all([getEnabledPlugins(), discoverInstalledPlugins()])
  const scans: Array<Promise<FileAgent[]>> = [
    ...(cwd ? projectAgentDirs(cwd).map(({ dir }) => scanAgentsDirectory(dir, "project", cwd)) : []),
    ...userAgentDirs().map(({ dir }) => scanAgentsDirectory(dir, "user")),
    ...installed.filter((plugin) => enabled.includes(plugin.source)).map(async (plugin) => (await scanAgentsDirectory(getPluginComponentPaths(plugin).agents, "plugin")).map((agent) => ({ ...agent, pluginName: plugin.source }))),
  ]
  const byName = new Map<string, ConfiguredAgentType>()
  for (const agent of (await Promise.all(scans)).flat()) {
    if (BUILTIN.has(agent.name) || byName.has(agent.name)) continue
    byName.set(agent.name, {
      name: agent.name, description: agent.description, source: agent.source, ...(agent.pluginName ? { plugin: agent.pluginName } : {}),
      ...(agent.model ? { model: agent.model } : {}), ...(agent.tools?.length ? { tools: agent.tools } : {}), ...(agent.readonly ? { readonly: true } : {}),
    })
  }
  return [...byName.values()]
}

/** The definition's prompt for a configured agent type (null for a built-in or an unknown name). */
export async function agentInstructions(name: string, cwd?: string | null): Promise<string | null> {
  if (BUILTIN.has(name)) return null
  return (await loadAgent(name, cwd ?? undefined))?.prompt ?? null
}

export interface AgentDefinition {
  name: string
  prompt: string
  tools?: string[]
  disallowedTools?: string[]
  /** `haiku`, `sonnet`, `opus` or `inherit`: a soft preference of the definition. */
  model?: string
  readonly: boolean
}

/** The full definition of a subagent type, built-ins (explore, bash, browser) included; null for an unknown name. */
export async function agentDefinition(name: string, cwd?: string | null): Promise<AgentDefinition | null> {
  const agent = await loadAgent(name, cwd ?? undefined)
  if (!agent) return null
  return {
    name: agent.name, prompt: agent.prompt,
    ...(agent.tools?.length ? { tools: agent.tools } : {}),
    ...(agent.disallowedTools?.length ? { disallowedTools: agent.disallowedTools } : {}),
    ...(agent.model ? { model: String(agent.model) } : {}),
    readonly: agent.readonly === true,
  }
}

/** The child's brief for a definition: its instructions and, because every engine has its own tool names, its limits in words. */
export function agentBrief(definition: AgentDefinition): string {
  // i18n-ignore: instructions for the model
  const rules = [
    definition.tools?.length ? `Use only these tools: ${definition.tools.join(", ")}.` : "",
    definition.disallowedTools?.length ? `Never use these tools: ${definition.disallowedTools.join(", ")}.` : "",
    definition.readonly ? "You are read-only: do not create, edit or delete files and do not run commands that change state." : "",
  ].filter(Boolean)
  return rules.length ? `${definition.prompt}\n\n${rules.join("\n")}` : definition.prompt
}
