import { useMemo, useState } from "react"
import type { inferRouterOutputs } from "@trpc/server"
import { toast } from "sonner"
import { Button } from "../../../components/ui/button"
import { Dialog, DialogContent, DialogTitle } from "../../../components/ui/dialog"
import { SegmentedControl } from "../../../components/ui/segmented-control"
import { useT } from "../../../lib/i18n"
import { trpc, type RendererRouter } from "../../../lib/trpc"
import { SettingsGroup, SettingsRow, SettingsSection } from "../settings-layout"
import { formatBillions, formatBytes, formatDuration, percentOf } from "./format"
import "./local-models.css"

type Target = "server" | "mac"
type Hints = { activeParamsB?: number | null; totalParamsB?: number | null }
type Pick = { repo: string; hints: Hints } | null

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))
const TONE: Record<string, string | undefined> = { running: "ok", error: "error", downloading: "busy", verifying: "busy", starting: "busy" }

/** Settings → ИИ → Локальные модели: install, run and remove models on a target. */
export function LocalModelsPage() {
  const t = useT()
  const [target, setTarget] = useState<Target>("server")
  const targets = trpc.localModels.targets.useQuery(undefined, { refetchInterval: 30_000 })
  const mac = targets.data?.find((item) => item.id === "mac")
  return <>
    <SettingsSection title={t("localModels.page.title")} description={t("localModels.page.description")} actions={
      <SegmentedControl<Target> size="sm" aria-label={t("localModels.switch.label")} value={target} onChange={setTarget} options={[
        { value: "server", label: t("localModels.switch.server") },
        { value: "mac", label: <>{t("localModels.switch.mac")}{mac?.comingSoon ? <small className="lm-quant">{t("localModels.comingSoon")}</small> : null}</> },
      ]} />
    } />
    {target === "mac"
      ? <SettingsSection><SettingsGroup><SettingsRow label={t("localModels.comingSoon")} description={t("localModels.macNote")} /></SettingsGroup></SettingsSection>
      : <TargetView target="server" unavailable={targets.data?.find((item) => item.id === "server")?.available === false ? targets.data.find((item) => item.id === "server")?.reason ?? t("localModels.unavailable") : null} />}
  </>
}

function TargetView({ target, unavailable }: { target: Target; unavailable: string | null }) {
  const t = useT()
  const [pick, setPick] = useState<Pick>(null)
  const resources = trpc.localModels.resources.useQuery({ target }, { refetchInterval: 15_000, enabled: !unavailable })
  const list = trpc.localModels.list.useQuery({ target }, {
    refetchInterval: (query) => (query.state.data?.installed.some((m) => m.origin === "gora" && ["downloading", "verifying", "starting"].includes(m.status)) ? 1500 : 6000),
    enabled: !unavailable,
  })
  const installing = !!list.data?.models.some((m) => m.progress)
  const r = resources.data
  if (unavailable) return <SettingsSection><SettingsGroup><SettingsRow label={t("localModels.unavailable")} description={unavailable} /></SettingsGroup></SettingsSection>
  return <>
    {r && <SettingsSection>
      <SettingsGroup>
        <SettingsRow label={t("localModels.resources.disk")} description={t("localModels.resources.diskValue", { free: formatBytes(t, r.diskFreeBytes), used: formatBytes(t, r.modelsDiskBytes) })} />
        <SettingsRow label={t("localModels.resources.ram")} description={t("localModels.resources.ramValue", { free: formatBytes(t, r.ramAvailableBytes), total: formatBytes(t, r.ramTotalBytes) })} />
      </SettingsGroup>
    </SettingsSection>}
    <SettingsSection title={t("localModels.sections.installed")}>
      <SettingsGroup>
        {list.data?.installed.length
          ? list.data.installed.map((entry) => entry.origin === "gora" ? <ModelRow key={entry.id} model={entry} /> : <ConnectionRow key={entry.id} entry={entry} />)
          : <SettingsRow label={t("localModels.empty")} />}
      </SettingsGroup>
    </SettingsSection>
    <Recommended onPick={setPick} />
    <Search onPick={setPick} />
    {pick && <InstallSheet target={target} pick={pick} busy={installing} threads={r?.defaultThreads ?? 4} onClose={() => setPick(null)} />}
  </>
}

