/**
 * `studio.*`: «Студия», the owner generating images, videos, sound and transcripts himself (contract: src/shared/studio.ts, server: src/main/lib/studio).
 * Every procedure is the owner's: an agent token gets nothing (no agent scope names a studio procedure), and the device role
 * map keeps the writes with the owner's own devices. Provider keys never leave the server: the renderer sees only
 * `StudioProviderStatus`. A failure reaches the client as a TRPCError whose `data.reason` is the `StudioErrorCode`.
 */
import { TRPCError } from "@trpc/server"
import { stat } from "node:fs/promises"
import { getAssetStore } from "../../assets/service"
import { STUDIO_AUDIO_INPUT_KIND, STUDIO_OWNER } from "../../assets/ids"
import { z } from "zod"
import {
  studioCustomAddInput, studioCustomAnswerInput, studioCustomEnabledInput, studioCustomIdInput, studioCustomKeyInput, studioCustomSpecInput, studioCustomTestInput, studioCustomUpdateInput,
} from "../../../../shared/studio-custom-providers"
import { studioAddAudioInputInput, studioAddInputInput, studioGenerateInput, studioKindSchema, studioListInput, studioProviderSchema, type StudioErrorCode } from "../../../../shared/studio"
import { engineHfInspectInput, engineHfInstallInput, engineHfTokenInput, engineIdInput, engineLimitsInput, engineModelInput, engineRemoveInput } from "../../../../shared/studio-engines"
import { tm } from "../../i18n"
import { StudioFailure } from "../../studio/errors"
import { getCustomProviders, getStudio } from "../../studio"
import { AgentRequestError } from "../../studio/agent"
import { ProcedureErrorData, publicProcedure, router, splitProcedure } from "../index"

const id = z.string().min(1).max(100)
const provider = z.object({ provider: studioProviderSchema }).strict()

/** The owner's devices only: an agent token (the Hub's own tools included) cannot reach Студия. */
const owner = publicProcedure.use(({ ctx, next }) => {
  if (ctx.identity.kind === "agent") throw new TRPCError({ code: "FORBIDDEN", message: tm("srvConnection.projects.ownerOnly") })
  // A custom role with settings access is still not the owner: prompts, history and spend are the owner's.
  if (ctx.deviceRoleValue && ctx.deviceRoleValue.preset !== "owner") throw new TRPCError({ code: "FORBIDDEN", message: tm("srvConnection.projects.ownerOnly") })
  return next()
})

const TRPC_CODE: Record<StudioErrorCode, TRPCError["code"]> = {
  "no-key": "PRECONDITION_FAILED", unauthorized: "PRECONDITION_FAILED", "insufficient-credits": "PRECONDITION_FAILED", moderation: "PRECONDITION_FAILED",
  "bad-request": "BAD_REQUEST", unsupported: "BAD_REQUEST", "too-large": "BAD_REQUEST", "download-failed": "BAD_REQUEST", canceled: "BAD_REQUEST", interrupted: "BAD_REQUEST",
  "rate-limited": "TOO_MANY_REQUESTS", timeout: "TIMEOUT", unreachable: "INTERNAL_SERVER_ERROR", "provider-error": "INTERNAL_SERVER_ERROR", internal: "INTERNAL_SERVER_ERROR",
  "engine-not-installed": "PRECONDITION_FAILED", "engine-starting": "PRECONDITION_FAILED", "engine-offline": "PRECONDITION_FAILED",
  "engine-unavailable": "SERVICE_UNAVAILABLE", "engine-out-of-memory": "SERVICE_UNAVAILABLE",
  "unsupported-media": "BAD_REQUEST", "input-too-long": "BAD_REQUEST",
  "interrupted-local": "INTERNAL_SERVER_ERROR", "speech-join-failed": "INTERNAL_SERVER_ERROR", "engine-start-failed": "SERVICE_UNAVAILABLE",
  "voice-required": "BAD_REQUEST", "format-unsupported": "BAD_REQUEST", "speed-unsupported": "BAD_REQUEST", "instructions-unsupported": "BAD_REQUEST", "speech-convert-failed": "INTERNAL_SERVER_ERROR",
}

/** Studio's own failures keep their code for the client; anything else is a plain internal error. */
async function guarded<T>(run: () => Promise<T> | T): Promise<T> {
  try {
    return await run()
  } catch (error) {
    if (error instanceof StudioFailure) {
      throw new TRPCError({ code: TRPC_CODE[error.code], message: error.message, cause: new ProcedureErrorData({ reason: error.code }) })
    }
    throw error
  }
}

/** The owner's answer to an agent's request: its refusals keep a reason for the card (`data.reason`). */
async function agentRequests() {
  return (await import("../../agent-toolsets/studio-wiring")).getStudioAgent()
}

