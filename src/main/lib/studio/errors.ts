/**
 * Студия: how a failure travels inside the server. Adapters and the downloader throw `StudioFailure`; the job runner turns it
 * into the `StudioError` the contract shows. The message is the provider's own text with the key and Bearer tokens redacted.
 */
import type { StudioError, StudioErrorCode } from "../../../shared/studio"
import { redactSecret } from "../openai-compatible/config"

const MESSAGE_MAX = 400

export class StudioFailure extends Error {
  constructor(
    readonly code: StudioErrorCode,
    message: string | null = null,
    /** From `Retry-After` on a 429 or a transient 402: how long to wait before asking again. */
    readonly retryAfterMs: number | null = null,
  ) {
    super(message ?? code)
    this.name = "StudioFailure"
  }

  toError(): StudioError {
    return { code: this.code, message: this.message === this.code ? null : this.message }
  }
}

/** Provider text safe to keep and show: no key, no Bearer token, one short line. */
export function cleanProviderText(text: string, key?: string): string {
  const line = redactSecret(text, key).replace(/\s+/g, " ").trim()
  return line.length > MESSAGE_MAX ? `${line.slice(0, MESSAGE_MAX - 1)}…` : line
}

/** A message for the owner's «Подробности»: absolute paths of this machine are dropped (they say nothing and show where files live). */
export function withoutPaths(text: string): string {
  return text.replace(/(?:\/[\w.@+~-]+){2,}\/?/g, "…")
}

/** Anything thrown while talking to a provider, as a failure the runner can store. */
export function asFailure(error: unknown, key?: string): StudioFailure {
  if (error instanceof StudioFailure) {
    // Adapters already redact; this keeps a key out of a failure that was built some other way.
    return key && error.message.includes(key) ? new StudioFailure(error.code, cleanProviderText(error.message, key), error.retryAfterMs) : error
  }
  const name = error instanceof Error ? error.name : ""
  if (name === "TimeoutError" || name === "AbortError") return new StudioFailure("timeout", null)
  // undici's own header and body timeouts (a local engine that computes for minutes) surface as «fetch failed» with this cause code.
  const causeCode = String((error as { cause?: { code?: unknown } } | null)?.cause?.code ?? "")
  if (causeCode === "UND_ERR_HEADERS_TIMEOUT" || causeCode === "UND_ERR_BODY_TIMEOUT") return new StudioFailure("timeout", null)
  const text = error instanceof Error ? `${error.message} ${(error.cause as Error | undefined)?.message ?? ""}` : String(error)
  // fetch() reports DNS, TLS and connection failures as a TypeError("fetch failed") with the reason in `cause`.
  if (error instanceof TypeError || /fetch failed|ECONN|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|socket/i.test(text)) {
    return new StudioFailure("unreachable", cleanProviderText(text, key))
  }
  return new StudioFailure("internal", cleanProviderText(text, key))
}

const MODERATION = /moderat|content[ _-]?policy|safety (system|filter)|flagged|violat|responsible ai|prohibited|nsfw|sensitive content/i
const CREDITS = /insufficient|balance|credit|billing|quota|exhausted|payment|top up|spending (cap|limit)|key[_ ]limit/i

/** The provider's own words from an error body, whatever shape it came in. */
export function providerMessage(body: unknown, fallbackText: string): string {
  if (body && typeof body === "object") {
    const record = body as Record<string, unknown>
    const error = record.error
    if (typeof error === "string") return error
    if (error && typeof error === "object") {
      const inner = error as Record<string, unknown>
      if (typeof inner.message === "string") return inner.message
    }
    if (typeof record.detail === "string") return record.detail
    // FastAPI-style validation errors (fal): [{ loc, msg, type }].
    if (Array.isArray(record.detail)) {
      const msgs = record.detail.map((item) => (item && typeof item === "object" ? String((item as Record<string, unknown>).msg ?? "") : "")).filter(Boolean)
      if (msgs.length) return msgs.join("; ")
    }
    if (typeof record.message === "string") return record.message
    if (typeof record.title === "string") return record.title
  }
  return fallbackText
}

/** The machine code a provider put in an error body (`error.code`, `code`), lower-cased, if any. */
function providerCode(body: unknown): string {
  if (!body || typeof body !== "object") return ""
  const record = body as Record<string, unknown>
  const inner = record.error && typeof record.error === "object" ? (record.error as Record<string, unknown>) : null
  const code = inner?.code ?? record.code ?? inner?.type
  return typeof code === "string" ? code.toLowerCase() : ""
}

/** Retry-After in seconds or an HTTP date → milliseconds (capped at a minute: we poll, we do not sleep for hours). */
export function parseRetryAfter(value: string | null | undefined, now = Date.now()): number | null {
  if (!value) return null
  const seconds = Number(value)
  const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(value) - now
  return Number.isFinite(ms) && ms > 0 ? Math.min(ms, 60_000) : null
}

/** HTTP status + body of a provider reply → the failure the contract names. */
export function failureFromHttp(status: number, body: unknown, text: string, key?: string, retryAfter?: string | null): StudioFailure {
  const message = cleanProviderText(providerMessage(body, text), key)
  const code = providerCode(body)
  const wait = parseRetryAfter(retryAfter)
  if (code === "moderation_blocked" || code.includes("moderation") || code === "content_policy_violation") return new StudioFailure("moderation", message)
  // OpenAI answers an empty balance with 429 and this code: waiting does not help, topping up does.
  if (code === "insufficient_quota" || code === "billing_hard_limit_reached") return new StudioFailure("insufficient-credits", message)
  // OpenRouter: an in-flight budget hold is transient, a spent balance or key cap is not.
  if (code === "openrouter_in_flight_budget") return new StudioFailure("rate-limited", message, wait)
  if (status === 401) return new StudioFailure("unauthorized", message)
  if (status === 402) return new StudioFailure("insufficient-credits", message)
  if (status === 403) {
    if (MODERATION.test(message)) return new StudioFailure("moderation", message)
    if (CREDITS.test(`${message} ${code}`)) return new StudioFailure("insufficient-credits", message)
    return new StudioFailure("unauthorized", message)
  }
  if (status === 429) return new StudioFailure("rate-limited", message, wait)
  if (status === 408 || status === 504) return new StudioFailure("timeout", message)
  if (status === 400 || status === 404 || status === 413 || status === 422) {
    if (MODERATION.test(message)) return new StudioFailure("moderation", message)
    return new StudioFailure("bad-request", message)
  }
  return new StudioFailure("provider-error", message || `HTTP ${status}`, wait)
}

/** A job the provider reported as failed, with only its message to go on: a moderation block is told apart, the rest is a provider error. */
export function failureFromText(text: string, key?: string): StudioFailure {
  const message = cleanProviderText(text, key)
  return new StudioFailure(MODERATION.test(message) ? "moderation" : "provider-error", message || null)
}
