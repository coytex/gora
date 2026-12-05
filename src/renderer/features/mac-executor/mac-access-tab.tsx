import { useEffect, useState } from "react"
import { Button } from "../../components/ui/button"
import { IconAction } from "../../components/ui/icon-action"
import { RefreshCw } from "../../icons/gora"
import { Checkbox } from "../../components/ui/checkbox"
import { Switch } from "../../components/ui/switch"
import { SegmentedControl } from "../../components/ui/segmented-control"
import { SettingsActions, SettingsCaption, SettingsGroup, SettingsRow, SettingsSection, SettingsStatus } from "../settings/settings-layout"
import { trpc } from "../../lib/trpc"
import { useRuntimeTarget } from "../../lib/runtime-target"
import { STANDING_SCOPES, type Scope, type StandingDuration } from "../../../shared/executor-protocol/schemas"
import { executorStandingScopeShort, type AccessRequestView } from "../../../shared/executor-protocol/local-api"
import { connectionLabel, permissionLabel, standingUntil, stopAllAccess, useExecutor } from "./index"
import { currentIntlLocale, useT } from "../../lib/i18n"

const SCOPE_HINT_KEYS: Record<string, string> = { terminal: "terminal", "files.rw": "filesRw", "ui.app": "uiApp", "ui.browser": "uiBrowser", "ui.preview": "uiPreview", "ios.simulator": "iosSimulator", "install.typed": "installTyped" }
const DURATION_KEYS: { value: StandingDuration; key: string }[] = [
  { value: "until-off", key: "untilOff" },
  { value: "8h", key: "h8" },
  { value: "24h", key: "h24" },
  { value: "forever", key: "forever" },
]
const OP_FAMILIES = ["terminal", "files", "ui", "browser", "preview", "ios", "install"]
const RESULT_KEYS = ["success", "error", "rejected", "unknown", "pending", "approved", "denied", "stopped"]
const RESULT_TONE: Record<string, string> = { error: "text-destructive", rejected: "text-destructive", denied: "text-destructive" }
const NEEDED_PERMISSIONS = ["accessibility", "screen-recording"] as const

function timeLabel(at: number): string {
  const date = new Date(at), today = new Date()
  const locale = currentIntlLocale()
  const time = date.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" })
  // An older entry keeps one line in the narrow time column: «26.11 21:51»
  return date.toDateString() === today.toDateString() ? time : `${date.toLocaleDateString(locale, { day: "2-digit", month: "2-digit" })} ${time}`
}

function ActivityList({ enabled }: { enabled: boolean }) {
  const t = useT()
  const activity = trpc.macExecutor.activity.useQuery({ limit: 30 }, { enabled, refetchInterval: enabled ? 5000 : false })
  if (!enabled) return <SettingsCaption className="px-4 py-2.5">{t("macDock.macExecutor.tab.activityNeedsServer")}</SettingsCaption>
  const entries = activity.data?.entries ?? []
  if (activity.isLoading) return <SettingsCaption className="px-4 py-2.5">{t("macDock.macExecutor.tab.loading")}</SettingsCaption>
  if (!entries.length) return <SettingsCaption className="px-4 py-2.5">{t("macDock.macExecutor.tab.noActivity")}</SettingsCaption>
  return <ol className="divide-y divide-hairline" aria-label={t("macDock.macExecutor.tab.activityLabel")}>
    {/* The same inner gutter as a settings row: the list sits in a card, so its text must not touch the rounded edge */}
    {entries.map(entry => <li key={entry.id} className="grid grid-cols-[88px_1fr_auto] items-baseline gap-3 px-4 py-2.5">
      <span className="whitespace-nowrap font-mono text-meta tabular-nums text-muted-foreground">{timeLabel(entry.at)}</span>
      <span className="min-w-0">
        <span className="text-caption text-ink-secondary">{t(`macDock.macExecutor.tab.family.${entry.kind === "command" && entry.op ? (OP_FAMILIES.includes(entry.op.split(".")[0]!) ? entry.op.split(".")[0]! : "action") : entry.kind === "access" ? "access" : "stop"}`)}</span>
        <span className="block truncate font-mono text-meta text-foreground" title={entry.summary}>{entry.summary}</span>
      </span>
      <span className={`whitespace-nowrap text-right text-meta ${RESULT_TONE[entry.result] ?? "text-muted-foreground"}`}>{RESULT_KEYS.includes(entry.result) ? t(`macDock.macExecutor.tab.result.${entry.result}`) : entry.result}</span>
    </li>)}
  </ol>
}

