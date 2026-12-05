import { TRPCError } from "@trpc/server"
import { z } from "zod"
import { openAICompatibleIdSchema, openAICompatibleSaveSchema, openAICompatibleTestSchema } from "../../../../shared/openai-compatible"
import { getProviderPreset, presetForBaseUrl } from "../../../../shared/provider-presets"
import { getProviderCredentialService } from "../../provider-credentials"
import {
  discoverOpenAICompatibleModels,
  getOpenAICompatibleProvider,
  testOpenAICompatibleEndpoint,
  publicOpenAICompatibleProvider,
} from "../../openai-compatible/config"
import { publicProcedure, router } from "../index"

const providerInput = z.object({ id: openAICompatibleIdSchema })

/** The model Claude Code asks for when the owner names none (the slot needs one). */
export const CLAUDE_CODE_DEFAULT_MODEL = "claude-sonnet-4-6"
const sameUrl = (a: string | null | undefined, b: string | null | undefined) => (a ?? "").replace(/\/+$/, "").toLowerCase() === (b ?? "").replace(/\/+$/, "").toLowerCase()

export const openaiCompatibleRouter = router({
  list: publicProcedure.query(async () => {
    const secrets = await getProviderCredentialService().getSecrets()
    return (secrets.openaiCompatible ?? []).map(publicOpenAICompatibleProvider)
  }),
  save: publicProcedure.input(openAICompatibleSaveSchema).mutation(async ({ input }) => {
    const provider = await getProviderCredentialService().saveOpenAICompatibleProvider(input)
    return publicOpenAICompatibleProvider(provider)
  }),
  remove: publicProcedure.input(providerInput).mutation(async ({ input }) => {
    await getProviderCredentialService().removeOpenAICompatibleProvider(input.id)
    return { success: true as const }
  }),
  /** «Проверить»: lists the endpoint's models without saving; with `id` and no key typed the stored key of the same server is used. */
  test: publicProcedure.input(openAICompatibleTestSchema).mutation(async ({ input }) => {
    const stored = input.id ? await getOpenAICompatibleProvider(input.id, { allowDisabled: true }).catch(() => null) : null
    return testOpenAICompatibleEndpoint(input, { stored })
  }),
  /**
   * «Использовать для Claude Code»: the preset's Anthropic endpoint and this
   * provider's stored key go into the Claude Code endpoint slot (customModel),
   * replacing whatever was there; off clears the slot only if it still points here.
   * The key never leaves the main process.
   */
  setClaudeCode: publicProcedure.input(z.object({ id: openAICompatibleIdSchema, enabled: z.boolean(), model: z.string().trim().max(500).optional() })).mutation(async ({ input, ctx }) => {
    if (ctx.identity.kind === "internal") throw new TRPCError({ code: "FORBIDDEN", message: "Only the owner's Settings action may change the Claude Code endpoint." })
    const provider = await getOpenAICompatibleProvider(input.id, { allowDisabled: true })
    const preset = getProviderPreset(provider.presetId) ?? presetForBaseUrl(provider.baseUrl)
    if (!preset?.anthropicBaseUrl) throw new Error("This provider has no Anthropic endpoint")
    const credentials = getProviderCredentialService()
    if (input.enabled) {
      if (!provider.apiKey) throw new Error("API key is required to use this provider for Claude Code")
      await credentials.setCustomModel({ model: input.model || CLAUDE_CODE_DEFAULT_MODEL, baseUrl: preset.anthropicBaseUrl, token: provider.apiKey })
    } else if (sameUrl((await credentials.getSecrets()).customModel?.baseUrl, preset.anthropicBaseUrl)) {
      await credentials.clearCustomModel()
    }
    return { enabled: input.enabled, anthropicBaseUrl: preset.anthropicBaseUrl }
  }),
  models: publicProcedure.input(providerInput).query(async ({ input }) => {
    const provider = await getOpenAICompatibleProvider(input.id, { allowDisabled: true })
    return discoverOpenAICompatibleModels(provider)
  }),
})