type InstalledEntry = inferRouterOutputs<RendererRouter>["localModels"]["list"]["installed"][number]
type ModelRowData = Extract<InstalledEntry, { origin: "gora" }>
type ConnectionEntry = Extract<InstalledEntry, { origin: "connection" }>

/** A small tag that says who runs the model: Gora, or a connection Gora only reads. */
function SourceBadge({ origin }: { origin: InstalledEntry["origin"] }) {
  const t = useT()
  return <span className="lm-source" data-origin={origin}>{origin === "gora" ? t("localModels.source.gora") : t("localModels.source.connection")}</span>
}

/** A local server found through «Подключения»: shown with its real status, never started or stopped from here. */
function ConnectionRow({ entry }: { entry: ConnectionEntry }) {
  const t = useT()
  const utils = trpc.useUtils()
  const [confirming, setConfirming] = useState(false)
  const remove = trpc.localModels.removeConnection.useMutation({
    onSuccess: () => { setConfirming(false); void utils.localModels.list.invalidate() },
    onError: (error) => toast.error(messageOf(error)),
  })
  const dead = entry.status === "unreachable"
  const details = [
    entry.baseUrl,
    entry.modelIds.length ? t("localModels.connection.models", { models: entry.modelIds.join(", ") }) : t("localModels.connection.noModels"),
    ...(entry.enabled ? [] : [t("localModels.connection.disabled")]),
  ].join(" · ")
  return <>
    <div className="settings-row lm-row" data-connection-id={entry.id} data-status={entry.status}>
      <div className="settings-row-copy">
        <span className="settings-row-label">{entry.name}<SourceBadge origin="connection" /></span>
        <span className="settings-row-description">{details}</span>
        {dead && entry.reason && <span className="settings-row-description lm-error">{entry.reason}</span>}
      </div>
      <div className="settings-row-control">
        <span className="settings-status" data-tone={dead ? "error" : "ok"}><span className="settings-status-dot" />{t(dead ? "localModels.status.unreachable" : "localModels.status.running")}</span>
        <Button size="sm" variant={dead ? "outline" : "ghost"} data-remove-connection onClick={() => setConfirming(!confirming)}>{t("localModels.removeConnection.action")}</Button>
      </div>
    </div>
    {confirming && <div className="lm-panel" data-remove-connection-confirm>
      <p className="lm-panel-text"><b>{t("localModels.removeConnection.title", { name: entry.name })}</b></p>
      <p className="lm-panel-text">{t("localModels.removeConnection.body")}</p>
      <div className="lm-panel-actions">
        <Button size="sm" variant="destructive" disabled={remove.isPending} onClick={() => remove.mutate({ id: entry.id })}>{t("localModels.removeConnection.confirm")}</Button>
        <Button size="sm" variant="ghost" onClick={() => setConfirming(false)}>{t("localModels.removeConnection.keep")}</Button>
      </div>
    </div>}
  </>
}

