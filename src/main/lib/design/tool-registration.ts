/** The one place the `design` tool is built for both transports (Claude MCP and ACP/Codex/API agents) from the same definitions. */
import { tool as aiTool } from "ai"
import { z } from "zod"
import { isEnabledFor, resolveChatInfo, type ProjectToolContextLike } from "../structure/tool-run"
import { runDesignTool, type DesignToolDeps } from "./tool-run"
import { DESIGN_TOOL_NAME, designDescriptionFor, designShapeFor, type DesignRole } from "./tool-definitions"

const content = (result: Record<string, unknown>) => ({
  content: [{ type: "text" as const, text: JSON.stringify(result, null, 2) }],
  ...(result.ok === false ? { isError: true } : {}),
})

/** True when the chat belongs to a project whose structure toggle is on (the `design` tool shares that toggle). */
export function designToolEnabledForChat(chatId: string, deps?: DesignToolDeps): boolean {
  try {
    const info = (deps?.resolveRoot ?? resolveChatInfo)(chatId)
    return !!info && isEnabledFor(info.projectId, deps)
  } catch {
    return false
  }
}

function active(context: ProjectToolContextLike, role: DesignRole | null, deps?: DesignToolDeps): role is DesignRole {
  return role !== null && designToolEnabledForChat(context.chatId, deps)
}

/** Claude Agent SDK tools (`tool` is the SDK's `tool()`); empty when there is no role or the toggle is off. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function designMcpTools(tool: (...args: any[]) => unknown, context: ProjectToolContextLike, role: DesignRole | null, deps?: DesignToolDeps): unknown[] {
  if (!active(context, role, deps)) return []
  const short = deps?.short === true
  return [
    tool(DESIGN_TOOL_NAME, designDescriptionFor(short), designShapeFor(short), async (args: unknown) =>
      content(await runDesignTool(args, context, role, deps))),
  ]
}

/** AI SDK tools for ACP engines, Codex and API agents; empty when there is no role or the toggle is off. */
export function designAcpTools(context: ProjectToolContextLike, role: DesignRole | null, deps?: DesignToolDeps): Record<string, unknown> {
  if (!active(context, role, deps)) return {}
  const short = deps?.short === true
  return {
    [DESIGN_TOOL_NAME]: aiTool({
      description: designDescriptionFor(short),
      inputSchema: z.object(designShapeFor(short)),
      execute: async (args: unknown) => content(await runDesignTool(args, context, role, deps)),
    }),
  }
}
