import { observable } from "@trpc/server/observable"
import { z } from "zod"
import { getProviderAvailability } from "../../provider-availability"
import {
  getProviderCredentialService,
  type LegacyProviderSecrets,
  type ProviderCredentialService,
} from "../../provider-credentials"
import {
  clearCursorRuntimeProbeCache,
  probeCursorRuntime,
  type CursorRuntimeProbe,
} from "../../provider-runtime"
import { publicProcedure, router } from "../index"

type CredentialService = Pick<
  ProviderCredentialService,
  | "revision"
  | "subscribe"
  | "setCursorApiKey"
  | "clearCursorApiKey"
  | "setCodexApiKey"
  | "clearCodexApiKey"
  | "setCustomModel"
  | "clearCustomModel"
  | "migrateLegacy"
>

export function createProvidersRouter(options?: {
  credentials?: CredentialService
  status?: typeof getProviderAvailability
  probeCursor?: (
    apiKey: string,
    options?: { bypassCache?: boolean },
  ) => Promise<CursorRuntimeProbe>
}) {
  // Resolve the service on first use, not at import: this router is built at
  // module load, before main/index.ts applies GORA_USER_DATA_DIR, and an eager
  // call pinned the credential file to the default profile.
  const credentials =
    options?.credentials ??
    new Proxy({} as CredentialService, {
      get: (_target, property) => {
        const service = getProviderCredentialService()
        const value = Reflect.get(service, property, service)
        return typeof value === "function" ? value.bind(service) : value
      },
    })
  const resolveStatus = options?.status ?? getProviderAvailability
  const probeCursor = options?.probeCursor ?? probeCursorRuntime

  const statusResponse = () => resolveStatus()

  return router({
    status: publicProcedure.query(statusResponse),

    /** Settings → Провайдеры: one row per connection (status, how, models, what it is used for). */
    list: publicProcedure.query(async () => (await import("../../provider-list")).buildProviderList()),

    onChanged: publicProcedure.subscription(() =>
      observable<{ revision: number }>((emit) => {
        const unsubscribe = credentials.subscribe((revision) => {
          emit.next({ revision })
        })
        return unsubscribe
      }),
    ),

    setCursorApiKey: publicProcedure
      .input(z.object({ apiKey: z.string().min(20).max(8_000) }))
      .mutation(async ({ input }) => {
        const apiKey = input.apiKey.trim()
        // Persist first. A live ACP probe is a runtime check, not a storage
        // gate: packaged apps often cannot see cursor-agent, and a timeout
        // must not wipe a key the user already entered.
        await credentials.setCursorApiKey(apiKey)
        void probeCursor(apiKey, { bypassCache: true }).catch(() => undefined)
        return statusResponse()
      }),

    clearCursorApiKey: publicProcedure.mutation(async () => {
      await credentials.clearCursorApiKey()
      clearCursorRuntimeProbeCache()
      return statusResponse()
    }),

    setCodexApiKey: publicProcedure
      .input(z.object({ apiKey: z.string().min(3).max(8_000) }))
      .mutation(async ({ input }) => {
        await credentials.setCodexApiKey(input.apiKey)
        return statusResponse()
      }),

    clearCodexApiKey: publicProcedure.mutation(async () => {
      await credentials.clearCodexApiKey()
      return statusResponse()
    }),

    setCustomModel: publicProcedure
      .input(
        z.object({
          model: z.string().min(1).max(500),
          baseUrl: z.string().min(1).max(2_000),
          token: z.string().min(1).max(16_000).optional(),
        }),
      )
      .mutation(async ({ input }) => {
        await credentials.setCustomModel(input)
        return statusResponse()
      }),

    clearCustomModel: publicProcedure.mutation(async () => {
      await credentials.clearCustomModel()
      return statusResponse()
    }),

    migrateLegacy: publicProcedure
      .input(
        z.object({
          cursorApiKey: z.string().optional(),
          codexApiKey: z.string().optional(),
          customModel: z
            .object({
              model: z.string().optional(),
              baseUrl: z.string().optional(),
              token: z.string().optional(),
            })
            .optional(),
        }),
      )
      .mutation(async ({ input }) => {
        const migrated = await credentials.migrateLegacy(
          input as LegacyProviderSecrets,
        )
        clearCursorRuntimeProbeCache()
        return { migrated, status: await statusResponse() }
      }),
  })
}

export const providersRouter = createProvidersRouter()