function ModelRow({ model }: { model: ModelRowData }) {
  const t = useT()
  const utils = trpc.useUtils()
  const [panel, setPanel] = useState<"settings" | "remove" | null>(null)
  const [context, setContext] = useState(String(model.contextSize))
  const [threads, setThreads] = useState(String(model.threads))
  const done = () => { void utils.localModels.list.invalidate(); void utils.localModels.resources.invalidate() }
  const onError = (error: unknown) => toast.error(messageOf(error))
  const start = trpc.localModels.start.useMutation({ onSuccess: done, onError })
  const stop = trpc.localModels.stop.useMutation({ onSuccess: done, onError })
  const retry = trpc.localModels.retry.useMutation({ onSuccess: done, onError })
  const cancel = trpc.localModels.cancel.useMutation({ onSuccess: done, onError })
  const recheck = trpc.localModels.checkTools.useMutation({ onSuccess: done, onError })
  const apply = trpc.localModels.updateSettings.useMutation({ onSuccess: () => { setPanel(null); done() }, onError })
  const plan = trpc.localModels.removalPlan.useQuery({ id: model.id }, { enabled: panel === "remove" })
  const remove = trpc.localModels.remove.useMutation({ onSuccess: () => { setPanel(null); done() }, onError })
  const busy = model.status === "downloading" || model.status === "verifying" || model.status === "starting"
  const p = model.progress
  const details = useMemo(() => [
    t("localModels.detail.port", { port: String(model.port) }),
    t("localModels.detail.disk", { size: formatBytes(t, model.runtime?.diskBytes || model.sizeBytes) }),
    model.runtime?.memUsedBytes ? t("localModels.detail.ram", { used: formatBytes(t, model.runtime.memUsedBytes) }) : t("localModels.detail.ramEstimate", { size: formatBytes(t, model.ramEstimateBytes) }),
    t("localModels.detail.context", { tokens: String(model.contextSize) }),
    t("localModels.detail.threads", { count: String(model.threads) }),
    ...(model.tokensPerSecond ? [t("localModels.detail.speed", { tps: String(Math.round(model.tokensPerSecond)) })] : []),
    ...(model.status === "running" || model.status === "stopped" ? [t(`localModels.tools.${model.toolCalls}`)] : []),
  ].join(" · "), [model, t])
  return <>
    <div className="settings-row lm-row" data-model-id={model.id}>
      <div className="settings-row-copy">
        <span className="settings-row-label">{model.name}<span className="lm-quant">{model.quant}</span><SourceBadge origin="gora" /></span>
        <span className="settings-row-description">{details}</span>
        {p && <div className="lm-progress" role="progressbar" aria-valuenow={percentOf(p.bytes, p.total)} aria-valuemin={0} aria-valuemax={100}>
          <div className="lm-bar"><span style={{ width: `${p.phase === "downloading" || p.phase === "verifying" ? percentOf(p.bytes, p.total) : 100}%` }} /></div>
          <span className="settings-row-description">
            {t(`localModels.phase.${p.phase}`)}
            {p.total > 0 && (p.phase === "downloading" || p.phase === "verifying") ? ` · ${t("localModels.progress.bytes", { done: formatBytes(t, p.bytes), total: formatBytes(t, p.total) })}` : ""}
            {p.phase === "downloading" && p.bytesPerSec > 0 ? ` · ${t("localModels.progress.speed", { speed: formatBytes(t, p.bytesPerSec) })}` : ""}
            {p.phase === "downloading" && p.etaSec !== null ? ` · ${t("localModels.progress.eta", { eta: formatDuration(t, p.etaSec) })}` : ""}
          </span>
        </div>}
        {model.status === "error" && model.error && <span className="settings-row-description lm-error">{model.error}</span>}
      </div>
      <div className="settings-row-control">
        <span className="settings-status" data-tone={TONE[model.status]}><span className="settings-status-dot" />{t(`localModels.status.${model.status}`)}</span>
        {busy && p && <Button size="sm" variant="ghost" onClick={() => cancel.mutate({ id: model.id })}>{t("localModels.actions.cancel")}</Button>}
        {model.status === "error" && <Button size="sm" variant="ghost" onClick={() => retry.mutate({ id: model.id })}>{t("localModels.actions.retry")}</Button>}
        {model.status === "stopped" && <Button size="sm" variant="ghost" onClick={() => start.mutate({ id: model.id })}>{t("localModels.actions.start")}</Button>}
        {model.status === "running" && <Button size="sm" variant="ghost" onClick={() => stop.mutate({ id: model.id })}>{t("localModels.actions.stop")}</Button>}
        {(model.status === "running" || model.status === "stopped") && <Button size="sm" variant="ghost" onClick={() => setPanel(panel === "settings" ? null : "settings")}>{t("localModels.actions.settings")}</Button>}
        <Button size="sm" variant="ghost" onClick={() => setPanel(panel === "remove" ? null : "remove")}>{t("localModels.actions.remove")}</Button>
      </div>
    </div>
    {panel === "settings" && <div className="lm-panel">
      <div className="lm-fields">
        <label className="lm-field">{t("localModels.settings.context")}<input type="number" min={512} step={1024} value={context} onChange={(e) => setContext(e.target.value)} /></label>
        <label className="lm-field">{t("localModels.settings.threads")}<input type="number" min={1} max={128} value={threads} onChange={(e) => setThreads(e.target.value)} /></label>
      </div>
      <p className="lm-note">{t("localModels.settings.note")}</p>
      <div className="lm-panel-actions">
        <Button size="sm" disabled={apply.isPending} onClick={() => apply.mutate({ id: model.id, contextSize: Number(context), threads: Number(threads) })}>{t("localModels.actions.apply")}</Button>
        {model.status === "running" && <Button size="sm" variant="ghost" disabled={recheck.isPending} onClick={() => recheck.mutate({ id: model.id })}>{t("localModels.actions.recheck")}</Button>}
      </div>
    </div>}
    {panel === "remove" && <div className="lm-panel" data-remove-confirm>
      <p className="lm-panel-text"><b>{t("localModels.remove.title", { name: model.name })}</b></p>
      {plan.data && <p className="lm-panel-text">
        {plan.data.connectionName
          ? t("localModels.remove.body", { container: plan.data.container, files: t("localModels.remove.files", { count: plan.data.fileCount }), size: formatBytes(t, plan.data.diskBytes), connection: plan.data.connectionName })
          : t("localModels.remove.bodyNoConnection", { container: plan.data.container, files: t("localModels.remove.files", { count: plan.data.fileCount }), size: formatBytes(t, plan.data.diskBytes) })}
        {" "}{t("localModels.remove.irreversible")}
      </p>}
      <div className="lm-panel-actions">
        <Button size="sm" variant="destructive" disabled={!plan.data || remove.isPending} onClick={() => remove.mutate({ id: model.id })}>{t("localModels.remove.confirm")}</Button>
        <Button size="sm" variant="ghost" onClick={() => setPanel(null)}>{t("localModels.remove.keep")}</Button>
      </div>
    </div>}
  </>
}

