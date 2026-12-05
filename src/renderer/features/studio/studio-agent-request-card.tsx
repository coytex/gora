"use client"

import { useState } from "react"
import { toast } from "sonner"
import { AlertCircle, CheckCircle2, Loader2 } from "../../icons/gora"
import { useT } from "../../lib/i18n"
import { trpc } from "../../lib/trpc"
import { findStudioPendingApproval, type StudioAgentRequest } from "../../../shared/agent-toolsets"
import { STUDIO_PROVIDER_PRESETS, isStudioActive, withStudioParamsDefaults, type StudioGeneration } from "../../../shared/studio"
import { errorText, failureText, formatUsd, paramsLine } from "./studio-model"
import { providerCardIdOfOutput, providerSpecIdOf } from "./studio-provider-request-model"
import { StudioProviderRequestCard } from "./studio-provider-request-card"
import { requestAudioParamsLine, requestTitleKey } from "./studio-playback-model"
import "./studio.css"

export const AGENT_REQUEST_POLL_MS = 3_000
/** A prompt longer than this (or with more line breaks than the clamp shows) gets «Показать полностью». */
const PROMPT_FOLD_CHARS = 180
const PROMPT_FOLD_LINES = 3

export type AgentRequestPhase = "awaiting" | "generating" | "done" | "failed" | "declined" | "expired"

/**
 * Where the card stands in the chat. `inline`: under its tool row, always whole. A call folded into «N шагов» is drawn
 * twice so that the owner never has to open the steps to answer: `pinned` sits in the message flow and shows the card
 * while it needs him or works (it leaves once the request is settled), `steps` sits under the row inside the steps and
 * is a one-line reference for as long as the pinned card is up, then the settled card.
 */
export type AgentRequestPlacement = "inline" | "pinned" | "steps"

const isSettled = (phase: AgentRequestPhase): boolean => phase !== "awaiting" && phase !== "generating"

/** Where a paid request stands for the owner: his answer first, then the job that the approval started. */
export function agentRequestPhase(
  request: Pick<StudioAgentRequest, "status" | "generationId">,
  generation: Pick<StudioGeneration, "status"> | null | undefined,
): AgentRequestPhase {
  if (request.status !== "approved") return request.status
  if (!generation) return "generating"
  if (isStudioActive(generation.status)) return "generating"
  return generation.status === "done" ? "done" : "failed"
}

/** The request id in the result of a paid tool call that waits for the owner, in any engine's wrapping (null for any other result). */
export function studioRequestIdOf(output: unknown): string | null {
  // A provider an agent proposed shares the slot: its card id is "provider:<id>"
  return findStudioPendingApproval(output)?.requestId ?? providerCardIdOfOutput(output)
}

export const promptFolds = (prompt: string): boolean =>
  prompt.length > PROMPT_FOLD_CHARS || prompt.split("\n").length > PROMPT_FOLD_LINES

/**
 * The owner's answer to a paid generation an agent asked for: what would be made, with which model and for about how much.
 * Nothing is spent until «Разрешить»; the result then arrives in the same chat as a message of its own.
 */
export function StudioAgentRequestCard({ requestId, placement = "inline" }: { requestId: string; placement?: AgentRequestPlacement }) {
  const providerId = providerSpecIdOf(requestId)
  return providerId ? <StudioProviderRequestCard providerId={providerId} placement={placement} /> : <StudioPaidRequestCard requestId={requestId} placement={placement} />
}

