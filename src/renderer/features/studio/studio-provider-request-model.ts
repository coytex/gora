/**
 * The «Подключить провайдера» card without React: how a tool result becomes a card id, where the card stands for the owner,
 * and the lines it shows. Pure, so the component only draws what these return.
 */
import { findStudioPendingProvider } from "../../../shared/agent-toolsets"
import type { Translate } from "../../../shared/i18n"
import type {
  StudioCustomApprovalSummary, StudioCustomChange, StudioCustomModelSummary, StudioCustomPrice, StudioCustomProviderDetail,
} from "../../../shared/studio-custom-providers"
import type { StudioCustomProviderState } from "../../../shared/studio"
import { formatUsd } from "./studio-model"

/** The card shares the request id slot of the paid-generation card, so every place that draws that card draws this one too. */
export const PROVIDER_CARD_PREFIX = "provider:"

export const providerCardIdOf = (specId: string): string => `${PROVIDER_CARD_PREFIX}${specId}`
export const providerSpecIdOf = (cardId: string): string | null => (cardId.startsWith(PROVIDER_CARD_PREFIX) ? cardId.slice(PROVIDER_CARD_PREFIX.length) || null : null)

/** The card id in the result of studio_provider_add / _update that waits for the owner, in any engine's wrapping (null for any other result). */
export function providerCardIdOfOutput(output: unknown): string | null {
  const found = findStudioPendingProvider(output)
  return found ? providerCardIdOf(found.id) : null
}

export type ProviderCardPhase = "awaiting" | "needs-key" | "ready" | "error" | "disabled" | "gone"

/** Where the provider stands for the owner: his answer first (a proposal is pending), then the provider's own state. */
export function providerCardPhase(detail: Pick<StudioCustomProviderDetail, "pending" | "state"> | null | undefined): ProviderCardPhase {
  if (!detail) return "gone"
  if (detail.pending) return "awaiting"
  const byState: Record<StudioCustomProviderState, ProviderCardPhase> = { "awaiting-approval": "awaiting", "needs-key": "needs-key", ready: "ready", error: "error", disabled: "disabled" }
  return byState[detail.state]
}

/** The card stays pinned in the message while it needs the owner (an answer, then the key). */
export const providerPhaseSettled = (phase: ProviderCardPhase): boolean => phase !== "awaiting" && phase !== "needs-key"

export const PROVIDER_POLL_MS = 3_000
export const PROVIDER_MODELS_SHOWN = 6

/** A declared price, always marked as the agent's own claim. */
export function providerPriceText(price: StudioCustomPrice | null, t: Translate): string {
  if (!price) return t("studioProviders.card.priceNone")
  return `${t(`studio.price.${price.unit}`, { price: formatUsd(price.usd) })} · ${t("studioProviders.card.declared")}`
}

export function providerModelLine(model: StudioCustomModelSummary, t: Translate): string {
  const name = model.id ?? t("studioProviders.card.modelFromList")
  return `${name} (${t(`studioProviders.card.kind.${model.operation === "speech" || model.operation === "music" || model.operation === "sfx" ? "audio" : model.operation}`)}) · ${providerPriceText(model.price, t)}`
}

/** One model as two lines: the name with its kind, and under it the price marked as the agent's claim. */
export function providerModelRow(model: StudioCustomModelSummary, t: Translate): { name: string; meta: string } {
  const name = model.id ?? t("studioProviders.card.modelFromList")
  const kind = t(`studioProviders.card.kind.${model.operation === "speech" || model.operation === "music" || model.operation === "sfx" ? model.operation : model.operation}`)
  const price = model.price ? `${t(`studio.price.${model.price.unit}`, { price: formatUsd(model.price.usd) })} · ${t("studioProviders.card.declaredPrice")}` : t("studioProviders.card.priceNone")
  return { name: `${name} (${kind})`, meta: price }
}

export function providerModelLines(summary: StudioCustomApprovalSummary, t: Translate): { lines: string[]; rows: { name: string; meta: string }[]; more: number } {
  return { lines: summary.models.slice(0, PROVIDER_MODELS_SHOWN).map((model) => providerModelLine(model, t)), rows: summary.models.slice(0, PROVIDER_MODELS_SHOWN).map((model) => providerModelRow(model, t)), more: Math.max(0, summary.models.length - PROVIDER_MODELS_SHOWN) }
}

/** What leaves Gora, as one line: the union over the operations (a provider that only checks its key sends nothing of the owner's). */
export function providerSendsLine(summary: StudioCustomApprovalSummary, t: Translate): string {
  const sends = new Set(summary.operations.flatMap((operation) => operation.sends))
  const order = ["prompt", "images", "audio-file", "settings"] as const
  const parts = order.filter((item) => sends.has(item)).map((item) => t(`studioProviders.card.sends.${item}`))
  return parts.length ? parts.join(", ") : t("studioProviders.card.sendsNothing")
}

export const providerKindsLine = (summary: StudioCustomApprovalSummary, t: Translate): string => summary.kinds.map((kind) => t(`studioProviders.card.kind.${kind}`)).join(", ")

export const providerChangesLine = (changes: readonly StudioCustomChange[], t: Translate): string => changes.map((change) => t(`studioProviders.card.change.${change}`)).join(", ")

/** An update that moves the host or the key slot makes the owner enter the key again. */
export const changesClearKey = (changes: readonly StudioCustomChange[]): boolean => changes.includes("host") || changes.includes("auth")
