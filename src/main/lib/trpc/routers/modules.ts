import { TRPCError } from "@trpc/server"
import { z } from "zod"
import { router, publicProcedure } from "../index"
import { MODULES, moduleIdSchema, modulesConfigPatchSchema } from "../../../../shared/modules"
import { ModulesConfigConflictError, readModulesConfig, writeModulesConfig } from "../../modules/config"

/**
 * The owner's modules and section rail (shared/modules.ts): `config` for every device, `setConfig` to turn
 * modules on or off and to reorder or hide rail sections (`baseRevision` guards against another device's save),
 * `remove` to export a removable module's data to a file, delete it and turn the module off.
 */
export const modulesRouter = router({
  config: publicProcedure.query(() => readModulesConfig()),
  setConfig: publicProcedure.input(modulesConfigPatchSchema).mutation(({ input }) => {
    try {
      return writeModulesConfig(input)
    } catch (error) {
      if (error instanceof ModulesConfigConflictError) throw new TRPCError({ code: "CONFLICT", message: error.message })
      throw error
    }
  }),
  remove: publicProcedure.input(z.object({ id: moduleIdSchema, confirm: z.literal(true) }).strict()).mutation(async ({ input }) => {
    if (!MODULES[input.id].removable) throw new TRPCError({ code: "BAD_REQUEST", message: "This module can only be turned off." })
    const { removeModuleData } = await import("../../modules/remove")
    const result = await removeModuleData(input.id)
    const config = writeModulesConfig({ modules: { [input.id]: "off" } })
    return { ...result, config }
  }),
})
