"use client"

import { toast } from "sonner"
import { useSetAtom } from "jotai"
import { AlertCircle, CheckCircle2, Loader2 } from "../../icons/gora"
import { useT } from "../../lib/i18n"
import { trpc } from "../../lib/trpc"
import { dashboardSectionAtom, desktopViewAtom, rootViewAtom } from "../agents/atoms"
import type { AgentRequestPlacement } from "./studio-agent-request-card"
import {
  PROVIDER_POLL_MS, changesClearKey, providerCardPhase, providerChangesLine, providerKindsLine, providerModelLines, providerPhaseSettled, providerSendsLine,
} from "./studio-provider-request-model"
import { errorText, failureText } from "./studio-model"
import { StudioErrorDetail } from "./studio-error-detail"
import { studioConnectionsRequestAtom } from "./studio-state"
import "./studio.css"
import "./studio-provider-request.css"

/** «Studio → Connections»: where the owner enters the key. */
function useOpenStudioConnections(): () => void {
  const setDesktop = useSetAtom(desktopViewAtom)
  const setRoot = useSetAtom(rootViewAtom)
  const setSection = useSetAtom(dashboardSectionAtom)
  const request = useSetAtom(studioConnectionsRequestAtom)
  return () => {
    request(true)
    setRoot("dashboard")
    setSection("studio")
    setDesktop(null)
  }
}

/**
 * The owner's answer to a provider an agent proposed (a spec, never code): the address, what is sent there, the models with
 * prices the agent claims, and the key it needs. Nothing connects until «Разрешить»; the key is typed by the owner in Студия.
 */
