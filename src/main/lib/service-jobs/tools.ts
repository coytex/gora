/**
 * The project tools a service-job helper gets on top of a Task child's own tools. A feature that wants its tools
 * available to its jobs adds a provider to `PROVIDERS` (one line); the mechanism never names a feature. A helper of
 * a job has the flag `serviceJob` on its managed parent; every other child gets nothing from here.
 */
import { designServiceJobTools } from "../design/service-job-tools"
import { structureServiceJobTools } from "../structure/service-job-tools"

export interface ServiceJobToolParent {
  runId: string
  subChatId: string
  chatId: string
  serviceJob?: true
}

export interface ServiceJobToolProvider {
  /** Claude Agent SDK tools (`tool` is the SDK's `tool()`). */
  mcp(tool: (...args: any[]) => unknown, context: { chatId: string; subChatId: string; runId: string }): unknown[]
  /** AI SDK tools for ACP engines, Codex and API agents. */
  acp(context: { chatId: string; subChatId: string; runId: string }): Record<string, unknown>
  /** A section for the helper's system prompt where the engine does not add it itself (API agents). */
  guide?(cwd: string): Promise<string>
}

const PROVIDERS: ServiceJobToolProvider[] = [structureServiceJobTools, designServiceJobTools]

export function serviceJobMcpTools(tool: (...args: any[]) => unknown, parent: ServiceJobToolParent): unknown[] {
  return parent.serviceJob ? PROVIDERS.flatMap((provider) => provider.mcp(tool, parent)) : []
}

export function serviceJobAcpTools(parent: ServiceJobToolParent | undefined): Record<string, any> {
  if (!parent?.serviceJob) return {}
  return Object.assign({}, ...PROVIDERS.map((provider) => provider.acp(parent)))
}

export async function serviceJobGuide(parent: ServiceJobToolParent | undefined, cwd: string): Promise<string> {
  if (!parent?.serviceJob) return ""
  return (await Promise.all(PROVIDERS.map((provider) => provider.guide?.(cwd) ?? ""))).filter(Boolean).join("\n\n")
}
