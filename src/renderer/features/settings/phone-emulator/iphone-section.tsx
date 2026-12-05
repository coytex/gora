import { useCallback, useEffect, useRef, useState } from "react"
import { toast } from "sonner"
import { Button } from "../../../components/ui/button"
import { Select, SelectContent, SelectItem, SelectTrigger } from "../../../components/ui/select"
import { Download, ExternalLink, Plus, RefreshCw, X } from "../../../icons/gora"
import { useT } from "../../../lib/i18n"
import { trpc } from "../../../lib/trpc"
import {
  IOS_IDB_INSTALL_ESTIMATE_BYTES, IOS_RUNTIME_DOWNLOAD_ESTIMATE_BYTES, IOS_XCODE_DOWNLOAD_ESTIMATE_BYTES, IOS_XCODE_INSTALLED_ESTIMATE_BYTES,
  type IosSetupArgs, type IosSetupJob, type IosSetupOutcome, type IosSetupState,
} from "../../../../shared/executor-protocol/ios"
import type { IosSimulatorBridge } from "../../../../shared/ios-simulator-bridge"
import { SettingsGroup, SettingsRow, SettingsSection } from "../settings-layout"
import { formatBytes, formatDuration, percentOf } from "../local-models/format"
import { CopyLine } from "./copy-line"
import "../local-models/local-models.css"
import "./phone-emulator.css"

declare global { interface Window { iosSimulator?: IosSimulatorBridge } }

const POLL_BUSY_MS = 1500
const POLL_IDLE_MS = 10_000

export interface IosSetupController {
  state: IosSetupState | null
  /** The bridge exists (Gora on a Mac) and knows the installer. */
  available: boolean
  busy: boolean
  run: (args: IosSetupArgs) => Promise<IosSetupOutcome | null>
  refresh: () => void
}

/** Reads the Mac's setup state through the owner-only bridge: quickly while a job runs, rarely otherwise, and again when the owner comes back from the App Store or System Settings. */
export function useIosSetup(): IosSetupController {
  const bridge = typeof window !== "undefined" ? window.iosSimulator : undefined
  const available = typeof bridge?.setup === "function"
  const [state, setState] = useState<IosSetupState | null>(null)
  const [busy, setBusy] = useState(false)
  const mounted = useRef(true)
  const jobRunning = state?.job.phase === "running"
  const apply = useCallback((outcome: IosSetupOutcome | null) => { if (mounted.current && outcome?.data) setState(outcome.data) }, [])
  const run = useCallback(async (args: IosSetupArgs): Promise<IosSetupOutcome | null> => {
    if (!bridge?.setup) return null
    setBusy(true)
    try { const outcome = await bridge.setup(args); apply(outcome); return outcome } catch { return null } finally { if (mounted.current) setBusy(false) }
  }, [bridge, apply])
  const refresh = useCallback(() => { void run({ action: "probe" }) }, [run])
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  useEffect(() => {
    if (!available) return
    let cancelled = false
    const tick = () => { if (!cancelled) void bridge!.setup({ action: "probe" }).then((o) => { if (!cancelled) apply(o) }, () => undefined) }
    tick()
    const timer = setInterval(tick, jobRunning ? POLL_BUSY_MS : POLL_IDLE_MS)
    window.addEventListener("focus", tick)
    return () => { cancelled = true; clearInterval(timer); window.removeEventListener("focus", tick) }
  }, [available, bridge, apply, jobRunning])
  return { state, available, busy, run, refresh }
}

type Tone = "ok" | "error" | "warning" | "busy" | undefined
const Status = ({ tone, testId, children }: { tone: Tone; testId: string; children: React.ReactNode }) => <span className="settings-status" data-tone={tone} data-testid={testId}><span className="settings-status-dot" />{children}</span>