/** One quiet row: the owner starts the file self-test; the result is a short list of checks, each with ✓ or ✗ and one line. */
function FilesSelfTest() {
  const t = useT()
  const selfTest = trpc.macExecutorLocal.filesSelfTest.useMutation()
  const [copied, setCopied] = useState(false)
  const report = selfTest.data
  const copy = () => {
    if (!report) return
    void navigator.clipboard.writeText(report.text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000) }).catch(() => {})
  }
  return <>
    <SettingsRow label={t("macDock.macExecutor.tab.selfTestLabel")} description={t("macDock.macExecutor.tab.selfTestDescription")}>
      <Button size="sm" variant="outline" disabled={selfTest.isPending} onClick={() => { setCopied(false); selfTest.mutate() }}>{selfTest.isPending ? t("macDock.macExecutor.tab.selfTestRunning") : t("macDock.macExecutor.tab.selfTestRun")}</Button>
    </SettingsRow>
    {selfTest.isError && <SettingsCaption className="px-4 py-2.5 text-destructive">{t("macDock.macExecutor.tab.selfTestFailed")}</SettingsCaption>}
    {report && <>
      <ol className="divide-y divide-hairline" aria-label={t("macDock.macExecutor.tab.selfTestLabel")}>
        {report.facts.map(fact => <li key={fact.label} className="grid grid-cols-[16px_1fr] items-baseline gap-3 px-4 py-1.5 text-meta text-muted-foreground"><span aria-hidden>·</span><span className="min-w-0 truncate" title={`${fact.label}: ${fact.value}`}>{fact.label}: {fact.value}</span></li>)}
        {report.rows.map(row => <li key={row.id} className="grid grid-cols-[16px_1fr] items-baseline gap-3 px-4 py-1.5 text-meta">
          <span className={row.ok ? "text-muted-foreground" : "text-destructive"} aria-label={row.ok ? "ok" : "failed"}>{row.ok ? "✓" : "✗"}</span>
          <span className="min-w-0 truncate" title={`${row.title} — ${row.detail}`}><span className="text-foreground">{row.title}</span><span className="text-muted-foreground"> — {row.detail}</span></span>
        </li>)}
      </ol>
      <SettingsActions>
        <span className={`mr-auto text-meta ${report.failed ? "text-destructive" : "text-muted-foreground"}`}>{t("macDock.macExecutor.tab.selfTestSummary", { passed: report.passed, total: report.rows.length })}</span>
        <Button size="sm" variant="ghost" onClick={copy}>{copied ? t("macDock.macExecutor.tab.selfTestCopied") : t("macDock.macExecutor.tab.selfTestCopy")}</Button>
      </SettingsActions>
    </>}
  </>
}

