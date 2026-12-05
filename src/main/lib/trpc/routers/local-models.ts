import { TRPCError } from "@trpc/server"
import { z } from "zod"
import { RECOMMENDED_MODELS, searchModels } from "../../local-models/catalog"
import { getLocalModelsService } from "../../local-models/service"
import { LocalModelError } from "../../local-models/types"
import { publicProcedure, router } from "../index"

const target = z.enum(["server", "mac"])
const id = z.object({ id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/) })
const repo = z.string().trim().min(3).max(200)

/** A refusal the owner should read (not a crash) goes out as BAD_REQUEST with its message. */
async function guarded<T>(work: () => Promise<T> | T): Promise<T> {
  try {
    return await work()
  } catch (error) {
    if (error instanceof LocalModelError) throw new TRPCError({ code: "BAD_REQUEST", message: error.message, cause: error })
    throw error
  }
}

/**
 * Local models: GGUF models downloaded and run by llama.cpp on a target (the
 * Gora server's agent Docker today). Reads are visible to any device that may
 * open Settings; installing, removing and the rest are owner-only
 * (src/shared/device-role-map.ts).
 */
export const localModelsRouter = router({
  targets: publicProcedure.query(() => guarded(() => getLocalModelsService().targets())),
  resources: publicProcedure.input(z.object({ target })).query(({ input }) => guarded(() => getLocalModelsService().resources(input.target))),
  search: publicProcedure.input(z.object({ query: z.string().trim().max(100) })).query(({ input }) => guarded(() => searchModels(input.query))),
  recommended: publicProcedure.query(() => RECOMMENDED_MODELS),
  repo: publicProcedure.input(z.object({ target, repo, contextSize: z.number().int().min(512).max(1_048_576).optional(), activeParamsB: z.number().positive().max(2000).nullish(), totalParamsB: z.number().positive().max(4000).nullish() }))
    .query(({ input }) => guarded(() => getLocalModelsService().describeRepo(input))),
  list: publicProcedure.input(z.object({ target })).query(({ input }) => guarded(() => getLocalModelsService().list(input.target))),
  installing: publicProcedure.query(() => getLocalModelsService().installing()),
  removalPlan: publicProcedure.input(id).query(({ input }) => guarded(() => getLocalModelsService().removalPlan(input.id))),
  install: publicProcedure.input(z.object({
    target, repo, file: z.string().min(5).max(520),
    contextSize: z.number().int().min(512).max(1_048_576).optional(), threads: z.number().int().min(1).max(128).optional(),
    activeParamsB: z.number().positive().max(2000).nullish(), totalParamsB: z.number().positive().max(4000).nullish(),
  })).mutation(({ input }) => guarded(() => getLocalModelsService().install(input))),
  retry: publicProcedure.input(id).mutation(({ input }) => guarded(async () => { await getLocalModelsService().retry(input.id); return { ok: true as const } })),
  cancel: publicProcedure.input(id).mutation(({ input }) => guarded(() => { getLocalModelsService().cancel(input.id); return { ok: true as const } })),
  start: publicProcedure.input(id).mutation(({ input }) => guarded(async () => { await getLocalModelsService().start(input.id); return { ok: true as const } })),
  stop: publicProcedure.input(id).mutation(({ input }) => guarded(async () => { await getLocalModelsService().stop(input.id); return { ok: true as const } })),
  updateSettings: publicProcedure.input(id.extend({ contextSize: z.number().int().min(512).max(1_048_576).optional(), threads: z.number().int().min(1).max(128).optional() }))
    .mutation(({ input }) => guarded(async () => { await getLocalModelsService().updateSettings(input.id, input); return { ok: true as const } })),
  checkTools: publicProcedure.input(id).mutation(({ input }) => guarded(async () => { await getLocalModelsService().checkTools(input.id); return { ok: true as const } })),
  remove: publicProcedure.input(id).mutation(({ input }) => guarded(() => getLocalModelsService().remove(input.id))),
  removeConnection: publicProcedure.input(z.object({ id: z.string().min(1).max(200) })).mutation(({ input }) => guarded(() => getLocalModelsService().removeConnection(input.id))),
})
