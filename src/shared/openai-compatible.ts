import { z } from "zod"

export type OpenAICompatibleProviderId = `openai:${string}`
export type OpenAICompatibleId = OpenAICompatibleProviderId
export function isOpenAICompatibleProviderId(value: unknown): value is OpenAICompatibleProviderId {
  return typeof value === "string" && value.startsWith("openai:") && /^[a-z0-9][a-z0-9._-]{0,127}$/i.test(value.slice(7))
}
export const openAICompatibleIdSchema = z.string().refine(isOpenAICompatibleProviderId, "Invalid OpenAI-compatible provider ID").transform(value => value as OpenAICompatibleProviderId)

const baseUrl = z.string().trim().max(2000).refine(value => {
  try {
    const url = new URL(value)
    return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash
  } catch { return false }
}, "Use an HTTP(S) API base URL without credentials, query or fragment").transform(value => new URL(value).toString().replace(/\/+$/, ""))

const modelId = z.string().trim().min(1).max(300)

/**
 * Which of the models the server lists are offered in Gora. A provider with
 * 107 models usually needs six: `only` keeps exactly the listed ids, `all`
 * (the default for every row stored before this field existed) keeps all.
 */
export const openAICompatibleModelFilterSchema = z.object({
  mode: z.enum(["all", "only"]),
  ids: z.array(modelId).max(1000).transform(values => [...new Set(values)]),
})
export type OpenAICompatibleModelFilter = z.infer<typeof openAICompatibleModelFilterSchema>

/** Which provider preset filled the form in (src/shared/provider-presets.ts); a hint for the UI only. */
const presetId = z.string().trim().min(1).max(64).regex(/^[a-z0-9][a-z0-9._-]*$/i)

/** The models to offer: the filter applied to what the server lists (an `only` filter that matches nothing offers everything, so a renamed model never empties the list). */
export function applyModelFilter<T extends string | { id: string }>(models: readonly T[], filter: OpenAICompatibleModelFilter | null | undefined): T[] {
  if (!filter || filter.mode !== "only" || !filter.ids.length) return [...models]
  const wanted = new Set(filter.ids)
  const kept = models.filter(model => wanted.has(typeof model === "string" ? model : model.id))
  return kept.length ? kept : [...models]
}

export const openAICompatibleSaveSchema = z.object({
  id: openAICompatibleIdSchema.optional(),
  name: z.string().trim().min(1).max(120),
  baseUrl,
  apiKey: z.string().trim().max(8000).optional(),
  models: z.array(z.string().trim().min(1).max(300)).max(1000).transform(values => [...new Set(values)]).optional(),
  defaultModel: z.string().trim().min(1).max(300).nullable().optional(),
  enabled: z.boolean().optional(),
  /** undefined keeps the stored filter; null clears it (show all). */
  modelFilter: openAICompatibleModelFilterSchema.nullable().optional(),
  presetId: presetId.nullable().optional(),
})

/** «Проверить»: asks the endpoint for its models without saving anything. */
export const openAICompatibleTestSchema = z.object({
  baseUrl,
  apiKey: z.string().trim().max(8000).optional(),
  /** A saved provider: with no key typed, its stored key is used (only for the same server). */
  id: openAICompatibleIdSchema.optional(),
})
export type OpenAICompatibleTestInput = z.infer<typeof openAICompatibleTestSchema>
export type OpenAICompatibleTestFailure = "unauthorized" | "not-found" | "timeout" | "unreachable" | "redirect" | "too-large" | "invalid-response" | "http-error"
export type OpenAICompatibleTestResult =
  | { ok: true; models: Array<{ id: string; name: string }>; ms: number; usedStoredKey: boolean }
  | { ok: false; code: OpenAICompatibleTestFailure; status?: number; ms: number; message: string }
export type OpenAICompatibleProviderInput = z.infer<typeof openAICompatibleSaveSchema>
export interface PublicOpenAICompatibleProvider {
  id: OpenAICompatibleProviderId
  name: string
  baseUrl: string
  models: string[]
  defaultModel: string | null
  enabled: boolean
  hasApiKey: boolean
  /** Absent on rows stored before the filter existed: they show every model. */
  modelFilter?: OpenAICompatibleModelFilter
  presetId?: string
}
export type OpenAICompatibleModelsResult = {
  models: Array<{ id: string; name: string }>
  source: "remote" | "saved"
  /** How many models the server lists, when a model filter hides some of them. */
  total?: number
  warning?: string
  /** The server did not answer at all (down or too slow); only with `source: "saved"`. */
  unreachable?: boolean
}
