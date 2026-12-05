"use client"

import { toast } from "sonner"
import { AlertTriangle, Check, Loader2, Lock } from "../../icons/gora"
import { formatDate, useT } from "../../lib/i18n"
import { trpc } from "../../lib/trpc"
import { cn } from "../../lib/utils"
import { SCREEN_STATES, type ApprovalStage } from "../../../shared/design"
import type { DesignFinding, DesignOverview, DesignOverviewScreen, StateDotStatus } from "../../../shared/design-findings"
import { STRUCTURE_POLL, structurePollOptions } from "./structure-poll"

const STAGES: readonly ApprovalStage[] = ["brand", "ux"]
const SEVERITIES = ["block", "warn", "hint"] as const

function Section({ title, count, children, testId }: { title: string; count?: number; children: React.ReactNode; testId: string }) {
  return (
    <section className="flex min-w-0 flex-col gap-1" data-testid={testId}>
      <h3 className="flex items-baseline gap-1.5 text-meta font-medium text-muted-foreground">
        {title}
        {count !== undefined ? <span className="tabular-nums">{count}</span> : null}
      </h3>
      {children}
    </section>
  )
}

/** Five dots in the order of SCREEN_STATES: filled = described, dash = not needed, amber ring = missing. */
function StateDots({ states }: { states: DesignOverviewScreen["states"] }) {
  const t = useT()
  const byId = new Map(states.map((s) => [s.id, s.status]))
  return (
    <span className="flex flex-shrink-0 items-center gap-1" data-testid="design-state-dots">
      {SCREEN_STATES.map((id) => {
        const status: StateDotStatus = byId.get(id) ?? "missing"
        const title = t("structure.design.dotTitle", { state: id, status: t(`structure.design.dot.${status}`) })
        return status === "described" ? (
          <span key={id} className="h-2 w-2 rounded-full bg-foreground/60" title={title} role="img" aria-label={title} data-state={id} data-status={status} />
        ) : status === "notNeeded" ? (
          <span key={id} className="flex h-2 w-2 items-center justify-center" title={title} role="img" aria-label={title} data-state={id} data-status={status}>
            <span className="h-px w-2 bg-muted-foreground/60" />
          </span>
        ) : (
          <span key={id} className="h-2 w-2 rounded-full border border-amber-500 bg-transparent" title={title} role="img" aria-label={title} data-state={id} data-status={status} />
        )
      })}
    </span>
  )
}

const chip = "inline-flex flex-shrink-0 items-center gap-1 rounded-full bg-foreground/[0.06] px-2 text-meta leading-5 text-muted-foreground"

function Finding({ f }: { f: DesignFinding }) {
  return (
    <li className="flex min-w-0 flex-col gap-0.5 rounded-md px-2 py-1 hover:bg-foreground/[0.04]" data-testid="design-finding" data-severity={f.severity} data-rule={f.rule}>
      <div className="flex min-w-0 items-baseline gap-2 text-body text-foreground">
        <span className="flex-shrink-0 font-mono text-meta text-muted-foreground">{f.rule}</span>
        <span className="min-w-0 flex-shrink-0 truncate font-mono text-meta" title={f.where}>{f.where}</span>
        <span className="min-w-0 flex-1 break-words">{f.message}</span>
      </div>
      {f.fix ? <p className="break-words text-meta text-muted-foreground">{f.fix}</p> : null}
    </li>
  )
}

