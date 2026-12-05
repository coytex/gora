/**
 * `design.provider*` and `design.gen*`: «Схема → Экраны» with a connected design plugin (design/provider). Owner-only like every design
 * decision; the pictures and the page come back as data (a PNG data URL, HTML for a sandboxed iframe), the canvas gets a board on pick.
 */
import { TRPCError } from "@trpc/server"
import { z } from "zod"
import { getDesignService } from "../../design/provider/service"
import { DesignStoreError } from "../../design/store"
import { router } from "../index"
import { ownerProcedure, projectId, projectOf } from "./design-shared"
import { extFailure } from "./plugins-ext"

const genId = z.string().regex(/^g[a-z0-9]{8,24}$/)
const direction = z.number().int().min(0).max(3)

async function guarded<T>(task: () => Promise<T>): Promise<T> {
  try { return await task() } catch (error) {
    if (error instanceof DesignStoreError) throw new TRPCError({ code: "BAD_REQUEST", message: error.message })
    return extFailure(error)
  }
}

export const designProviderRouter = router({
  providerList: ownerProcedure.input(z.object({ projectId: projectId.optional() }).strict().optional()).query(({ ctx, input }) =>
    guarded(() => getDesignService().providerList(input?.projectId ? projectOf(ctx, input.projectId).path : null))),

  providerAttach: ownerProcedure.input(z.object({ projectId, pluginId: z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/).nullable() }).strict()).mutation(({ ctx, input }) =>
    guarded(async () => { await getDesignService().attach(projectOf(ctx, input.projectId).path, input.pluginId); return { ok: true as const } })),

  providerSettings: ownerProcedure.input(z.object({ projectId }).strict()).query(({ ctx, input }) =>
    guarded(() => getDesignService().settings(projectOf(ctx, input.projectId).path))),

  providerSetSettings: ownerProcedure.input(z.object({ projectId, agentsMayGenerate: z.boolean(), dailyCap: z.number().int().min(0).max(200) }).strict()).mutation(({ ctx, input }) =>
    guarded(async () => { await getDesignService().setSettings(projectOf(ctx, input.projectId).path, input); return { ok: true as const } })),

  genStart: ownerProcedure.input(z.object({
    projectId, brief: z.string().trim().min(1).max(4000), count: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
    device: z.enum(["m390", "web1200"]), basedOn: z.object({ genId, index: direction }).strict().nullable(),
  }).strict()).mutation(({ ctx, input }) =>
    guarded(() => getDesignService().start({ root: projectOf(ctx, input.projectId).path, brief: input.brief, count: input.count, device: input.device, basedOn: input.basedOn, by: "owner" }))),

  genStatus: ownerProcedure.input(z.object({ projectId, genId }).strict()).query(({ ctx, input }) =>
    guarded(async () => {
      const root = projectOf(ctx, input.projectId).path
      const service = getDesignService()
      return { ...(await service.status(root, input.genId)), credits: await service.credits(root).catch(() => null) }
    })),

  genList: ownerProcedure.input(z.object({ projectId }).strict()).query(({ ctx, input }) =>
    guarded(() => getDesignService().list(projectOf(ctx, input.projectId).path))),

  genHtml: ownerProcedure.input(z.object({ projectId, genId, index: direction }).strict()).query(({ ctx, input }) =>
    guarded(async () => ({ html: await getDesignService().html(projectOf(ctx, input.projectId).path, input.genId, input.index) }))),

  genPick: ownerProcedure.input(z.object({ projectId, genId, index: direction, name: z.string().max(120).optional(), screen: z.string().max(200).optional() }).strict()).mutation(({ ctx, input }) =>
    guarded(() => getDesignService().pick(projectOf(ctx, input.projectId).path, input.genId, input.index, { ...(input.name ? { name: input.name } : {}), ...(input.screen ? { screen: input.screen } : {}) }))),

  genDiscard: ownerProcedure.input(z.object({ projectId, genId }).strict()).mutation(({ ctx, input }) =>
    guarded(async () => { await getDesignService().discard(projectOf(ctx, input.projectId).path, input.genId); return { ok: true as const } })),
})