function Recommended({ onPick }: { onPick: (pick: Pick) => void }) {
  const t = useT()
  const items = trpc.localModels.recommended.useQuery(undefined, { staleTime: Infinity })
  if (!items.data?.length) return null
  return <SettingsSection title={t("localModels.sections.recommended")} description={t("localModels.sections.recommendedNote")}>
    <SettingsGroup>
      {items.data.map((item) => <SettingsRow key={item.id} label={<>{item.repo.split("/")[1]?.replace(/-GGUF$/i, "")}<span className="lm-quant">{t(`localModels.kind.${item.kind}`)}</span></>} description={`${t(`localModels.recommended.${item.id}`)} · ${t("localModels.sheet.arch", { total: formatBillions(item.totalParamsB), active: formatBillions(item.activeParamsB) })}`}>
        <Button size="sm" variant="ghost" onClick={() => onPick({ repo: item.repo, hints: { activeParamsB: item.activeParamsB, totalParamsB: item.totalParamsB } })}>{t("localModels.actions.install")}</Button>
      </SettingsRow>)}
    </SettingsGroup>
  </SettingsSection>
}

function Search({ onPick }: { onPick: (pick: Pick) => void }) {
  const t = useT()
  const [text, setText] = useState("")
  const [query, setQuery] = useState("")
  const results = trpc.localModels.search.useQuery({ query }, { enabled: query.length > 0, staleTime: 60_000 })
  return <SettingsSection title={t("localModels.sections.search")}>
    <SettingsGroup>
      <form className="lm-search" onSubmit={(event) => { event.preventDefault(); setQuery(text.trim()) }}>
        <input value={text} onChange={(event) => setText(event.target.value)} placeholder={t("localModels.search.placeholder")} aria-label={t("localModels.sections.search")} />
        <Button size="sm" type="submit" disabled={!text.trim()}>{t("localModels.search.run")}</Button>
      </form>
      {results.isFetching && <SettingsRow label={t("localModels.search.searching")} />}
      {!results.isFetching && results.error && <SettingsRow label={results.error.message} />}
      {!results.isFetching && query && !results.error && !results.data?.length && <SettingsRow label={t("localModels.search.none")} />}
      {!results.isFetching && results.data?.map((hit) => <SettingsRow key={hit.repo} label={hit.repo} description={[t("localModels.search.downloads", { count: String(hit.downloads) }), hit.activeParamsB && hit.totalParamsB ? t("localModels.sheet.arch", { total: formatBillions(hit.totalParamsB), active: formatBillions(hit.activeParamsB) }) : ""].filter(Boolean).join(" · ")}>
        <Button size="sm" variant="ghost" onClick={() => onPick({ repo: hit.repo, hints: {} })}>{t("localModels.actions.install")}</Button>
      </SettingsRow>)}
    </SettingsGroup>
  </SettingsSection>
}