function StudioPaidRequestCard({ requestId, placement = "inline" }: { requestId: string; placement?: AgentRequestPlacement }) {
  const t = useT()
  const utils = trpc.useUtils()
  const [open, setOpen] = useState(false)
  const request = trpc.studio.agentRequest.useQuery(
    { id: requestId },
    {
      retry: false,
      // Until the owner answers, and after «Разрешить» until the job is known.
      refetchInterval: (query) => {
        const data = query.state.data
        return data && (data.status === "awaiting" || (data.status === "approved" && !data.generationId)) ? AGENT_REQUEST_POLL_MS : false
      },
    },
  )
  const view = request.data
  const generationId = view?.status === "approved" ? view.generationId : null
  const generation = trpc.studio.get.useQuery(
    { id: generationId ?? "" },
    {
      enabled: Boolean(generationId),
      retry: false,
      refetchInterval: (query) => (!query.state.data || isStudioActive(query.state.data.status) ? AGENT_REQUEST_POLL_MS : false),
    },
  )
  // What agents have spent against the month's limit, beside the price the owner is about to allow. Owner-only data: for
  // anyone else the line is simply absent.
  const budget = trpc.agentToolsets.overview.useQuery(undefined, { enabled: view?.status === "awaiting", retry: false, staleTime: 60_000 })
  const approve = trpc.studio.approveAgentRequest.useMutation()
  const decline = trpc.studio.declineAgentRequest.useMutation()
  const reference = <p className="studio-request-ref" data-testid="studio-agent-request-ref">{t("studio.request.reference")}</p>
  // The agent waits on this card, so it never vanishes: loading says so, a failed or empty answer offers «Повторить».
  if (!view) {
    if (placement === "steps") return reference
    if (request.isLoading) {
      return (
        <div className="studio-request" data-testid="studio-agent-request" data-phase="loading">
          <p className="studio-request-state is-plain" role="status"><Loader2 className="size-3.5 studio-spin" />{t("studio.request.loading")}</p>
        </div>
      )
    }
    return (
      <div className="studio-request" data-testid="studio-agent-request" data-phase="missing">
        <div className="studio-request-missing" role="alert">
          <span>{t("studio.request.loadFailed")}</span>
          <button type="button" className="studio-secondary" disabled={request.isFetching} onClick={() => void request.refetch()} data-testid="studio-agent-request-retry">{t("common.retry")}</button>
        </div>
      </div>
    )
  }

  const phase = agentRequestPhase(view, generationId ? generation.data : null)
  if (placement === "pinned" && isSettled(phase)) return null
  if (placement === "steps" && !isSettled(phase)) return reference
  const busy = approve.isPending || decline.isPending
  const answer = async (mutation: typeof approve, failedKey: string) => {
    try {
      utils.studio.agentRequest.setData({ id: requestId }, await mutation.mutateAsync({ id: requestId }))
    } catch (error) {
      toast.error(t(failedKey), { description: failureText(error, t) })
      void utils.studio.agentRequest.invalidate({ id: requestId })
    }
  }

  const params = view.kind === "audio" || view.kind === "transcript"
    ? requestAudioParamsLine(view, t)
    : paramsLine({ kind: view.kind, params: withStudioParamsDefaults({ ...view.params, seed: null }) }, t)
  // What sets the price comes first: a long model name must not cut the length, the size or «×4» off the line.
  const facts = [params, view.modelLabel || view.model, STUDIO_PROVIDER_PRESETS[view.provider as keyof typeof STUDIO_PROVIDER_PRESETS]?.name ?? view.provider].filter(Boolean).join(" · ")
  // A free (local) model costs nothing: the card says so instead of «≈ $0».
  const estimate = view.estimateUsd === null ? null : view.estimateUsd === 0 ? t("studio.price.free") : `≈ ${formatUsd(view.estimateUsd)}`
  const month = phase === "awaiting" && budget.data && budget.data.guard.monthlyCapUsd > 0
    ? t("studio.request.month", {
      spent: `${budget.data.agentMonthIncludesEstimates && budget.data.agentMonthUsd > 0 ? "≈ " : ""}${formatUsd(budget.data.agentMonthUsd)}`,
      cap: formatUsd(budget.data.guard.monthlyCapUsd),
    })
    : null
  // Only a sum the job recorded is stated; «не списано» is never claimed, a provider may charge without saying so.
  const chargedUsd = phase === "failed" ? generation.data?.costUsd ?? null : null
  const charged = chargedUsd !== null && chargedUsd > 0 ? t("studio.request.charged", { sum: `${generation.data?.costEstimated ? "≈ " : ""}${formatUsd(chargedUsd)}` }) : null
  const folds = promptFolds(view.prompt)
  const failure = phase === "failed" ? generation.data?.error ?? null : null

  return (
    <div className="studio-request" data-testid="studio-agent-request" data-phase={phase}>
      <div className="studio-request-head">
        <p className="studio-request-title">
          {phase === "awaiting" && <span className="studio-request-wait" aria-hidden="true" />}
          {t(requestTitleKey(view))}
        </p>
        {estimate && <span className="studio-request-estimate" data-testid="studio-agent-request-estimate">{estimate}</span>}
      </div>
      {!estimate && <p className="studio-request-unknown" data-testid="studio-agent-request-estimate">{t("studio.request.priceUnknown")}</p>}
      <p className="studio-request-facts" title={facts} data-testid="studio-agent-request-facts">{facts}</p>
      {month && <p className="studio-request-month" data-testid="studio-agent-request-month">{month}</p>}
      <p className={open || !folds ? "studio-request-prompt" : "studio-request-prompt is-folded"} data-testid="studio-agent-request-prompt">{view.prompt}</p>
      {folds && (
        <button type="button" className="studio-link studio-request-more" aria-expanded={open} onClick={() => setOpen((value) => !value)} data-testid="studio-agent-request-more">
          {t(open ? "studio.request.showLess" : "studio.request.showMore")}
        </button>
      )}

      {phase === "awaiting" && (
        <div className="studio-request-actions">
          <button type="button" className="studio-primary is-compact" disabled={busy} onClick={() => void answer(approve, "studio.request.approveFailed")} data-testid="studio-agent-request-approve">
            {t("studio.request.approve")}
            {estimate && <span className="studio-primary-estimate">{`· ${estimate}`}</span>}
          </button>
          <button type="button" className="studio-secondary" disabled={busy} onClick={() => void answer(decline, "studio.request.declineFailed")} data-testid="studio-agent-request-decline">
            {t("studio.request.decline")}
          </button>
        </div>
      )}
      {phase === "generating" && (
        <p className="studio-request-state" role="status"><Loader2 className="size-3.5 studio-spin" />{t("studio.request.generating")}</p>
      )}
      {phase === "done" && (
        <p className="studio-request-state is-done" role="status"><CheckCircle2 className="size-3.5" />{t("studio.request.done")}</p>
      )}
      {phase === "failed" && (
        <p className="studio-request-state is-failed" role="alert"><AlertCircle className="size-3.5" />{t("studio.request.failed", { reason: errorText(failure, t) })}{charged ? ` ${charged}` : ""}</p>
      )}
      {phase === "declined" && <p className="studio-request-state">{t("studio.request.declined")}</p>}
      {phase === "expired" && <p className="studio-request-state">{t("studio.request.expired")}</p>}
    </div>
  )
}