function asRequestError(error: unknown): never {
  if (error instanceof AgentRequestError) {
    const code = error.code === "not-found" ? "NOT_FOUND" : error.code === "start-failed" ? "BAD_REQUEST" : "PRECONDITION_FAILED"
    throw new TRPCError({ code, message: error.message, cause: new ProcedureErrorData({ reason: error.code }) })
  }
  throw error
}

const notFound = () => new TRPCError({ code: "NOT_FOUND", message: "Generation not found" })

export const studioRouter = router({
  providers: owner.query(() => getStudio().providers()),

  /** Tests the key against the provider; saves it only when it works. */
  setKey: owner.input(z.object({ provider: studioProviderSchema, key: z.string().trim().min(8).max(500) }).strict())
    .mutation(({ input }) => guarded(() => getStudio().setKey(input.provider, input.key))),

  clearKey: owner.input(provider).mutation(({ input }) => getStudio().clearKey(input.provider)),

  testKey: owner.input(provider).mutation(({ input }) => getStudio().testKey(input.provider)),

  catalog: owner.input(z.object({ kind: studioKindSchema, refresh: z.boolean().optional() }).strict())
    .query(({ input }) => getStudio().catalog(input.kind, input.refresh)),

  addInput: owner.input(studioAddInputInput).mutation(({ input }) => guarded(() => getStudio().addInput(input))),

  generate: owner.input(studioGenerateInput).mutation(({ input }) => guarded(() => getStudio().generate(input))),

  list: owner.input(studioListInput).query(({ input }) => getStudio().list(input)),

  get: owner.input(z.object({ id }).strict()).query(({ input }) => getStudio().get(input.id)),

  cancel: owner.input(z.object({ id }).strict()).mutation(async ({ input }) => {
    const cancelled = await getStudio().cancel(input.id)
    if (!cancelled) throw notFound()
    return cancelled
  }),

  remove: owner.input(z.object({ id }).strict()).mutation(async ({ input }) => {
    await getStudio().remove(input.id)
    return { ok: true as const }
  }),

  setFavorite: owner.input(z.object({ id, favorite: z.boolean() }).strict()).mutation(({ input }) => {
    const updated = getStudio().setFavorite(input.id, input.favorite)
    if (!updated) throw notFound()
    return updated
  }),

  spend: owner.query(() => getStudio().spend()),

  /**
   * An audio or video file the owner uploaded through `/uploads` (kind `studio-input-audio`, ownerType `studio`), checked and
   * measured for a transcript. The bytes never travel through tRPC.
   */
  addAudioInput: owner.input(studioAddAudioInputInput).mutation(({ input }) => guarded(() => getStudio().addAudioInput(input.assetId))),

  /**
   * Desktop split: the file at `localPath` on the Mac goes to the server through /uploads (src/main/server-connection/split/studio.ts).
   * Here, where Studio runs on the same machine, the file is simply copied into the asset store.
   */
  uploadAudioInput: splitProcedure.use(({ ctx, next }) => {
    if (ctx.identity.kind === "agent") throw new TRPCError({ code: "FORBIDDEN", message: tm("srvConnection.projects.ownerOnly") })
    return next()
  }).input(z.object({ localPath: z.string().min(1).max(4096) })).mutation(async ({ input }) => {
    const info = await stat(input.localPath).catch(() => null)
    if (!info?.isFile()) throw new TRPCError({ code: "BAD_REQUEST", message: "The file was not found" })
    if (info.size > 200 * 1024 * 1024) throw new TRPCError({ code: "BAD_REQUEST", message: "The file is larger than 200 MB" })
    const record = await getAssetStore().createFromFile({ kind: STUDIO_AUDIO_INPUT_KIND, ownerType: STUDIO_OWNER, ownerId: STUDIO_OWNER, sourcePath: input.localPath })
    return { assetId: record.id }
  }),

  /** The local engines of this machine with their state, usage and what the host can still take. Refused in demo mode. */
  engines: owner.query(() => guarded(() => getStudio().engines())),
  engineInstall: owner.input(engineIdInput).mutation(({ input }) => guarded(() => getStudio().engineInstall(input.engineId))),
  engineCancelInstall: owner.input(engineIdInput).mutation(({ input }) => guarded(() => getStudio().engineCancelInstall(input.engineId))),
  engineRemove: owner.input(engineRemoveInput).mutation(({ input }) => guarded(() => getStudio().engineRemove(input.engineId, input.removeImage))),
  engineInstallModel: owner.input(engineModelInput).mutation(({ input }) => guarded(() => getStudio().engineInstallModel(input.engineId, input.modelId))),
  engineRemoveModel: owner.input(engineModelInput).mutation(({ input }) => guarded(() => getStudio().engineRemoveModel(input.engineId, input.modelId))),
  engineStart: owner.input(engineIdInput).mutation(({ input }) => guarded(() => getStudio().engineStart(input.engineId))),
  engineStop: owner.input(engineIdInput).mutation(({ input }) => guarded(() => getStudio().engineStop(input.engineId))),
  engineSetLimits: owner.input(engineLimitsInput).mutation(({ input }) => guarded(() => getStudio().engineSetLimits(input))),

  /** Add a model from a Hugging Face link: the preview (nothing downloads), the checks for the chosen files, the install, and the token for gated repositories. */
  engineHfInspect: owner.input(engineHfInspectInput).query(({ input }) => guarded(() => getStudio().engineHfInspect(input))),
  engineHfPlan: owner.input(engineHfInstallInput).query(({ input }) => guarded(() => getStudio().engineHfPlan(input))),
  engineHfInstall: owner.input(engineHfInstallInput).mutation(({ input }) => guarded(() => getStudio().engineHfInstall(input))),
  engineHfTokenStatus: owner.query(() => guarded(() => getStudio().engineHfTokenStatus())),
  engineHfTokenSet: owner.input(engineHfTokenInput).mutation(({ input }) => guarded(() => getStudio().engineHfTokenSet(input.token))),
  engineHfTokenClear: owner.mutation(() => guarded(() => getStudio().engineHfTokenClear())),

  /**
   * Custom providers (added as data by agents, or by the owner): the list, one with its pending approval, and the owner's answers.
   * Keys are written here and never read back: a view carries only "set" and the last four characters.
   */
  customProviders: owner.query(() => guarded(() => getCustomProviders().list())),
  customProvider: owner.input(studioCustomIdInput).query(({ input }) => guarded(() => getCustomProviders().detail(input.id))),
  customProviderValidate: owner.input(studioCustomSpecInput).query(({ input }) => guarded(() => getCustomProviders().validate(input.spec))),
  customProviderAdd: owner.input(studioCustomAddInput)
    .mutation(({ input }) => guarded(() => getCustomProviders().add(input.spec, input.confirmPrices ? { confirmPrices: true } : {}))),
  customProviderUpdate: owner.input(studioCustomUpdateInput)
    .mutation(({ input }) => guarded(() => getCustomProviders().update(input.id, input.spec, input.confirmPrices ? { confirmPrices: true } : {}))),
  customProviderApprove: owner.input(studioCustomAnswerInput).mutation(({ input }) => guarded(() => getCustomProviders().approve(input.id, input.version))),
  customProviderDecline: owner.input(studioCustomAnswerInput).mutation(({ input }) => guarded(async () => { await getCustomProviders().decline(input.id, input.version); return { ok: true as const } })),
  customProviderRemove: owner.input(studioCustomIdInput).mutation(({ input }) => guarded(async () => { await getCustomProviders().remove(input.id); return { ok: true as const } })),
  customProviderSetKey: owner.input(studioCustomKeyInput).mutation(({ input }) => guarded(() => getCustomProviders().setKey(input.id, input.key))),
  customProviderClearKey: owner.input(studioCustomIdInput).mutation(({ input }) => guarded(() => getCustomProviders().clearKey(input.id))),
  customProviderConfirmPrices: owner.input(studioCustomIdInput).mutation(({ input }) => guarded(() => getCustomProviders().confirmPrices(input.id))),
  customProviderSetEnabled: owner.input(studioCustomEnabledInput).mutation(({ input }) => guarded(() => getCustomProviders().setEnabled(input.id, input.enabled))),
  customProviderTest: owner.input(studioCustomTestInput)
    .mutation(({ input }) => guarded(() => getCustomProviders().test(input.id, { ...(input.operation ? { operation: input.operation } : {}), ...(input.model ? { model: input.model } : {}) }))),

  /** The approval card of an agent's paid request (a query the card polls while it waits). */
  agentRequest: owner.input(z.object({ id }).strict()).query(async ({ input }) => (await agentRequests()).request(input.id)),

  /** «Разрешить»: re-checks the monthly limit, starts the job on the owner's behalf; the result is posted into the chat. */
  approveAgentRequest: owner.input(z.object({ id }).strict()).mutation(async ({ input }) => {
    const agent = await agentRequests()
    try { return await agent.approve(input.id) } catch (error) { return asRequestError(error) }
  }),

  declineAgentRequest: owner.input(z.object({ id }).strict()).mutation(async ({ input }) => {
    const agent = await agentRequests()
    try { return agent.decline(input.id) } catch (error) { return asRequestError(error) }
  }),
})