function JobPanel({ job }: { job: IosSetupJob }) {
  const t = useT()
  const [log, setLog] = useState(false)
  const running = job.phase === "running"
  const known = job.percent !== null
  const speedEta = running && job.bytes !== null && job.total !== null && job.startedAt !== null && job.bytes > 0
  return <div className="lm-panel pe-progress" data-testid="pe-job" data-kind={job.kind ?? undefined} data-phase={job.phase}>
    <div className="lm-progress" role="progressbar" aria-valuenow={job.percent ?? undefined} aria-valuemin={0} aria-valuemax={100}>
      <div className="lm-bar"><span style={{ width: `${job.phase === "done" ? 100 : running && known ? percentOf(job.percent!, 100) : running ? 100 : 0}%` }} data-indeterminate={(running && !known) || undefined} /></div>
      <span className="settings-row-description" data-testid="pe-job-line">
        {job.kind ? t(`mobileEmulator.iphone.job.${job.kind}` as never) : ""}
        {job.steps > 1 ? ` · ${t("mobileEmulator.iphone.job.step", { step: String(job.step), steps: String(job.steps) })}` : ""}
        {running && known ? ` · ${Math.round(job.percent!)}%` : ""}
        {running && job.bytes !== null && job.total !== null ? ` · ${t("mobileEmulator.iphone.job.bytes", { done: formatBytes(t, job.bytes), total: formatBytes(t, job.total) })}` : ""}
        {speedEta && job.percent! > 1 && job.percent! < 100 ? ` · ${t("mobileEmulator.progress.eta", { eta: formatDuration(t, (100 - job.percent!) * (Date.now() - job.startedAt!) / 1000 / job.percent!) })}` : ""}
        {running && job.stepLabel ? ` · ${job.stepLabel}` : ""}
        {!running ? ` · ${t(`mobileEmulator.iphone.job.${job.phase === "failed" ? "failed" : job.phase === "cancelled" ? "cancelled" : "done"}` as never)}` : ""}
      </span>
    </div>
    {job.phase === "failed" && job.error ? <p className="lm-note lm-error" data-testid="pe-job-error">{job.error}</p> : null}
    {job.lines.length > 0 ? <button type="button" className="pe-log-toggle" aria-expanded={log} onClick={() => setLog(!log)} data-testid="pe-job-log-toggle">{log ? t("mobileEmulator.iphone.job.hideLog") : t("mobileEmulator.iphone.job.log")}</button> : null}
    {log ? <pre className="pe-license-text" data-testid="pe-job-log">{job.lines.join("\n")}</pre> : null}
  </div>
}

