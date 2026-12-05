"use client"

import { useState, type ReactNode } from "react"
import { Button } from "../../components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../../components/ui/dropdown-menu"
import { AlertTriangle, Bot, Check, ChevronDown, Loader2, Play, RotateCw, Square } from "../../icons/gora"
import { useT } from "../../lib/i18n"
import { usePhoneShell } from "../mobile-shell/viewport"
import { cn } from "../../lib/utils"
import {
  PREVIEW_RUNNER_BUSY_PHASES,
  type PreviewFailureCode,
  type PreviewNothingReason,
  type PreviewRunnerStatus,
  type PreviewStepInfo,
} from "../../../shared/preview-runner"

type Translate = ReturnType<typeof useT>

const FAILURE_KEYS: Record<PreviewFailureCode, Parameters<Translate>[0]> = {
  "install-failed": "chat.preview.runner.failureInstall",
  crashed: "chat.preview.runner.failureCrashed",
  "not-ready": "chat.preview.runner.failureNotReady",
  "start-failed": "chat.preview.runner.failureStart",
  "bad-recipe": "chat.preview.runner.failureBadRecipe",
  "no-free-port": "chat.preview.runner.failureNoPort",
  "ai-unavailable": "chat.preview.runner.failureAiUnavailable",
  "ai-failed": "chat.preview.runner.failureAi",
  "python-deps": "chat.preview.runner.failurePythonDeps",
}

const NOTHING_KEYS: Record<PreviewNothingReason, Parameters<Translate>[0]> = {
  library: "chat.preview.runner.nothingLibrary",
  cli: "chat.preview.runner.nothingCli",
  empty: "chat.preview.runner.nothingEmpty",
  compose: "chat.preview.runner.nothingCompose",
  unknown: "chat.preview.runner.nothingUnknown",
}

/** The failure in the interface language: the code, and for a refused recipe which rule it broke. */
export function failureText(t: Translate, failure: PreviewRunnerStatus["failure"]): string {
  if (failure?.code === "bad-recipe") {
    if (failure.recipeCode === "command") return t("chat.preview.runner.failureBadRecipeCommand")
    if (failure.recipeCode === "cwd") return t("chat.preview.runner.failureBadRecipeCwd")
  }
  return t(FAILURE_KEYS[failure?.code ?? "start-failed"])
}

export function runnerStepText(t: Translate, step: PreviewStepInfo): string {
  const params = step.params ?? {}
  switch (step.code) {
    case "detect":
      return t("chat.preview.runner.stepDetect")
    case "install":
      return t("chat.preview.runner.stepInstall", { manager: params.manager ?? "" })
    case "start":
      return t("chat.preview.runner.stepStart", { label: params.label ?? "" })
    case "wait":
      return t("chat.preview.runner.stepWait", { port: String(params.port ?? "") })
    case "ai-run":
      return t("chat.preview.runner.stepAiRun")
    default:
      return t("chat.preview.runner.stepAiLook")
  }
}

export function isRunnerBusy(status: PreviewRunnerStatus): boolean {
  return PREVIEW_RUNNER_BUSY_PHASES.includes(status.phase)
}

/** The runner panel replaces the empty state in every phase except `running` (then the chip and the page take over). */
export function runnerPanelVisible(status: PreviewRunnerStatus | null | undefined): status is PreviewRunnerStatus {
  return !!status && status.phase !== "running"
}

function LogTail({ lines, open }: { lines: string[]; open?: boolean }) {
  const t = useT()
  return (
    <details open={open} className="w-full max-w-[420px] text-left" data-testid="runner-log-tail">
      <summary className="cursor-pointer select-none text-meta text-muted-foreground hover:text-foreground">{t("chat.preview.runner.logTitle")}</summary>
      <pre className="mt-1.5 max-h-40 overflow-auto rounded-md bg-muted/60 p-2 text-meta font-mono leading-snug text-muted-foreground whitespace-pre-wrap break-all">
        {lines.length ? lines.join("\n") : t("chat.preview.runner.logEmpty")}
      </pre>
    </details>
  )
}

export interface PreviewRunnerPanelProps {
  status: PreviewRunnerStatus
  /** A start, stop or ask is on its way to the server. */
  pending?: boolean
  onStart: () => void
  onStop: () => void
  onAskAi: () => void
  /** Rendered under the actions: the manual port picker. */
  footer?: ReactNode
}

