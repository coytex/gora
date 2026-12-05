import { tm } from "../i18n"
import {
  getProviderCredentialService,
  type StoredOpenAICompatibleProvider,
} from "../provider-credentials"
import {
  applyModelFilter,
  isOpenAICompatibleProviderId,
  type OpenAICompatibleModelsResult,
  type OpenAICompatibleTestFailure,
  type OpenAICompatibleTestInput,
  type OpenAICompatibleTestResult,
  type PublicOpenAICompatibleProvider,
} from "../../../shared/openai-compatible"
import { isDemoMode } from "../demo"

export function publicOpenAICompatibleProvider(
  provider: StoredOpenAICompatibleProvider,
): PublicOpenAICompatibleProvider {
  const { apiKey, ...metadata } = provider
  return { ...metadata, models: [...metadata.models], hasApiKey: !!apiKey }
}

/** Main-process only: this result contains the decrypted API key. */
export async function getOpenAICompatibleProvider(
  id: string,
  options: { allowDisabled?: boolean } = {},
): Promise<StoredOpenAICompatibleProvider> {
  if (!isOpenAICompatibleProviderId(id)) throw new Error("Invalid OpenAI-compatible provider ID")
  const secrets = await getProviderCredentialService().getSecrets()
  const provider = secrets.openaiCompatible?.find(item => item.id === id)
  if (!provider) throw new Error("OpenAI-compatible provider not found")
  if (!options.allowDisabled && !provider.enabled) throw new Error("OpenAI-compatible provider is disabled")
  return provider
}

export async function boundedJson(response: Response): Promise<unknown> {
  if (!response.body) throw new Error("Empty models response")
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let length = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      length += value.byteLength
      if (length > 2_000_000) throw new Error("Models response is too large")
      chunks.push(value)
    }
  } catch (error) {
    await reader.cancel().catch(() => {})
    throw error
  } finally {
    reader.releaseLock()
  }
  const body = new Uint8Array(length)
  let offset = 0
  for (const chunk of chunks) {
    body.set(chunk, offset)
    offset += chunk.byteLength
  }
  return JSON.parse(new TextDecoder().decode(body))
}

/**
 * Whether the server's chat template takes `enable_thinking` (llama.cpp
 * `/props` → chat_template: Qwen-style templates), i.e. thinking can be
 * switched on and off per request through `chat_template_kwargs`. Any other
 * server (no /props, another template) is false: the picker stays hidden.
 */
export async function probeOpenAICompatibleThinkingToggle(
  provider: Pick<StoredOpenAICompatibleProvider, "baseUrl" | "apiKey">,
  request: typeof fetch = fetch,
  options: { timeoutMs?: number } = {},
): Promise<boolean> {
  if (isDemoMode()) return false
  try {
    const origin = new URL(provider.baseUrl).origin
    const response = await request(`${origin}/props`, {
      headers: { Accept: "application/json", ...(provider.apiKey ? { Authorization: `Bearer ${provider.apiKey}` } : {}) },
      redirect: "error",
      signal: AbortSignal.timeout(options.timeoutMs ?? 1500),
    })
    if (!response.ok) return false
    const payload = await boundedJson(response) as { chat_template?: unknown }
    return typeof payload?.chat_template === "string" && /\benable_thinking\b/.test(payload.chat_template)
  } catch {
    return false
  }
}

/** The endpoint answered, but not with a usable model list: carries what to tell the user. */
class ModelsRequestError extends Error {
  constructor(readonly code: OpenAICompatibleTestFailure, readonly status?: number) {
    super(code === "http-error" || code === "unauthorized" || code === "not-found" ? `HTTP ${status}` : code)
  }
}

/** The key (and any bearer token) never reaches a message shown to the user or a log. */
export function redactSecret(text: string, apiKey?: string): string {
  let out = text
  if (apiKey && apiKey.length >= 4) out = out.split(apiKey).join("[hidden]")
  return out.replace(/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/g, "Bearer [hidden]")
}

function classifyFetchError(error: unknown): OpenAICompatibleTestFailure {
  const name = error instanceof Error ? error.name : ""
  const text = error instanceof Error ? `${error.message} ${(error.cause as Error | undefined)?.message ?? ""}` : String(error)
  if (name === "TimeoutError" || name === "AbortError") return "timeout"
  if (/redirect/i.test(text)) return "redirect"
  return "unreachable"
}