function InstallSheet({ target, pick, busy, threads: defaultThreads, onClose }: { target: Target; pick: NonNullable<Pick>; busy: boolean; threads: number; onClose: () => void }) {
  const t = useT()
  const utils = trpc.useUtils()
  const [context, setContext] = useState("32768")
  const [threads, setThreads] = useState(String(defaultThreads))
  const [file, setFile] = useState<string | null>(null)
  const contextNumber = Math.max(512, Math.round(Number(context)) || 32768)
  const repo = trpc.localModels.repo.useQuery({ target, repo: pick.repo, contextSize: contextNumber, ...pick.hints }, { staleTime: 60_000 })
  const install = trpc.localModels.install.useMutation({
    onSuccess: () => { void utils.localModels.list.invalidate(); onClose() },
    onError: (error) => toast.error(messageOf(error)),
  })
  const detail = repo.data
  const chosen = detail?.options.find((o) => o.file === (file ?? detail.defaultFile)) ?? null
  return <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
    <DialogContent className="lm-sheet">
      <DialogTitle asChild><h2>{t("localModels.sheet.title", { name: detail?.name ?? pick.repo })}</h2></DialogTitle>
      {repo.isLoading && <p className="lm-note">{t("localModels.sheet.loading")}</p>}
      {repo.error && <p className="lm-note lm-error">{repo.error.message}</p>}
      {detail && <>
        <p className="lm-note">{detail.activeParamsB && detail.totalParamsB
          ? t("localModels.sheet.arch", { total: formatBillions(detail.totalParamsB), active: formatBillions(detail.activeParamsB) })
          : detail.totalParamsB ? t("localModels.sheet.dense", { total: formatBillions(detail.totalParamsB) }) : t("localModels.sheet.unknownSize")}</p>
        {detail.options.length === 0 ? <p className="lm-note">{t("localModels.sheet.noFiles")}</p> : <>
          <div className="lm-quants" role="radiogroup" aria-label={t("localModels.sheet.quant")}>
            {detail.options.map((option) => {
              const blocked = option.fitsRam === false || option.fitsDisk === false
              return <button type="button" role="radio" key={option.file} className="lm-quant-row" aria-checked={chosen?.file === option.file} disabled={blocked} onClick={() => setFile(option.file)}>
                <span className="lm-quant-name">{option.quant}{option.split ? <span className="lm-quant">{t("localModels.sheet.split", { count: String(option.parts) })}</span> : null}</span>
                <span className="lm-quant-meta">
                  {formatBytes(t, option.sizeBytes)} · {t("localModels.detail.ramEstimate", { size: formatBytes(t, option.ramBytes) })}
                  {option.tokensPerSecond ? ` · ${t("localModels.detail.speed", { tps: String(Math.round(option.tokensPerSecond)) })}` : ""}
                  {option.fitsRam === false ? ` · ${t("localModels.sheet.noRam")}` : option.fitsDisk === false ? ` · ${t("localModels.sheet.noDisk")}` : ""}
                </span>
              </button>
            })}
          </div>
          <p className="lm-note">{t("localModels.sheet.quantNote")}</p>
          <div className="lm-fields">
            <label className="lm-field">{t("localModels.sheet.context")}<input type="number" min={512} step={1024} value={context} onChange={(e) => setContext(e.target.value)} /></label>
            <label className="lm-field">{t("localModels.sheet.threads")}<input type="number" min={1} max={128} value={threads} onChange={(e) => setThreads(e.target.value)} /></label>
          </div>
          <p className="lm-note">{t("localModels.sheet.estimateNote")}</p>
          <div className="lm-panel-actions">
            <Button disabled={!chosen || busy || install.isPending} onClick={() => chosen && install.mutate({ target, repo: pick.repo, file: chosen.file, contextSize: contextNumber, threads: Math.max(1, Math.round(Number(threads)) || defaultThreads), ...pick.hints })}>{busy ? t("localModels.sheet.busy") : t("localModels.sheet.install")}</Button>
            <Button variant="ghost" onClick={onClose}>{t("localModels.actions.close")}</Button>
          </div>
        </>}
      </>}
    </DialogContent>
  </Dialog>
}