/** iPhone: everything the simulator needs on the paired Mac, installed from here through the Mac-side setup service. */
export function IphoneSection() {
  const t = useT()
  const info = trpc.mobileEmulator.iphone.useQuery(undefined, { refetchInterval: 20_000 })
  const c = useIosSetup()
  const s = c.state
  const [typePick, setTypePick] = useState<string | null>(null)
  const [runtimePick, setRuntimePick] = useState<string | null>(null)
  /** The two big installs start only after this one-line confirmation with the size and the free disk. */
  const [confirm, setConfirm] = useState<"runtime" | "idb" | null>(null)
  const mac = info.data?.pairedMac === true
  const fail = (outcome: IosSetupOutcome | null) => { if (outcome && !outcome.ok) toast.error(t(`mobileEmulator.iphone.errors.${outcome.code}` as never)) }
  const act = (args: IosSetupArgs) => { setConfirm(null); void c.run(args).then(fail) }

  if (!c.available) {
    return <SettingsSection id="iphone" title={t("mobileEmulator.iphone.title")} description={t("mobileEmulator.iphone.description")} data-testid="pe-iphone">
      <SettingsGroup>
        <SettingsRow label={t("mobileEmulator.iphone.mac")} description={t("mobileEmulator.iphone.onMacOnly")}>
          <Status tone={mac ? "ok" : undefined} testId="pe-mac">{mac ? t("mobileEmulator.iphone.macPaired") : t("mobileEmulator.iphone.macNone")}</Status>
        </SettingsRow>
      </SettingsGroup>
    </SettingsSection>
  }

  const job = s?.job
  const jobRunning = job?.phase === "running"
  const xcode = s?.xcode.state
  const xcodeOk = xcode === "ok"
  const availableRuntimes = s?.runtimes.filter((r) => r.available) ?? []
  const runtimeId = runtimePick && availableRuntimes.some((r) => r.identifier === runtimePick) ? runtimePick : availableRuntimes.at(-1)?.identifier
  const typeId = typePick && s?.deviceTypes.some((d) => d.identifier === typePick) ? typePick : s?.deviceTypes[0]?.identifier
  const iphones = s?.devices.filter((d) => d.isIphone) ?? []
  const idbState = s ? (s.idb.companion && s.idb.client ? "ok" : s.idb.companion || s.idb.client ? "partial" : "missing") : null
  const sizeText = formatBytes(t, IOS_RUNTIME_DOWNLOAD_ESTIMATE_BYTES)
  const freeText = s?.freeBytes != null ? formatBytes(t, s.freeBytes) : t("mobileEmulator.iphone.runtimeFreeUnknown")
  const runtimeJob = job && job.kind === "runtime" && job.phase !== "idle" ? job : null
  const idbJob = job && job.kind === "idb" && job.phase !== "idle" ? job : null
  const lowDisk = s?.freeBytes != null && s.freeBytes < IOS_RUNTIME_DOWNLOAD_ESTIMATE_BYTES * 1.5
  const confirmPanel = (kind: "runtime" | "idb") => <div className="lm-panel" data-testid={`pe-confirm-${kind}`}>
    <p className="lm-note" data-tone={kind === "runtime" && lowDisk ? "warning" : undefined}>{kind === "runtime"
      ? t(lowDisk ? "mobileEmulator.iphone.confirmRuntimeLow" : "mobileEmulator.iphone.confirmRuntime", { size: sizeText, free: freeText })
      : t("mobileEmulator.iphone.confirmIdb", { size: formatBytes(t, IOS_IDB_INSTALL_ESTIMATE_BYTES), free: freeText })}</p>
    <div className="lm-panel-actions">
      <Button size="sm" onClick={() => act({ action: kind === "runtime" ? "startRuntimeDownload" : "startIdbInstall" })} disabled={c.busy} className="gap-1.5" data-testid={`pe-confirm-${kind}-go`}><Download className="h-3.5 w-3.5" />{t("mobileEmulator.iphone.confirmStart")}</Button>
      <Button size="sm" variant="ghost" onClick={() => setConfirm(null)} className="gap-1.5" data-testid={`pe-confirm-${kind}-no`}><X className="h-3.5 w-3.5" />{t("mobileEmulator.iphone.cancel")}</Button>
    </div>
  </div>
  const recheck = <Button size="sm" variant="ghost" onClick={c.refresh} disabled={c.busy} className="gap-1.5" data-testid="pe-recheck"><RefreshCw className="h-3.5 w-3.5" />{t("mobileEmulator.iphone.recheck")}</Button>
  const cancel = <Button size="sm" variant="ghost" onClick={() => act({ action: "cancelJob" })} className="gap-1.5" data-testid="pe-job-cancel"><X className="h-3.5 w-3.5" />{t("mobileEmulator.iphone.cancel")}</Button>

  return <SettingsSection id="iphone" title={t("mobileEmulator.iphone.title")} description={t("mobileEmulator.iphone.description")} data-testid="pe-iphone">
    <SettingsGroup>
      <SettingsRow label={t("mobileEmulator.iphone.mac")}>
        <Status tone={mac ? "ok" : undefined} testId="pe-mac">{mac ? t("mobileEmulator.iphone.macPaired") : t("mobileEmulator.iphone.macNone")}</Status>
      </SettingsRow>

      <SettingsRow label={t("mobileEmulator.iphone.xcode")} description={s?.xcode.version}>
        {s ? <Status tone={xcodeOk ? "ok" : xcode === "missing" ? "error" : "warning"} testId="pe-xcode">{t(`mobileEmulator.iphone.xcodeState.${xcode}` as never)}</Status> : <Status tone="busy" testId="pe-xcode">{t("mobileEmulator.iphone.unknown")}</Status>}
        {xcode === "missing" ? <Button size="sm" onClick={() => act({ action: "openXcodeStore" })} disabled={c.busy} className="gap-1.5" data-testid="pe-xcode-store"><ExternalLink className="h-3.5 w-3.5" />{t("mobileEmulator.iphone.openStore")}</Button> : null}
        {s && !xcodeOk ? recheck : null}
      </SettingsRow>
      {xcode === "missing" ? <div className="lm-panel"><p className="lm-note" data-testid="pe-xcode-note">{t("mobileEmulator.iphone.xcodeMissingNote", { download: formatBytes(t, IOS_XCODE_DOWNLOAD_ESTIMATE_BYTES), installed: formatBytes(t, IOS_XCODE_INSTALLED_ESTIMATE_BYTES) })}</p></div> : null}
      {xcode === "select" || xcode === "license" ? <div className="lm-panel">
        <p className="lm-note" data-testid="pe-xcode-note">{t(xcode === "select" ? "mobileEmulator.iphone.xcodeSelectNote" : "mobileEmulator.iphone.xcodeLicenseNote")}</p>
        <CopyLine text={s!.commands.selectXcode} label={t("mobileEmulator.copy")} />
      </div> : null}

      <SettingsRow label={t("mobileEmulator.iphone.runtime")} description={s && !xcodeOk ? t("mobileEmulator.iphone.runtimeNeedsXcode") : availableRuntimes.length > 0 && s?.runtimeBytes != null ? formatBytes(t, s.runtimeBytes) : undefined}>
        {s ? <Status tone={availableRuntimes.length > 0 ? "ok" : runtimeJob?.phase === "running" ? "busy" : xcodeOk ? "error" : undefined} testId="pe-runtime">{availableRuntimes.length > 0 ? availableRuntimes.map((r) => r.name).join(", ") : t("mobileEmulator.iphone.runtimeNone")}</Status> : <Status tone="busy" testId="pe-runtime">{t("mobileEmulator.iphone.unknown")}</Status>}
        {xcodeOk && availableRuntimes.length === 0 && !jobRunning ? <Button size="sm" onClick={() => setConfirm(confirm === "runtime" ? null : "runtime")} disabled={c.busy} className="gap-1.5" data-testid="pe-runtime-download"><Download className="h-3.5 w-3.5" />{runtimeJob?.phase === "failed" || runtimeJob?.phase === "cancelled" ? t("mobileEmulator.iphone.retry") : t("mobileEmulator.iphone.downloadRuntime")}</Button> : null}
        {runtimeJob?.phase === "running" ? cancel : null}
      </SettingsRow>
      {xcodeOk && availableRuntimes.length === 0 && !runtimeJob ? <div className="lm-panel"><p className="lm-note" data-testid="pe-runtime-note">{t("mobileEmulator.iphone.runtimeNote", { size: sizeText, free: freeText })}</p></div> : null}
      {confirm === "runtime" && !jobRunning ? confirmPanel("runtime") : null}
      {runtimeJob ? <JobPanel job={runtimeJob} /> : null}

      <SettingsRow label={t("mobileEmulator.iphone.simulator")} description={s && xcodeOk && availableRuntimes.length > 0 ? (iphones.length === 0 ? t("mobileEmulator.iphone.simulatorNone") : t("mobileEmulator.iphone.simulatorCount", { count: String(iphones.length) })) : undefined}>
        {xcodeOk && availableRuntimes.length > 0 && typeId && runtimeId ? <>
          <Select value={typeId} onValueChange={setTypePick}>
            <SelectTrigger aria-label={t("mobileEmulator.iphone.deviceType")} className="w-auto px-2" data-testid="pe-sim-type"><span className="truncate text-meta">{s!.deviceTypes.find((d) => d.identifier === typeId)?.name}</span></SelectTrigger>
            <SelectContent>{s!.deviceTypes.map((d) => <SelectItem key={d.identifier} value={d.identifier}>{d.name}</SelectItem>)}</SelectContent>
          </Select>
          {availableRuntimes.length > 1 ? <Select value={runtimeId} onValueChange={setRuntimePick}>
            <SelectTrigger aria-label={t("mobileEmulator.iphone.runtimePick")} className="w-auto px-2" data-testid="pe-sim-runtime"><span className="truncate text-meta">{availableRuntimes.find((r) => r.identifier === runtimeId)?.name}</span></SelectTrigger>
            <SelectContent>{availableRuntimes.map((r) => <SelectItem key={r.identifier} value={r.identifier}>{r.name}</SelectItem>)}</SelectContent>
          </Select> : null}
          <Button size="sm" onClick={() => act({ action: "createDevice", deviceType: typeId, runtime: runtimeId })} disabled={c.busy} className="gap-1.5" data-testid="pe-sim-create"><Plus className="h-3.5 w-3.5" />{t("mobileEmulator.iphone.createSimulator")}</Button>
        </> : <Status tone={undefined} testId="pe-sim-none">{t("mobileEmulator.iphone.simulatorNone")}</Status>}
      </SettingsRow>

      <SettingsRow label={t("mobileEmulator.iphone.idb")} description={t("mobileEmulator.iphone.idbNote")}>
        {idbState ? <Status tone={idbState === "ok" ? "ok" : undefined} testId="pe-idb">{t(`mobileEmulator.iphone.idbState.${idbState}` as never)}</Status> : <Status tone="busy" testId="pe-idb">{t("mobileEmulator.iphone.unknown")}</Status>}
        {s && idbState !== "ok" && s.brew.present && !jobRunning ? <Button size="sm" onClick={() => setConfirm(confirm === "idb" ? null : "idb")} disabled={c.busy} className="gap-1.5" data-testid="pe-idb-install"><Download className="h-3.5 w-3.5" />{idbJob?.phase === "failed" || idbJob?.phase === "cancelled" ? t("mobileEmulator.iphone.retry") : t("mobileEmulator.iphone.installIdb")}</Button> : null}
        {idbJob?.phase === "running" ? cancel : null}
      </SettingsRow>
      {s && idbState !== "ok" && !s.brew.present ? <div className="lm-panel">
        <p className="lm-note" data-testid="pe-brew-note">{t("mobileEmulator.iphone.brewMissing")}</p>
        <CopyLine text={s.commands.brewInstall} label={t("mobileEmulator.copy")} />
        <div className="lm-panel-actions">{recheck}</div>
      </div> : null}
      {confirm === "idb" && !jobRunning ? confirmPanel("idb") : null}
      {idbJob ? <JobPanel job={idbJob} /> : null}

      <SettingsRow label={t("mobileEmulator.iphone.accessibility")} description={t("mobileEmulator.iphone.accessibilityNote")}>
        {s ? <Status tone={s.accessibility === true ? "ok" : undefined} testId="pe-ax">{t(`mobileEmulator.iphone.accessibilityState.${s.accessibility === true ? "on" : s.accessibility === false ? "off" : "unknown"}` as never)}</Status> : <Status tone="busy" testId="pe-ax">{t("mobileEmulator.iphone.unknown")}</Status>}
        {s && s.accessibility !== true ? <Button size="sm" variant="ghost" onClick={() => act({ action: "openAccessibility" })} disabled={c.busy} className="gap-1.5" data-testid="pe-ax-open"><ExternalLink className="h-3.5 w-3.5" />{t("mobileEmulator.iphone.openAccessibility")}</Button> : null}
      </SettingsRow>

      {s && xcodeOk ? <>
        {s.runtimeBytes != null ? <SettingsRow label={t("mobileEmulator.iphone.disk")}><span className="settings-row-description" data-testid="pe-ios-disk">{s.freeBytes != null ? t("mobileEmulator.iphone.diskFree", { used: formatBytes(t, s.runtimeBytes), free: formatBytes(t, s.freeBytes) }) : formatBytes(t, s.runtimeBytes)}</span></SettingsRow> : null}
        {iphones.length > 0 ? <div className="lm-panel" data-testid="pe-sim-list">
          <p className="lm-note">{t("mobileEmulator.iphone.status")}</p>
          {iphones.map((d) => <div key={d.udid} className="pe-sim-row" data-testid="pe-sim-row">
            <span>{d.name}</span><span className="settings-row-description">{d.runtimeName}</span>
            <Status tone={d.state === "Booted" ? "ok" : undefined} testId="pe-sim-state">{d.state === "Booted" ? t("mobileEmulator.iphone.stateBooted") : t("mobileEmulator.iphone.stateShutdown")}</Status>
          </div>)}
        </div> : null}
      </> : null}
    </SettingsGroup>
  </SettingsSection>
}
