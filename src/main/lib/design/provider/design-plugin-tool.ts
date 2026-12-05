/**
 * The agent tool `design_plugin`: generate screens with the design plugin attached to the project (Схема → «Подключить»), without
 * blocking. `generate` returns a generation id at once (the server polls and keeps the result), `status` and `list` read it, `pick`
 * puts a finished direction on the canvas as a board. Present only in a project that has a plugin attached; generating costs the
 * owner credits, so it works only when the owner switched «Агентам можно генерировать» on, 2 directions at most, up to a daily cap.
 */
import { lstatSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { tool as aiTool } from "ai"
import { z } from "zod"
import { providerFileSchema } from "../../../../shared/plugin-ext"
import { ExtError } from "../../gora-plugins/ext/errors"
import { isEnabledFor, resolveChatInfo, type ProjectToolContextLike, type StructureToolDeps } from "../../structure/tool-run"
import { DesignStoreError } from "../store"
import type { DesignRole } from "../tool-definitions"
import { getDesignService, type DesignService } from "./service"

export const DESIGN_PLUGIN_TOOL_NAME = "design_plugin"

// i18n-ignore: agent-facing text
export const DESIGN_PLUGIN_DESCRIPTION = `Generate screens with the design plugin the owner connected to this project (the tool of Схема → Экраны). It never blocks.
- generate {brief, count?: 1|2, device?: "m390"|"web1200", basedOn?: {genId, index}}: starts a generation and returns {genId}. The server keeps polling; the result is ready in 1-3 minutes. Costs the owner credits: use it when the work needs a designed screen, once per screen, not to experiment. basedOn builds the next screen on an earlier direction (the same look).
- status {genId}: the state of each direction (pending | ready | failed).
- list: the generations of this project with the picked boards.
- pick {genId, index, name?, screen?}: puts a ready direction on the canvas as a board (frame with the picture); its HTML stays in .gora/design/refs/<genId>/<index>/index.html: that page is the visual source of truth for building the screen; build from it and do not restyle it.
If it answers that generating is not allowed, tell the owner; do not design the screen yourself instead without saying so.`

export const designPluginShape = {
  action: z.enum(["generate", "status", "list", "pick"]),
  brief: z.string().min(1).max(4000).optional(),
  count: z.number().int().min(1).max(2).optional(),
  device: z.enum(["m390", "web1200"]).optional(),
  basedOn: z.object({ genId: z.string().max(40), index: z.number().int().min(0).max(3) }).optional(),
  genId: z.string().max(40).optional(),
  index: z.number().int().min(0).max(3).optional(),
  name: z.string().max(120).optional(),
  screen: z.string().max(200).optional(),
}

export interface DesignPluginDeps extends StructureToolDeps { service?: DesignService }

/** True when a plugin is attached to the chat's project (a sync read of `provider.json`: tools are listed synchronously). */
export function providerAttachedFor(chatId: string, deps?: DesignPluginDeps): boolean {
  try {
    const info = (deps?.resolveRoot ?? resolveChatInfo)(chatId)
    if (!info || !isEnabledFor(info.projectId, deps)) return false
    const file = join(info.projectPath, ".gora", "design", "provider.json")
    const st = lstatSync(file)
    if (!st.isFile() || st.size > 4096) return false
    return providerFileSchema.safeParse(JSON.parse(readFileSync(file, "utf8"))).success
  } catch { return false }
}

const failure = (error: string): Record<string, unknown> => ({ ok: false, error })

export async function runDesignPluginTool(args: unknown, context: ProjectToolContextLike, role: DesignRole, deps?: DesignPluginDeps): Promise<Record<string, unknown>> {
  void role
  const input = args as z.infer<z.ZodObject<typeof designPluginShape>>
  const info = (deps?.resolveRoot ?? resolveChatInfo)(context.chatId)
  if (!info) return failure("This chat has no project.")
  const root = info.projectPath
  const service = deps?.service ?? getDesignService()
  try {
    switch (input.action) {
      case "generate": {
        if (!input.brief) return failure("generate needs a brief.")
        const started = await service.start({ root, brief: input.brief, count: input.count ?? 1, device: input.device ?? "m390", basedOn: input.basedOn ?? null, by: "agent" })
        return { ok: true, genId: started.genId, state: "pending", note: "Generating. Check status in a minute or two; do not wait in a loop." }
      }
      case "status": {
        if (!input.genId) return failure("status needs a genId.")
        const status = await service.status(root, input.genId)
        return { ok: true, state: status.state, error: status.error, directions: status.directions.map((direction) => ({ index: direction.index, state: direction.state, error: direction.error })) }
      }
      case "list":
        return { ok: true, generations: (await service.list(root)).slice(0, 20) }
      case "pick": {
        if (!input.genId || input.index === undefined) return failure("pick needs genId and index.")
        const picked = await service.pick(root, input.genId, input.index, { ...(input.name ? { name: input.name } : {}), ...(input.screen ? { screen: input.screen } : {}) })
        return { ok: true, boardId: picked.boardId, html: `.gora/design/refs/${input.genId}/${input.index}/index.html` }
      }
    }
  } catch (error) {
    if (error instanceof ExtError) return failure(error.message.replace(/^[a-z_]+: ?/, "") || error.reason)
    if (error instanceof DesignStoreError) return failure(error.message)
    return failure(error instanceof Error ? error.message.slice(0, 300) : "failed")
  }
}

const content = (result: Record<string, unknown>) => ({ content: [{ type: "text" as const, text: JSON.stringify(result, null, 2) }], ...(result.ok === false ? { isError: true } : {}) })
const available = (context: ProjectToolContextLike, role: DesignRole | null, deps?: DesignPluginDeps): role is DesignRole => role !== null && providerAttachedFor(context.chatId, deps)

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function designPluginMcpTools(tool: (...args: any[]) => unknown, context: ProjectToolContextLike, role: DesignRole | null, deps?: DesignPluginDeps): unknown[] {
  if (!available(context, role, deps)) return []
  return [tool(DESIGN_PLUGIN_TOOL_NAME, DESIGN_PLUGIN_DESCRIPTION, designPluginShape, async (args: unknown) => content(await runDesignPluginTool(args, context, role, deps)))]
}

export function designPluginAcpTools(context: ProjectToolContextLike, role: DesignRole | null, deps?: DesignPluginDeps): Record<string, unknown> {
  if (!available(context, role, deps)) return {}
  return { [DESIGN_PLUGIN_TOOL_NAME]: aiTool({ description: DESIGN_PLUGIN_DESCRIPTION, inputSchema: z.object(designPluginShape), execute: async (args: unknown) => content(await runDesignPluginTool(args, context, role, deps)) }) }
}