/** GET {baseUrl}/models. `answered` turns true once the server sent any HTTP response. */
async function requestModelIds(
  provider: Pick<StoredOpenAICompatibleProvider, "baseUrl" | "apiKey">,
  request: typeof fetch,
  timeoutMs: number,
  state: { answered: boolean },
): Promise<string[]> {
  let response: Response
  try {
    response = await request(`${provider.baseUrl}/models`, {
      headers: {
        Accept: "application/json",
        ...(provider.apiKey ? { Authorization: `Bearer ${provider.apiKey}` } : {}),
      },
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (error) {
    throw new ModelsRequestError(classifyFetchError(error))
  }
  state.answered = true
  if (!response.ok) {
    const status = response.status
    await response.body?.cancel().catch(() => {})
    throw new ModelsRequestError(status === 401 || status === 403 ? "unauthorized" : status === 404 ? "not-found" : "http-error", status)
  }
  let payload: { data?: unknown }
  try {
    payload = await boundedJson(response) as { data?: unknown }
  } catch (error) {
    throw new ModelsRequestError(error instanceof Error && /too large/i.test(error.message) ? "too-large" : "invalid-response")
  }
  const rows = Array.isArray(payload) ? payload : payload?.data
  if (!Array.isArray(rows)) throw new ModelsRequestError("invalid-response")
  return [...new Set(rows.flatMap(row => typeof row?.id === "string" && row.id.trim() ? [row.id.trim()] : []))]
}

/**
 * «Проверить»: lists an endpoint's models without saving anything. Never throws;
 * the key (typed, or the saved one of the same server) is redacted from every message.
 */
export async function testOpenAICompatibleEndpoint(
  input: OpenAICompatibleTestInput,
  options: { request?: typeof fetch; timeoutMs?: number; stored?: StoredOpenAICompatibleProvider | null } = {},
): Promise<OpenAICompatibleTestResult> {
  const started = Date.now()
  const elapsed = () => Date.now() - started
  let apiKey = input.apiKey ?? ""
  let usedStoredKey = false
  const stored = options.stored
  // A saved key is only ever sent to the server it was saved for.
  if (!apiKey && stored?.apiKey && new URL(stored.baseUrl).origin === new URL(input.baseUrl).origin) { apiKey = stored.apiKey; usedStoredKey = true }
  if (isDemoMode()) return { ok: true, models: (stored?.models ?? []).map(id => ({ id, name: id })), ms: 0, usedStoredKey }
  try {
    const ids = await requestModelIds({ baseUrl: input.baseUrl, apiKey }, options.request ?? fetch, options.timeoutMs ?? 10_000, { answered: false })
    return { ok: true, models: ids.map(id => ({ id, name: id })), ms: elapsed(), usedStoredKey }
  } catch (error) {
    if (error instanceof ModelsRequestError) return { ok: false, code: error.code, ...(error.status ? { status: error.status } : {}), ms: elapsed(), message: redactSecret(error.message, apiKey) }
    return { ok: false, code: "unreachable", ms: elapsed(), message: redactSecret(error instanceof Error ? error.message : String(error), apiKey) }
  }
}

export async function discoverOpenAICompatibleModels(
  provider: StoredOpenAICompatibleProvider,
  request: typeof fetch = fetch,
  options: { timeoutMs?: number } = {},
): Promise<OpenAICompatibleModelsResult> {
  // Demo mode: the saved model ids only, no request to the endpoint.
  if (isDemoMode()) return { models: provider.models.map(id => ({ id, name: id })), source: "saved" }
  // False until the server sent any HTTP response: a refused connection or a
  // timeout means it is down, a 404 on /models only that it has no model list.
  const state = { answered: false }
  try {
    const all = await requestModelIds(provider, request, options.timeoutMs ?? 10_000, state)
    if (!all.length) throw new Error("No models returned")
    const ids = applyModelFilter(all, provider.modelFilter)
    return { models: ids.map(id => ({ id, name: id })), source: "remote", ...(ids.length !== all.length ? { total: all.length } : {}) }
  } catch {
    if (!provider.models.length) throw new Error("Unable to discover models. Check the server URL/key or save model IDs manually.")
    return {
      models: provider.models.map(id => ({ id, name: id })),
      source: "saved",
      warning: tm("srvMisc.compatConfig.savedModels"),
      ...(state.answered ? {} : { unreachable: true }),
    }
  }
}
