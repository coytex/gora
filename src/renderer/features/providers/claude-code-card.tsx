/**
 * «Claude Code на сервере»: which CLI version the agents on the server run,
 * the newest published one, «Обновить» and «Откатить», and what the update
 * does to the model list. Filled card, rows, no borders (settings layout).
 * Everything the owner changes is owner-only on the server.
 */
import { useEffect, useRef } from "react"
import { toast } from "sonner"
import { Loader2 } from "../../icons/gora"
import { Button } from "../../components/ui/button"
import { describeModelChange, type ClaudeCodeJob, type ClaudeCodeStatus } from "../../../shared/claude-code"
import { useT, formatDate } from "../../lib/i18n"
import { trpc } from "../../lib/trpc"
import { refreshClaudeModelCatalog } from "../agents/lib/claude-model-catalog-cache"
import { SettingsGroup, SettingsRow, SettingsSection, SettingsStatus, type SettingsStatusTone } from "../settings/settings-layout"

const PHASE_KEYS = {
  checking: "settingsAgents.claudeCode.phase.checking",
  downloading: "settingsAgents.claudeCode.phase.downloading",
  verifying: "settingsAgents.claudeCode.phase.verifying",
  activating: "settingsAgents.claudeCode.phase.activating",
} as const

const ERROR_KEYS: Record<string, string> = {
  "lookup-failed": "settingsAgents.claudeCode.error.lookupFailed",
  "unsupported-platform": "settingsAgents.claudeCode.error.unsupportedPlatform",
  "download-failed": "settingsAgents.claudeCode.error.downloadFailed",
  "checksum-mismatch": "settingsAgents.claudeCode.error.checksumMismatch",
  "probe-failed": "settingsAgents.claudeCode.error.probeFailed",
  "not-installed": "settingsAgents.claudeCode.error.notInstalled",
  busy: "settingsAgents.claudeCode.error.busy",
  failed: "settingsAgents.claudeCode.error.failed",
}

const working = (job: ClaudeCodeJob | undefined) => job?.phase === "checking" || job?.phase === "downloading" || job?.phase === "verifying" || job?.phase === "activating"