/** Settings → «Доступ ИИ к Mac»: one page from switching on to standing access. */
export function MacAccessTab() {
  const t = useT()
  const { state, api, error, setError } = useExecutor()
  const runtime = useRuntimeTarget()
  const serverConnected = runtime.target?.kind === "server" && runtime.target.status === "connected"
  const [busy, setBusy] = useState(false)
  const [permissions, setPermissions] = useState<AccessRequestView["permissions"]>([])
  const [mode, setMode] = useState<"on-request" | "standing">(state.standing ? "standing" : "on-request")
  const [scopes, setScopes] = useState<Scope[]>([...STANDING_SCOPES])
  const [duration, setDuration] = useState<StandingDuration>("until-off")
  const setStanding = trpc.macExecutorLocal.setStanding.useMutation()
  const pause = trpc.macExecutorLocal.pauseForVault.useMutation()
  const resume = trpc.macExecutorLocal.resumeAfterVault.useMutation()
  // Follow the Mac: switch-off, «Стоп» from the phone and expiry all end
  // standing mode. A draft («Постоянный доступ» picked, not yet confirmed)
  // stays until standing mode itself changes.
  const hasStanding = !!state.standing
  useEffect(() => { setMode(hasStanding ? "standing" : "on-request") }, [hasStanding])
  // macOS permissions are local and need no connection: probe them right away.
  useEffect(() => { if (api) void api.checkPermissions().then(setPermissions).catch(() => {}) }, [api])
  if (!api) return <SettingsSection><SettingsCaption>{t("macDock.macExecutor.settings.notConfigured")}</SettingsCaption></SettingsSection>
  const run = async (action: () => Promise<unknown>) => {
    setBusy(true); setError(undefined)
    // i18n-ignore: detects Russian text in server errors, not UI
    try { await action() } catch (e) { setError(e instanceof Error && /[А-Яа-яЁё]/.test(e.message) ? e.message : t("macDock.macExecutor.tab.actionFailed")) } finally { setBusy(false) }
  }
  const standing = state.standing
  const paired = !!state.pairedServer
  const shown = NEEDED_PERMISSIONS.map(permission => permissions.find(p => p.permission === permission) ?? { permission, status: "unknown", settings: "" })
  const active = state.grants.filter(g => g.state !== "ended")
  const failure = error ?? state.error
  const connectionTone = state.connection === "connected" ? "ok" : state.connection === "stopped" ? "neutral" : "warning"

  return <>
    <SettingsSection id="setup" title={t("macDock.macExecutor.tab.setupTitle")} description={t("macDock.macExecutor.tab.setupDescription")}>
      <SettingsGroup>
        {paired && <SettingsRow label={t("macDock.macExecutor.tab.enableLabel")} description={t("macDock.macExecutor.tab.enableDescription")} htmlFor="mac-access-enabled">
          <Switch id="mac-access-enabled" checked={state.enabled} disabled={busy} onCheckedChange={checked => void run(() => api.setEnabled(checked))} />
        </SettingsRow>}
        {state.restoreRequired && <SettingsRow label={t("macDock.macExecutor.tab.restoreAccess")} description={t("macDock.macExecutor.tab.restoreAccessHint")}>
          <Button size="sm" disabled={busy} onClick={() => void run(() => api.restoreAccess())}>{t("macDock.macExecutor.tab.restore")}</Button>
        </SettingsRow>}
        <SettingsRow label={t("macDock.macExecutor.tab.server")} description={paired ? <span className="break-all">{t("macDock.macExecutor.tab.fingerprint", { label: state.pairedServer!.label, fingerprint: state.pairedServer!.fingerprint })}</span> : t("macDock.macExecutor.tab.notPairedYet")}>
          <SettingsStatus tone={paired ? connectionTone : "neutral"}>{paired ? connectionLabel(state.connection) : t("macDock.macExecutor.tab.notPaired")}</SettingsStatus>
        </SettingsRow>
        <SettingsActions>
          <Button size="sm" variant={paired ? "outline" : "default"} disabled={busy || !serverConnected} onClick={() => void run(() => api.pair())}>{paired ? t("macDock.macExecutor.tab.repair") : t("macDock.macExecutor.tab.pair")}</Button>
          {paired && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run(() => api.unpair())}>{t("macDock.macExecutor.tab.unpair")}</Button>}
        </SettingsActions>
        {!serverConnected && <SettingsCaption>{t("macDock.macExecutor.tab.connectFirst")}</SettingsCaption>}
        {failure && <SettingsStatus tone="warning">{failure}</SettingsStatus>}
      </SettingsGroup>
    </SettingsSection>

    {paired && <>
    <SettingsSection id="permissions" title={t("macDock.macExecutor.tab.permissionsTitle")} description={t("macDock.macExecutor.tab.permissionsDescription")} actions={<IconAction label={t("macDock.macExecutor.tab.recheck")} disabled={busy} onClick={() => void run(async () => setPermissions(await api.checkPermissions()))}><RefreshCw /></IconAction>}>
      <SettingsGroup>
        {shown.map(p => <SettingsRow key={p.permission} label={permissionLabel(p.permission)} description={p.permission === "accessibility" ? t("macDock.macExecutor.tab.accessibilityHint") : t("macDock.macExecutor.tab.screenHint")}>
          {p.status === "granted" ? <SettingsStatus tone="ok">{t("macDock.macExecutor.tab.granted")}</SettingsStatus> : !permissions.some(probed => probed.permission === p.permission) ? <SettingsStatus tone="neutral">{t("macDock.macExecutor.tab.notChecked")}</SettingsStatus> : <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(() => api.openPermission(p.permission))}>{t("macDock.macExecutor.tab.openMacSettings")}</Button>}
        </SettingsRow>)}
      </SettingsGroup>
    </SettingsSection>

    <SettingsSection id="mode" title={t("macDock.macExecutor.tab.modeTitle")} description={t("macDock.macExecutor.tab.modeDescription")}>
      <SettingsGroup>
        <SettingsRow label={t("macDock.macExecutor.tab.mode")}>
          <SegmentedControl size="sm" aria-label={t("macDock.macExecutor.tab.modeTitle")} value={mode} disabled={busy || !state.enabled} onChange={value => {
            setMode(value)
            if (value === "on-request" && standing) void run(() => setStanding.mutateAsync(null))
          }} options={[{ value: "on-request", label: t("macDock.macExecutor.tab.onRequest") }, { value: "standing", label: t("macDock.macExecutor.tab.standing") }]} />
        </SettingsRow>
        {mode === "standing" && !standing && <>
          <SettingsRow label={t("macDock.macExecutor.tab.whatAllowed")} stacked>
            <div className="grid gap-2">
              {STANDING_SCOPES.map(scope => <label key={scope} className="flex items-start gap-2 text-body">
                <Checkbox className="mt-0.5" checked={scopes.includes(scope)} disabled={busy} onCheckedChange={checked => setScopes(current => checked === true ? [...current, scope] : current.filter(s => s !== scope))} />
                <span><span className="text-foreground">{executorStandingScopeShort(scope, t)}</span><span className="block text-caption text-muted-foreground">{SCOPE_HINT_KEYS[scope] ? t(`macDock.macExecutor.tab.hints.${SCOPE_HINT_KEYS[scope]}`) : ""}</span></span>
              </label>)}
            </div>
          </SettingsRow>
          <SettingsRow label={t("macDock.macExecutor.tab.term")}>
            <SegmentedControl size="sm" aria-label={t("macDock.macExecutor.tab.standingTermLabel")} value={duration} disabled={busy} onChange={setDuration} options={DURATION_KEYS.map(d => ({ value: d.value, label: t(`macDock.macExecutor.tab.durations.${d.key}`) }))} />
          </SettingsRow>
          <SettingsActions>
            <Button size="sm" disabled={busy || !scopes.length || !paired || !state.serverSupportsStanding} onClick={() => void run(() => setStanding.mutateAsync({ scopes, duration }))}>{t("macDock.macExecutor.tab.enableStanding")}</Button>
          </SettingsActions>
          {duration === "forever" && <SettingsCaption>{t("macDock.macExecutor.tab.foreverCaption")}</SettingsCaption>}
          <SettingsCaption>{t("macDock.macExecutor.tab.standingCaption")}</SettingsCaption>
          {paired && state.connection === "connected" && !state.serverSupportsStanding && <SettingsCaption className="text-destructive">{t("macDock.macExecutor.tab.serverNoStanding")}</SettingsCaption>}
        </>}
        {standing && <>
          <SettingsRow label={t("macDock.macExecutor.tab.standingOn")} description={t("macDock.macExecutor.tab.standingDetails", { scopes: standing.scopes.map(scope => executorStandingScopeShort(scope, t)).join(", "), until: standingUntil(standing) })}>
            <SettingsStatus tone={standing.vaultPaused || standing.vaultBlocked ? "warning" : "ok"}>{standing.vaultPaused || standing.vaultBlocked ? t("macDock.macExecutor.tab.waitsVault") : t("macDock.macExecutor.tab.working")}</SettingsStatus>
          </SettingsRow>
          {(standing.scopes.includes("terminal") || standing.scopes.includes("ui.app")) && <SettingsRow label={t("macDock.macExecutor.tab.vault")} description={standing.vaultPaused ? t("macDock.macExecutor.tab.vaultOpen") : standing.vaultBlocked ? t("macDock.macExecutor.tab.vaultBlocked") : t("macDock.macExecutor.tab.vaultClosed")}>
            {standing.vaultPaused || standing.vaultBlocked
              ? <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(() => resume.mutateAsync())}>{t("macDock.macExecutor.tab.closeAndResume")}</Button>
              : <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(() => pause.mutateAsync())}>{t("macDock.macExecutor.tab.pauseToOpen")}</Button>}
          </SettingsRow>}
          <SettingsActions>
            <Button size="sm" variant="outline" className="text-destructive" disabled={busy} onClick={() => void run(() => setStanding.mutateAsync(null))}>{t("macDock.macExecutor.tab.standingOff")}</Button>
          </SettingsActions>
        </>}
      </SettingsGroup>
    </SettingsSection>

    <SettingsSection id="activity" title={t("macDock.macExecutor.tab.activityTitle")} description={t("macDock.macExecutor.tab.activityDescription")} actions={(active.length > 0 || standing) ? <Button size="sm" variant="outline" className="text-destructive" disabled={busy} onClick={() => void run(() => stopAllAccess(api, !!standing))}>{t("macDock.macExecutor.tab.stopEverything")}</Button> : undefined}>
      <SettingsGroup>
        <ActivityList enabled={serverConnected} />
        <FilesSelfTest />
      </SettingsGroup>
    </SettingsSection>
    </>}
  </>
}