function OverviewBody({ overview }: { overview: DesignOverview }) {
  const t = useT()
  const { brand, components, screens, journeys, findings, findingsTotal, findingsCap } = overview
  const total = findingsTotal.block + findingsTotal.warn + findingsTotal.hint
  return (
    <>
      <Section title={t("structure.design.brand")} testId="design-brand">
        {brand.present ? (
          <div className="flex min-w-0 flex-col gap-1 px-2">
            {brand.summary ? <p className="break-words text-body text-foreground">{brand.summary}</p> : null}
            {brand.mood ? <p className="break-words text-meta text-muted-foreground">{brand.mood}</p> : null}
            <div className="flex flex-wrap gap-1.5">
              <span className={chip}>{t("structure.design.tokens", { count: brand.tokens })}</span>
              <span className={chip}>{t("structure.design.typeSteps", { count: brand.typeSteps })}</span>
              <span className={chip}>{t("structure.design.rules", { count: brand.rules })}</span>
              <span className={chip}>{t("structure.design.prohibitions", { count: brand.prohibitions })}</span>
            </div>
          </div>
        ) : (
          <p className="px-2 text-meta text-muted-foreground">{t("structure.design.brandNone")}</p>
        )}
      </Section>

      {components.length > 0 ? (
        <Section title={t("structure.design.components")} count={components.length} testId="design-components">
          <ul className="flex flex-col">
            {components.map((c) => (
              <li key={c.key} className="flex min-w-0 items-center gap-2 rounded-md px-2 py-1 text-body hover:bg-foreground/[0.04]" data-testid="design-component">
                <span className="min-w-0 flex-1 truncate text-foreground">{c.name}</span>
                <span className="flex-shrink-0 text-meta tabular-nums text-muted-foreground">{t("structure.design.states", { count: c.states })}</span>
                {c.missing.length > 0 ? (
                  <span className="flex-shrink-0 text-amber-600 dark:text-amber-400" title={t("structure.design.componentMissing", { list: c.missing.join(", ") })} data-testid="design-component-warning">
                    <AlertTriangle className="h-3.5 w-3.5" />
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        </Section>
      ) : null}

      {screens.length > 0 ? (
        <Section title={t("structure.design.screens")} count={screens.length} testId="design-screens">
          <ul className="flex flex-col">
            {screens.map((s) => (
              <li key={s.key} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 rounded-md px-2 py-1 text-body hover:bg-foreground/[0.04]" data-testid="design-screen" data-key={s.key}>
                <span className="min-w-0 flex-1 truncate text-foreground" title={s.name}>{s.name}</span>
                <span className="min-w-0 max-w-[40%] flex-shrink truncate font-mono text-meta text-muted-foreground" title={s.route}>{s.route}</span>
                <StateDots states={s.states} />
                <span className="flex-shrink-0 text-meta tabular-nums text-muted-foreground" data-testid="design-screen-bound">{t("structure.design.bound", { bound: s.actions.bound, total: s.actions.total })}</span>
                {!s.built ? <span className={chip} data-testid="design-screen-unbuilt">{t("structure.design.unbuilt")}</span> : null}
                {s.claimedBy ? (
                  <span className="flex-shrink-0 text-muted-foreground" title={t("structure.design.claimedBy", { who: s.claimedBy })} role="img" aria-label={t("structure.design.claimedBy", { who: s.claimedBy })} data-testid="design-screen-claim">
                    <Lock className="h-3.5 w-3.5" />
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        </Section>
      ) : null}

      {journeys.length > 0 ? (
        <Section title={t("structure.design.journeys")} count={journeys.length} testId="design-journeys">
          <ul className="flex flex-col">
            {journeys.map((j) => (
              <li key={j.key} className="flex min-w-0 items-center gap-2 rounded-md px-2 py-1 text-body hover:bg-foreground/[0.04]" data-testid="design-journey" data-ok={String(j.ok)}>
                <span className="min-w-0 flex-1 truncate text-foreground">{j.name}</span>
                <span className="flex-shrink-0 text-meta tabular-nums text-muted-foreground">{t("structure.design.steps", { count: j.steps })}</span>
                {j.ok ? (
                  <Check className="h-3.5 w-3.5 flex-shrink-0 text-muted-foreground" aria-label={t("structure.design.journeyOk")} />
                ) : (
                  <AlertTriangle className="h-3.5 w-3.5 flex-shrink-0 text-amber-600 dark:text-amber-400" aria-label={t("structure.design.journeyBroken")} />
                )}
              </li>
            ))}
          </ul>
        </Section>
      ) : null}

      <Section title={t("structure.design.findings")} count={total} testId="design-findings">
        {total === 0 ? (
          <p className="px-2 text-meta text-muted-foreground">{t("structure.design.noFindings")}</p>
        ) : (
          SEVERITIES.map((sev) => {
            const rows = findings.filter((f) => f.severity === sev)
            if (findingsTotal[sev] === 0 && rows.length === 0) return null
            return (
              <div key={sev} className="flex min-w-0 flex-col" data-testid="design-findings-group" data-severity={sev}>
                <p className={cn("flex items-baseline gap-1.5 px-2 text-meta", sev === "block" ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground")}>
                  {t(`structure.design.severity.${sev}`)}
                  <span className="tabular-nums">{findingsTotal[sev]}</span>
                </p>
                <ul className="flex flex-col">{rows.map((f, i) => <Finding key={`${f.rule}:${f.where}:${i}`} f={f} />)}</ul>
              </div>
            )
          })
        )}
        {findings.length < total ? <p className="px-2 text-meta text-muted-foreground" data-testid="design-findings-cap">{t("structure.design.capNote", { cap: findingsCap })}</p> : null}
      </Section>
    </>
  )
}

/**
 * The «Интерфейс» view of the Схема tab: the design layer as a compact list (no editor, no canvas). The stage strip with
 * the owner's approval buttons on top, then the brand, components, screens, journeys and the findings of the checks.
 */
export function DesignList({ projectId }: { projectId: string }) {
  const t = useT()
  const utils = trpc.useUtils()
  const query = trpc.design.get.useQuery({ projectId }, structurePollOptions(STRUCTURE_POLL.get))
  const approve = trpc.design.approve.useMutation()
  const unapprove = trpc.design.unapprove.useMutation()
  const pending = approve.isPending || unapprove.isPending
  const snapshot = query.data

  const act = async (stage: ApprovalStage, revoke: boolean) => {
    try {
      if (revoke) await unapprove.mutateAsync({ projectId, stage })
      else await approve.mutateAsync({ projectId, stage })
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("structure.design.loadFailed"))
    } finally {
      void utils.design.get.invalidate()
    }
  }

  if (!snapshot) {
    return (
      <div className="flex h-full items-center justify-center p-6" data-testid="design-loading">
        {query.isError ? (
          <p className="text-meta text-muted-foreground">{t("structure.design.loadFailed")}</p>
        ) : (
          <p className="flex items-center gap-2 text-meta text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin" />{t("structure.design.loading")}</p>
        )}
      </div>
    )
  }
  if (!snapshot.exists) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center" data-testid="design-empty">
        <p className="text-heading font-medium text-foreground">{t("structure.design.emptyTitle")}</p>
        <p className="max-w-sm text-body text-muted-foreground">{t("structure.design.emptyHint")}</p>
      </div>
    )
  }

  return (
    <div className="flex min-w-0 flex-col gap-3 pb-2" data-testid="design-list">
      <div className="flex min-w-0 flex-wrap gap-x-4 gap-y-1.5" data-testid="design-stages">
        {STAGES.map((stage) => {
          const s = snapshot.stages[stage]
          const approved = s.status === "approved"
          const statusKey = approved ? "approved" : s.changedSinceApproval ? "changed" : "proposed"
          const noFiles = s.files === 0
          return (
            <div key={stage} className="flex min-w-0 items-center gap-2 rounded-md bg-foreground/[0.04] px-2 py-1" data-testid="design-stage" data-stage={stage} data-status={s.status}>
              <span className="text-body font-medium text-foreground">{t(`structure.design.stage.${stage}`)}</span>
              <span className={cn("text-meta", statusKey === "changed" ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground")} data-testid="design-stage-status">
                {t(`structure.design.status.${statusKey}`)}
                {approved && s.approvedAt ? ` · ${t("structure.design.approvedAt", { date: formatDate(s.approvedAt, { day: "numeric", month: "short" }) })}` : ""}
              </span>
              <button
                type="button"
                className="flex h-6 flex-shrink-0 items-center rounded-md bg-foreground/[0.08] px-2 text-meta text-foreground hover:bg-foreground/[0.12] disabled:pointer-events-none disabled:opacity-50"
                disabled={pending || (!approved && noFiles)}
                title={!approved && noFiles ? t("structure.design.approveNoFiles") : undefined}
                onClick={() => void act(stage, approved)}
                data-testid={approved ? "design-unapprove" : "design-approve"}
              >
                {t(approved ? "structure.design.unapprove" : "structure.design.approve")}
              </button>
            </div>
          )
        })}
      </div>
      <OverviewBody overview={snapshot.overview} />
    </div>
  )
}
