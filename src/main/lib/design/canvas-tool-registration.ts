/** The one place the `canvas` tool is built for both transports (Claude MCP and ACP/Codex/API agents) from the same definitions. */
import { readFile } from "node:fs/promises"
import { tool as aiTool } from "ai"
import { z } from "zod"
import type { ProjectToolContextLike } from "../structure/tool-run"
import { CANVAS_TOOL_NAME, canvasDescriptionFor, canvasShapeFor } from "./canvas-tool-definitions"
import { runCanvasTool, type CanvasToolDeps } from "./canvas-tool-run"
import { designToolEnabledForChat } from "./tool-registration"
import type { DesignRole } from "./tool-definitions"
import { designPluginAcpTools, designPluginMcpTools } from "./provider/design-plugin-tool"

const MAX_IMAGE = 1_500_000

/** The JSON answer as text; for MCP the picture of a `shot` rides along as an image block, so a model with eyes sees it at once. */
async function mcpContent(result: Record<string, unknown>) {
  const blocks: Array<{ type: "text"; text: string } | { type: "image"; data: string; mimeType: string }> = [{ type: "text", text: JSON.stringify(result, null, 2) }]
  const shots = (result.shots ?? []) as Array<{ path?: string }>
  for (const s of shots.slice(0, 2)) {
    if (!s.path) continue
    try {
      const bytes = await readFile(s.path)
      if (bytes.length <= MAX_IMAGE) blocks.push({ type: "image", data: bytes.toString("base64"), mimeType: "image/png" })
    } catch { /* the path is still in the answer */ }
  }
  return { content: blocks, ...(result.ok === false ? { isError: true } : {}) }
}
const textContent = (result: Record<string, unknown>) => ({ content: [{ type: "text" as const, text: JSON.stringify(result, null, 2) }], ...(result.ok === false ? { isError: true } : {}) })

function active(context: ProjectToolContextLike, role: DesignRole | null, deps?: CanvasToolDeps): role is DesignRole {
  return role !== null && designToolEnabledForChat(context.chatId, deps)
}

/** Claude Agent SDK tools (`tool` is the SDK's `tool()`); empty when there is no role or the toggle is off. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function canvasMcpTools(tool: (...args: any[]) => unknown, context: ProjectToolContextLike, role: DesignRole | null, deps?: CanvasToolDeps): unknown[] {
  if (!active(context, role, deps)) return []
  const lite = deps?.short === true
  // The design plugin's tool rides with the canvas: it exists only where a plugin is attached to the project.
  return [tool(CANVAS_TOOL_NAME, canvasDescriptionFor(lite), canvasShapeFor(lite), async (args: unknown) => mcpContent(await runCanvasTool(args, context, role, deps))), ...designPluginMcpTools(tool, context, role, deps)]
}

/** AI SDK tools for ACP engines, Codex and API agents; empty when there is no role or the toggle is off. */
export function canvasAcpTools(context: ProjectToolContextLike, role: DesignRole | null, deps?: CanvasToolDeps): Record<string, unknown> {
  if (!active(context, role, deps)) return {}
  const lite = deps?.short === true
  return {
    [CANVAS_TOOL_NAME]: aiTool({
      description: canvasDescriptionFor(lite),
      inputSchema: z.object(canvasShapeFor(lite)),
      execute: async (args: unknown) => textContent(await runCanvasTool(args, context, role, deps)),
    }),
    ...designPluginAcpTools(context, role, deps),
  }
}
