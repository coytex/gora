/**
 * A run that stopped on a provider's limit: the chat shows «Лимит Claude
 * исчерпан до 15:40» instead of the raw error, and the toast offers another
 * available provider («Переключить на …»). The switch itself is done by the
 * chat view (it owns the continue-with-provider flow), reached through a
 * window event.
 */
import { getQueryKey } from "@trpc/react-query"
import { toast } from "sonner"
import { getQueryClient } from "../../contexts/TRPCProvider"
import { currentLocale, translate } from "../../lib/i18n"
import { trpc } from "../../lib/trpc"
import { getSelectableChatProviderIds, isAgentProviderId, PROVIDER_LABELS, type ChatProviderId } from "../../../shared/provider-policy"
import { limitsForProvider, tightestLimit, type LimitFamily, type LimitsOverview } from "../../../shared/usage-limits"
import { formatLimitErrorMessage } from "../../../shared/usage-limits-format"
import { parseLimitError, type LimitErrorInfo } from "../../../shared/usage-limits-parse"
import { getProviderStatusCached } from "../agents/lib/provider-status-cache"
import { openLimitsSettings } from "./open-limits"

export const LIMITS_SWITCH_PROVIDER_EVENT = "gora:limits-switch-provider"
export interface LimitsSwitchProviderDetail {
  subChatId: string
  provider: ChatProviderId
}

const FAMILY_LABELS: Partial<Record<LimitFamily, string>> = { claude: "Claude", codex: "Codex", kimi: "Kimi", moonshot: "Kimi", openrouter: "OpenRouter" }
/** Agents first, in the order the owner usually falls back to. */
const PREFERENCE = ["claude-code", "codex", "kimi", "cursor", "opencode", "qwen"]

function cachedOverview(): LimitsOverview | undefined {
  return getQueryClient()?.getQueryData(getQueryKey(trpc.limits.overview, undefined, "query")) as LimitsOverview | undefined
}

/** The error's limit: parsed on the server (`debugInfo.limit`), else from the text here. */
export function limitOfErrorChunk(chunk: { errorText?: string; debugInfo?: { limit?: LimitErrorInfo } }, now = Date.now()): LimitErrorInfo | null {
  const fromServer = chunk.debugInfo?.limit
  if (fromServer && (fromServer.kind === "usage" || fromServer.kind === "credits")) return fromServer
  return parseLimitError(chunk.errorText, { now })
}

/** «Лимит Claude исчерпан до 15:40» for a chat provider. */
export function describeLimitError(providerId: string, limit: LimitErrorInfo, now = Date.now()): string {
  const entry = limitsForProvider(cachedOverview(), providerId)
  const label = (limit.family && FAMILY_LABELS[limit.family]) || entry?.label || (isAgentProviderId(providerId) ? PROVIDER_LABELS[providerId] : providerId)
  const resetsAt = limit.resetsAt ?? (entry?.blockedUntil || null)
  return formatLimitErrorMessage(label, resetsAt, limit.kind, { t: translate, locale: currentLocale(), now })
}

/** Another provider the chat can move to now: available and not itself at its limit. */
export async function alternativeProvider(current: string): Promise<{ id: ChatProviderId; label: string } | null> {
  let snapshot: Awaited<ReturnType<typeof getProviderStatusCached>>
  try {
    snapshot = await getProviderStatusCached()
  } catch {
    return null
  }
  const overview = cachedOverview()
  const now = Date.now()
  const rank = (id: string) => (PREFERENCE.indexOf(id) + 1 || PREFERENCE.length + 1)
  const candidates = getSelectableChatProviderIds(snapshot)
    .filter((id) => id !== current)
    .filter((id) => {
      const entry = limitsForProvider(overview, id)
      const tight = entry ? tightestLimit(entry, now) : null
      return !tight || (!tight.blocked && tight.usedPercent < 95)
    })
    .sort((a, b) => rank(a) - rank(b))
  const id = candidates[0]
  if (!id) return null
  const label = isAgentProviderId(id) ? PROVIDER_LABELS[id] : snapshot.openaiCompatible?.find((p) => p.id === id)?.name ?? id
  return { id, label }
}

/**
 * For an error chunk that is a limit: the chunk with the human message, and
 * (unless replaying an old run) a toast with the switch offer. Null for
 * other errors.
 */
export function handleLimitErrorChunk<T extends { type: string; errorText?: string; debugInfo?: any }>(
  chunk: T,
  context: { providerId: string; subChatId: string; replay: boolean },
): T | null {
  const limit = limitOfErrorChunk(chunk)
  if (!limit) return null
  const message = describeLimitError(context.providerId, limit)
  if (!context.replay) void showLimitToast(message, context)
  return { ...chunk, errorText: message, debugInfo: { ...(chunk.debugInfo ?? {}), category: "USAGE_LIMIT", limit, rawErrorText: chunk.errorText } }
}

async function showLimitToast(message: string, context: { providerId: string; subChatId: string }): Promise<void> {
  const id = `limit-${context.subChatId}`
  toast.error(message, { id, description: translate("limits.error.description"), duration: 15_000, action: { label: translate("limits.error.openLimits"), onClick: openLimitsSettings } })
  const next = await alternativeProvider(context.providerId)
  if (!next) return
  toast.error(message, {
    id,
    description: translate("limits.error.description"),
    duration: 15_000,
    action: {
      label: translate("limits.error.switchTo", { provider: next.label }),
      onClick: () => {
        window.dispatchEvent(new CustomEvent<LimitsSwitchProviderDetail>(LIMITS_SWITCH_PROVIDER_EVENT, { detail: { subChatId: context.subChatId, provider: next.id } }))
        toast.success(translate("limits.error.switched", { provider: next.label }))
      },
    },
  })
}