export function StudioProviderRequestCard({ providerId, placement = "inline" }: { providerId: string; placement?: AgentRequestPlacement }) {
  const t = useT()
  const utils = trpc.useUtils()
  const openConnections = useOpenStudioConnections()
  const query = trpc.studio.customProvider.useQuery(
    { id: providerId },
    {
      retry: false,
      // Until the owner has answered and entered the key.
      refetchInterval: (state) => {
        const data = (state as { state: { data?: unknown } }).state.data as Parameters<typeof providerCardPhase>[0]
        return data && !providerPhaseSettled(providerCardPhase(data)) ? PROVIDER_POLL_MS : false
      },
    },
  )
  const approve = trpc.studio.customProviderApprove.useMutation()
  const decline = trpc.studio.customProviderDecline.useMutation()
  const reference = <p className="studio-request-ref" data-testid="studio-provider-card-ref">{t("studioProviders.card.reference")}</p>
  const detail = query.data

  if (query.data === undefined) {
    if (placement === "steps") return reference
    if (query.isLoading) {
      return (
        <div className="studio-request studio-provider" data-testid="studio-provider-card" data-phase="loading">
          <p className="studio-request-state is-plain" role="status"><Loader2 className="size-3.5 studio-spin" />{t("studioProviders.card.loading")}</p>
        </div>
      )
    }
    return (
      <div className="studio-request studio-provider" data-testid="studio-provider-card" data-phase="missing">
        <div className="studio-request-missing" role="alert">
          <span>{t("studioProviders.card.loadFailed")}</span>
          <button type="button" className="studio-secondary" disabled={query.isFetching} onClick={() => void query.refetch()} data-testid="studio-provider-card-retry">{t("common.retry")}</button>
        </div>
      </div>
    )
  }

  const phase = providerCardPhase(detail)
  if (placement === "pinned" && providerPhaseSettled(phase)) return null
  if (placement === "steps" && !providerPhaseSettled(phase)) return reference

  const busy = approve.isPending || decline.isPending
  const answer = async (mutation: typeof approve | typeof decline, failedKey: string) => {
    try {
      // The version of the proposal this card rendered: a changed request is refused, and the reload below shows the new one.
      const version = detail?.pending?.version
      if (!version) { void utils.studio.customProvider.invalidate({ id: providerId }); return }
      await mutation.mutateAsync({ id: providerId, version })
    } catch (error) {
      toast.error(t(failedKey), { description: failureText(error, t) })
    }
    void utils.studio.customProvider.invalidate({ id: providerId })
  }

  const summary = detail?.pending?.summary ?? detail?.summary ?? null
  const name = detail?.label ?? providerId
  const updating = detail?.pending?.kind === "update"
  const models = summary ? providerModelLines(summary, t) : null
  const changes = detail?.pending?.changes ?? []
  const declaresPrices = Boolean(summary?.pricesDeclared)

  return (
    <div className="studio-request studio-provider" data-testid="studio-provider-card" data-phase={phase}>
      <div className="studio-request-head">
        <p className="studio-request-title">
          {t(updating ? "studioProviders.card.titleUpdate" : "studioProviders.card.titleAdd", { name })}
        </p>
      </div>

      {summary && phase === "awaiting" && (
        <dl className="studio-provider-facts" data-testid="studio-provider-card-facts">
          <dt>{t("studioProviders.card.host")}</dt>
          <dd data-testid="studio-provider-card-host">{summary.host}</dd>
          <dt>{t("studioProviders.card.kinds")}</dt>
          <dd>{providerKindsLine(summary, t)}</dd>
          <dt>{t("studioProviders.card.sendsTitle")}</dt>
          <dd data-testid="studio-provider-card-sends">{providerSendsLine(summary, t)}</dd>
          {updating && changes.length > 0 && (
            <>
              <dt>{t("studioProviders.card.changesTitle")}</dt>
              <dd data-testid="studio-provider-card-changes">{providerChangesLine(changes, t)}</dd>
            </>
          )}
          <dt>{t("studioProviders.card.modelsTitle")}</dt>
          <dd>
            <ul className="studio-provider-models" data-testid="studio-provider-card-models">
              {models?.rows.map((row) => <li key={row.name} className="studio-provider-model"><span>{row.name}</span><span className="studio-provider-model-meta">{row.meta}</span></li>)}
              {models && models.more > 0 && <li>{t("studioProviders.card.modelsMore", { count: models.more })}</li>}
            </ul>
          </dd>
        </dl>
      )}
      {summary && phase === "awaiting" && declaresPrices && <p className="studio-request-month" data-testid="studio-provider-card-price-note">{t("studioProviders.card.priceNote")}</p>}
      {summary && phase === "awaiting" && <p className="studio-request-month" data-testid="studio-provider-card-key-note">
        {t("studioProviders.card.keyNoteBefore")}{" "}
        <button type="button" className="studio-link" onClick={openConnections} data-testid="studio-provider-card-key-link">{t("studioProviders.card.keyNoteLink")}</button>
        {" "}{t("studioProviders.card.keyNoteAfter")}
      </p>}
      {phase === "awaiting" && updating && changesClearKey(changes) && <p className="studio-request-month" data-testid="studio-provider-card-key-reset">{t("studioProviders.card.keyResetNote")}</p>}

      {phase === "awaiting" && (
        <div className="studio-request-actions">
          <button type="button" className="studio-primary is-compact" disabled={busy} onClick={() => void answer(approve, "studioProviders.card.approveFailed")} data-testid="studio-provider-card-approve">
            {t("studioProviders.card.approve")}
          </button>
          <button type="button" className="studio-secondary" disabled={busy} onClick={() => void answer(decline, "studioProviders.card.declineFailed")} data-testid="studio-provider-card-decline">
            {t("studioProviders.card.decline")}
          </button>
        </div>
      )}
      {phase === "needs-key" && (
        <div className="studio-request-actions">
          <p className="studio-request-state is-plain" role="status">{t("studioProviders.card.needsKey")}</p>
          <button type="button" className="studio-secondary" onClick={openConnections} data-testid="studio-provider-card-connections">{t("studioProviders.card.openConnections")}</button>
        </div>
      )}
      {phase === "ready" && (
        <p className="studio-request-state is-done" role="status"><CheckCircle2 className="size-3.5" />{t("studioProviders.card.ready")}{detail && !detail.pricesConfirmed && detail.pricesDeclared ? ` ${t("studioProviders.card.pricesUnconfirmed")}` : ""}</p>
      )}
      {phase === "error" && (
        <div className="studio-request-state is-failed" role="alert">
          <AlertCircle className="size-3.5" />
          <div>
            {t("studioProviders.card.failed", { reason: errorText(detail?.lastError ?? { code: "internal" }, t) })}
            <StudioErrorDetail message={detail?.lastError?.message} />
          </div>
        </div>
      )}
      {phase === "disabled" && <p className="studio-request-state">{t("studioProviders.card.disabled")}</p>}
      {phase === "gone" && <p className="studio-request-state">{t("studioProviders.card.gone")}</p>}
    </div>
  )
}
