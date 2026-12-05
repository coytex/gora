import { TRPCError } from "@trpc/server"
import { z } from "zod"
import { router, publicProcedure } from "../index"
import { describeEffective, getModelCatalog, modelChoiceSchema, ModelsConfigConflictError, modelsConfigPatchSchema, readModelsConfig, writeModelsConfig } from "../../models/config"
import { readChatOverride, writeChatOverride } from "../../models/turn-routing"
import type { ModelCatalog, ModelsConfig } from "../../../../shared/model-config"

/** Each purpose's choice, whether it can run, why not and what runs instead (models/config.ts). */
async function effectiveWithUsability(config: ModelsConfig) {
  let catalog: ModelCatalog | null = null
  try { catalog = await getModelCatalog() } catch { catalog = null }
  return describeEffective(config, catalog)
}

/**
 * Model settings shared by desktop and phone — the only source of truth;
 * every hub turn is routed by them on the server (models/turn-routing.ts).
 * `config` (the global default, per-purpose overrides, what each purpose
 * resolves to and whether it can run), `setConfig` (a patch; `baseRevision`
 * guards against another device's save), `catalog`, and a sub-chat's own
 * model (`chatOverride` / `setChatOverride`, «только этот чат»).
 */
export const modelsRouter = router({
  config: publicProcedure.query(async () => {
    const config = readModelsConfig()
    return { config, effective: await effectiveWithUsability(config) }
  }),
  setConfig: publicProcedure.input(modelsConfigPatchSchema).mutation(async ({ input }) => {
    try {
      const config = writeModelsConfig(input)
      return { config, effective: await effectiveWithUsability(config) }
    } catch (error) {
      if (error instanceof ModelsConfigConflictError) throw new TRPCError({ code: "CONFLICT", message: error.message })
      throw error
    }
  }),
  catalog: publicProcedure.input(z.object({ refresh: z.boolean().optional() }).optional()).query(({ input }) => getModelCatalog({ refresh: input?.refresh })),
  /** The sub-chat's own model, or null when it follows the settings. */
  chatOverride: publicProcedure.input(z.object({ subChatId: z.string().max(64) })).query(({ input }) => ({ subChatId: input.subChatId, choice: readChatOverride(input.subChatId) })),
  /** Pick a model for one chat (null: follow the settings again). */
  setChatOverride: publicProcedure.input(z.object({ subChatId: z.string().max(64), choice: modelChoiceSchema.nullable() }))
    .mutation(({ input }) => ({ subChatId: input.subChatId, choice: writeChatOverride(input.subChatId, input.choice) })),
})