/**
 * The preview's empty state with a runner behind it: one clear action for every phase.
 * Idle: «Запустить превью». Starting: live steps, a log tail and «Остановить». Nothing to
 * preview: why, and «Попросить ИИ разобраться». Failed: why, «Попробовать снова» and «Попросить ИИ починить».
 */
export function PreviewRunnerPanel({ status, pending, onStart, onStop, onAskAi, footer }: PreviewRunnerPanelProps) {
  const t = useT()
  const busy = isRunnerBusy(status)
  return (
    <div className="flex w-full max-w-[460px] flex-col items-center gap-4 text-center" data-testid="runner-panel" data-phase={status.phase}>
      {busy ? (
        <>
          <div className="flex h-12 w-12 items-center justify-center rounded-full bg-muted">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
          </div>
          <p className="text-body font-medium text-foreground">{t("chat.preview.runner.starting")}</p>
          <ol className="flex w-full max-w-[340px] flex-col gap-1.5 text-left" aria-live="polite">
            {status.steps.map((step, index) => (
              <li key={`${step.code}-${index}`} className={cn("flex items-start gap-2 text-meta", step.state === "active" ? "text-foreground" : "text-muted-foreground")}>
                <span className="mt-0.5 flex h-3.5 w-3.5 flex-shrink-0 items-center justify-center">
                  {step.state === "done" ? <Check className="h-3.5 w-3.5" /> : step.state === "failed" ? <AlertTriangle className="h-3.5 w-3.5" /> : <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                </span>
                <span>{runnerStepText(t, step)}</span>
              </li>
            ))}
          </ol>
          {status.aiRunning ? <p className="max-w-[320px] text-meta text-muted-foreground">{t("chat.preview.runner.aiWorking")}</p> : null}
          <LogTail lines={status.logTail} />
          <Button variant="outline" size="sm" onClick={onStop} disabled={pending} className="gap-2">
            <Square className="h-3.5 w-3.5" />
            {t("chat.preview.runner.stop")}
          </Button>
        </>
      ) : status.phase === "nothing" ? (
        <>
          <p className="text-body font-medium text-foreground">{t("chat.preview.runner.nothingTitle")}</p>
          <p className="max-w-[340px] text-meta text-muted-foreground">
            {status.nothing?.message
              ? t("chat.preview.runner.nothingAi", { message: status.nothing.message })
              : t(NOTHING_KEYS[status.nothing?.reason ?? "unknown"])}
          </p>
          {status.aiAvailable ? (
            <>
              <Button variant="outline" size="sm" onClick={onAskAi} disabled={pending} className="gap-2">
                <Bot className="h-4 w-4" />
                {t("chat.preview.runner.askAiLook")}
              </Button>
              <p className="max-w-[320px] text-meta text-muted-foreground">{t("chat.preview.runner.aiNote")}</p>
            </>
          ) : null}
        </>
      ) : status.phase === "failed" ? (
        <>
          <div className="flex h-12 w-12 items-center justify-center rounded-full bg-muted">
            <AlertTriangle className="h-5 w-5 text-muted-foreground" />
          </div>
          <p className="text-body font-medium text-foreground">{t("chat.preview.runner.failedTitle")}</p>
          <p className="max-w-[340px] text-meta text-muted-foreground">{failureText(t, status.failure)}</p>
          {status.failure?.message ? (
            // The runner's own words are English and technical: shown as such, under a heading in the interface language.
            <details className="w-full max-w-[420px] text-left" data-testid="runner-failure-detail">
              <summary className="cursor-pointer select-none text-meta text-muted-foreground hover:text-foreground">{t("chat.preview.runner.technicalDetails")}</summary>
              <p className="mt-1.5 break-words rounded-md bg-muted/60 p-2 text-meta font-mono text-muted-foreground">{status.failure.message}</p>
            </details>
          ) : null}
          <LogTail lines={status.logTail} />
          <div className="flex flex-wrap items-center justify-center gap-2">
            <Button size="sm" onClick={onStart} disabled={pending} className="gap-2">
              <RotateCw className="h-4 w-4" />
              {t("chat.preview.runner.retry")}
            </Button>
            {status.aiAvailable ? (
              <Button variant="outline" size="sm" onClick={onAskAi} disabled={pending} className="gap-2">
                <Bot className="h-4 w-4" />
                {t("chat.preview.runner.askAiFix")}
              </Button>
            ) : null}
          </div>
        </>
      ) : (
        <>
          <Button size="lg" onClick={onStart} disabled={pending} className="gap-2" data-testid="runner-start">
            <Play className="h-4 w-4" />
            {t("chat.preview.runner.start")}
          </Button>
          {status.trusted === false ? <TrustNotice /> : null}
          <p className="max-w-[320px] text-meta text-muted-foreground">
            {status.stoppedReason === "restart"
              ? t("chat.preview.runner.stoppedRestart")
              : status.stoppedReason === "idle"
                ? t("chat.preview.runner.stoppedIdle")
                : status.stoppedReason === "evicted"
                  ? t("chat.preview.runner.stoppedEvicted")
                  : t("chat.preview.runner.startHint")}
          </p>
        </>
      )}
      {footer}
    </div>
  )
}

export interface PreviewRunnerChipProps {
  status: PreviewRunnerStatus
  logOpen: boolean
  onRestart: () => void
  onStop: () => void
  onToggleLog: () => void
}

/** A running preview: a small chip in the toolbar with «Перезапустить», «Остановить», «Показать лог». */
export function PreviewRunnerChip({ status, logOpen, onRestart, onStop, onToggleLog }: PreviewRunnerChipProps) {
  const t = useT()
  if (status.phase !== "running" || status.port === null) return null
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          title={t("chat.preview.runner.chipTitle", { port: String(status.port) })}
          data-testid="runner-chip"
          className="flex h-7 flex-shrink-0 items-center gap-1.5 rounded-sm bg-muted/60 px-2 text-meta text-muted-foreground transition-colors hover:text-foreground"
        >
          <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" aria-hidden />
          {t("chat.preview.runner.chipRunning", { port: String(status.port) })}
          <ChevronDown className="h-3 w-3" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={onRestart}>
          <RotateCw className="mr-2 h-4 w-4" />
          {t("chat.preview.runner.restart")}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={onStop}>
          <Square className="mr-2 h-4 w-4" />
          {t("chat.preview.runner.stop")}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={onToggleLog}>{logOpen ? t("chat.preview.runner.hideLog") : t("chat.preview.runner.showLog")}</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** The log of a running preview, under the page. */
export function PreviewRunnerLog({ lines, onClose }: { lines: string[]; onClose: () => void }) {
  const t = useT()
  return (
    <div className="absolute inset-x-0 bottom-0 z-10 flex max-h-[45%] flex-col border-t border-border bg-background" data-testid="runner-log">
      <div className="flex h-7 flex-shrink-0 items-center justify-between px-2">
        <span className="text-meta text-muted-foreground">{t("chat.preview.runner.logTitle")}</span>
        <Button variant="ghost" size="sm" onClick={onClose} className="h-6 px-2 text-meta">
          {t("chat.preview.runner.hideLog")}
        </Button>
      </div>
      <pre className="min-h-0 flex-1 overflow-auto px-2 pb-2 text-meta font-mono leading-snug text-muted-foreground whitespace-pre-wrap break-all">
        {lines.length ? lines.join("\n") : t("chat.preview.runner.logEmpty")}
      </pre>
    </div>
  )
}

/** The first-start trust notice: the full text on a desktop; on a phone one short line and «Подробнее» for the rest. */
export function TrustNotice() {
  const t = useT()
  const phone = usePhoneShell()
  const [more, setMore] = useState(false)
  if (!phone || more) return <p className="max-w-[340px] text-meta text-muted-foreground" data-testid="runner-trust-notice">{t("chat.preview.runner.trustNotice")}</p>
  return (
    <p className="max-w-[340px] text-meta text-muted-foreground" data-testid="runner-trust-notice">
      {t("chat.preview.runner.trustShort")}{" "}
      <button type="button" className="underline" data-testid="runner-trust-more" onClick={() => setMore(true)}>{t("chat.preview.runner.trustMore")}</button>
    </p>
  )
}
