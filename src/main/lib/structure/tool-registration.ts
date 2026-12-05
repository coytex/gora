/** The one place the `structure` tool is built for both transports (Claude MCP and ACP/Codex) from the same definitions. */
import { tool as aiTool } from "ai"
import { z } from "zod"
import { isEnabledFor, resolveChatInfo, runStructureTool, type ProjectToolContextLike, type StructureToolDeps } from "./tool-run"
import { STRUCTURE_TOOL_DESCRIPTION, STRUCTURE_TOOL_NAME, structureToolShape, type StructureRole } from "./tool-definitions"

const content = (result: Record<string, unknown>) => ({
  content: [{ type: "text" as const, text: JSON.stringify(result, null, 2) }],
  ...(result.ok === false ? { isError: true } : {}),
})

/** True when the chat belongs to a project whose structure toggle is on. */
export function structureToolEnabledForChat(chatId: string, deps?: StructureToolDeps): boolean {
  try {
    const info = (deps?.resolveRoot ?? resolveChatInfo)(chatId)
    return !!info && isEnabledFor(info.projectId, deps)
  } catch {
    return false
  }
}

function active(context: ProjectToolContextLike, role: StructureRole | null, deps?: StructureToolDeps): role is StructureRole {
  return role !== null && structureToolEnabledForChat(context.chatId, deps)
}

/** Claude Agent SDK tools (`tool` is the SDK's `tool()`); empty when there is no role or the toggle is off. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function structureMcpTools(tool: (...args: any[]) => unknown, context: ProjectToolContextLike, role: StructureRole | null, deps?: StructureToolDeps): unknown[] {
  if (!active(context, role, deps)) return []
  return [
    tool(STRUCTURE_TOOL_NAME, STRUCTURE_TOOL_DESCRIPTION, structureToolShape, async (args: unknown) =>
      content(await runStructureTool(args, context, role, deps))),
  ]
}

/** AI SDK tools for ACP engines and Codex; empty when there is no role or the toggle is off. */
export function structureAcpTools(context: ProjectToolContextLike, role: StructureRole | null, deps?: StructureToolDeps): Record<string, unknown> {
  if (!active(context, role, deps)) return {}
  return {
    [STRUCTURE_TOOL_NAME]: aiTool({
      description: STRUCTURE_TOOL_DESCRIPTION,
      inputSchema: z.object(structureToolShape),
      execute: async (args: unknown) => content(await runStructureTool(args, context, role, deps)),
    }),
  }
}