export function ClaudeCodeCard() {
  const t = useT()
  const utils = trpc.useUtils()
  const query = trpc.claudeCode.status.useQuery(undefined, {
    refetchInterval: (state: { state: { data: ClaudeCodeStatus | undefined } }) => (working(state.state.data?.job) ? 1500 : false),
  })
  const refresh = () => utils.claudeCode.status.invalidate()
  const fail = (error: { message: string }) => toast.error(t("settingsAgents.claudeCode.toastFailed"), { description: t(ERROR_KEYS[error.message] ?? ERROR_KEYS.failed!) })
  const check = trpc.claudeCode.checkLatest.useMutation({ onSettled: refresh })
  const update = trpc.claudeCode.update.useMutation({ onSettled: refresh, onError: fail })
  const rollback = trpc.claudeCode.rollback.useMutation({ onSettled: refresh, onError: fail })

  // Opening the card looks for a newer version (the server spaces real lookups out).
  const checkedOnOpen = useRef(false)
  useEffect(() => {
    if (checkedOnOpen.current) return
    checkedOnOpen.current = true
    check.mutate({ force: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per mount
  }, [])

  // A finished switch changes the model list: every picker asks again at once.
  const status = (query.data as ClaudeCodeStatus | undefined)?.job ? (query.data as ClaudeCodeStatus) : undefined
  const finished = status?.job.phase === "done" && !status.job.unchanged ? status.job.finishedAt : null
  const refreshedFor = useRef<number | null>(null)
  useEffect(() => {
    if (finished === null || refreshedFor.current === finished) return
    refreshedFor.current = finished
    void refreshClaudeModelCatalog(utils.claude.models)
  }, [finished, utils])

  if (!status) {
    return (
      <SettingsSection title={t("settingsAgents.claudeCode.title")}>
        <SettingsStatus tone="busy" className="px-2 py-1">{t("settingsAgents.shared.loading")}</SettingsStatus>
      </SettingsSection>
    )
  }

  const busy = working(status.job) || update.isPending || rollback.isPending
  const source = status.source === "update" && status.activatedAt !== null
    ? t("settingsAgents.claudeCode.sourceUpdate", { date: formatDate(status.activatedAt, { day: "numeric", month: "short" }) })
    : t("settingsAgents.claudeCode.sourceImage")
  const previous = status.previous
  const previousLabel = previous?.version ? t("settingsAgents.claudeCode.rollbackTo", { version: previous.version }) : t("settingsAgents.claudeCode.backToImage")
  // «Вернуть версию из сборки» as its own action only when the rollback goes somewhere else.
  const offerImage = status.source === "update" && previous?.version !== null

  return (
    <SettingsSection title={t("settingsAgents.claudeCode.title")} description={t("settingsAgents.claudeCode.description")} data-claude-code-card>
      <SettingsGroup aria-label={t("settingsAgents.claudeCode.title")}>
        <SettingsRow label={t("settingsAgents.claudeCode.active")} description={source}>
          <span className="settings-row-value" data-claude-code-active>{status.activeVersion ?? t("settingsAgents.claudeCode.unknownVersion")}</span>
        </SettingsRow>
        <SettingsRow label={t("settingsAgents.claudeCode.latest")} description={status.latest ? undefined : t("settingsAgents.claudeCode.latestUnknown")}>
          {status.latest && <span className="settings-row-value" data-claude-code-latest>{status.latest.version}</span>}
          {status.updateAvailable && status.latest ? (
            <Button size="sm" disabled={busy} onClick={() => update.mutate()}>
              {busy && <Loader2 aria-hidden="true" className="mr-2 h-4 w-4 animate-spin" />}
              {t("settingsAgents.claudeCode.update", { version: status.latest.version })}
            </Button>
          ) : status.latest ? <SettingsStatus tone="ok">{t("settingsAgents.claudeCode.upToDate")}</SettingsStatus> : null}
        </SettingsRow>
        <JobRow job={status.job} />
        {status.job.change && <ChangeRow change={status.job.change} />}
        {(previous || offerImage) && (
          <SettingsRow label={t("settingsAgents.claudeCode.rollback")} description={t("settingsAgents.claudeCode.rollbackHint")}>
            {previous && <Button size="sm" variant="ghost" disabled={busy} onClick={() => rollback.mutate({ target: "previous" })}>{previousLabel}</Button>}
            {offerImage && <Button size="sm" variant="ghost" disabled={busy} onClick={() => rollback.mutate({ target: "image" })}>{t("settingsAgents.claudeCode.backToImage")}</Button>}
          </SettingsRow>
        )}
      </SettingsGroup>
    </SettingsSection>
  )
}

function JobRow({ job }: { job: ClaudeCodeJob }) {
  const t = useT()
  if (job.phase === "idle") return null
  let tone: SettingsStatusTone = "busy"
  let text: string
  if (job.phase === "done") {
    tone = "ok"
    text = job.unchanged
      ? t("settingsAgents.claudeCode.result.unchanged")
      : job.kind === "rollback"
        ? t("settingsAgents.claudeCode.result.rolledBack", { version: job.version ?? "" })
        : t("settingsAgents.claudeCode.result.updated", { version: job.version ?? "" })
  } else if (job.phase === "failed") {
    tone = "error"
    const reason = t(ERROR_KEYS[job.error?.code ?? "failed"] ?? ERROR_KEYS.failed!)
    text = job.error?.detail ? `${reason}: ${job.error.detail}` : reason
  } else {
    text = t(PHASE_KEYS[job.phase], { version: job.version ?? "" })
  }
  return (
    <SettingsRow data-claude-code-job={job.phase}>
      <SettingsStatus tone={tone} role="status">{text}</SettingsStatus>
    </SettingsRow>
  )
}

/** «Fable 5.1 → Fable 5.2», computed from the model lists of the old and the new version. */
function ChangeRow({ change }: { change: NonNullable<ClaudeCodeJob["change"]> }) {
  const t = useT()
  if (!change.before) return null
  const diff = describeModelChange(change.before, change.after)
  const lines = [
    ...diff.changed.map((model) => `${model.from} → ${model.to}`),
    ...(diff.added.length ? [t("settingsAgents.claudeCode.modelsAdded", { names: diff.added.join(", ") })] : []),
    ...(diff.removed.length ? [t("settingsAgents.claudeCode.modelsRemoved", { names: diff.removed.join(", ") })] : []),
  ]
  return (
    <SettingsRow label={t("settingsAgents.claudeCode.models")} description={lines.length ? lines.join(" · ") : t("settingsAgents.claudeCode.modelsSame")} data-claude-code-models />
  )
}
