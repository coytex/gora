import { useEffect, useId, useState, type ReactNode } from "react"
import { Check, Cpu, Download, ExternalLink, HardDrive, Loader2, Plus, Server } from "../../icons/gora"
import { StudioEngineIcon } from "../../icons/gora/studio-audio"
import { Checkbox } from "../../components/ui/checkbox"
import { useIntlLocale, useT } from "../../lib/i18n"
import type { Translate } from "../../../shared/i18n"
import type { StudioEngineLimitsInput, StudioEngineModelSpec, StudioEngineProgress, StudioEngineSpec, StudioEngineStatus, StudioEnginesOverview } from "../../../shared/studio-engines"
import type { StudioEngineState } from "../../../shared/studio"
import { engineErrorText, StudioErrorDetail } from "./studio-error-detail"
import { formatBytes, formatDuration, percentOf } from "../settings/local-models/format"
import { openExternal, reasonText } from "./studio-hf-model"

const GB = 2 ** 30

/** A translation that exists, or null: an i18n key the packs do not know comes back as itself. */
export function translateOr(t: Translate, key: string | null | undefined, params?: Record<string, string | number>): string | null {
  if (!key) return null
  // The server names its texts "studio.engines.*"; they live in the studioEngines pack.
  if (key.startsWith("studio.engines.")) key = `studioEngines.${key.slice("studio.engines.".length)}`
  const text = t(key, params)
  return text === key ? null : text
}

/** The engine's name and one-line description; an engine the packs do not know shows its id. */
export function engineTexts(t: Translate, spec: Pick<StudioEngineSpec, "id">): { name: string; text: string | null } {
  return { name: translateOr(t, `studioEngines.engine.${spec.id}.name`) ?? spec.id, text: translateOr(t, `studioEngines.engine.${spec.id}.text`) }
}

/** The state an engine is in: a spec the server has no status for yet counts as not installed. */
export const engineState = (status: Pick<StudioEngineStatus, "state"> | undefined): StudioEngineState => status?.state ?? "absent"

/** An install, a model download or a removal is running. */
export const isBusyState = (state: StudioEngineState): boolean => state === "installing"

/** The engine is installed: it can start, stop, take models and limits. */
export const isInstalledState = (state: StudioEngineState): boolean => state !== "absent" && state !== "unavailable" && state !== "installing"

/** The panel polls fast while anything installs. */
export const anyInstalling = (overview: Pick<StudioEnginesOverview, "engines"> | undefined): boolean =>
  !!overview?.engines.some((engine) => engine.state === "installing" || engine.models.some((model) => model.state === "installing"))

export interface LimitsDraft { memoryGb: string; threads: string; idleMin: string }

export const limitsDraftOf = (limits: StudioEngineStatus["limits"]): LimitsDraft => ({
  memoryGb: String(Math.round((limits.memoryBytes / GB) * 10) / 10),
  threads: String(limits.threads),
  idleMin: String(Math.round(limits.idleStopSec / 60)),
})

/** The patch the server takes from what the owner typed; null when a number is out of range (the server's own bounds). */
export function parseLimitsDraft(engineId: string, draft: LimitsDraft): StudioEngineLimitsInput | null {
  const memory = Number(draft.memoryGb.replace(",", "."))
  const threads = Number(draft.threads)
  const idle = Number(draft.idleMin)
  if (![memory, threads, idle].every(Number.isFinite)) return null
  const memoryBytes = Math.round(memory * GB)
  if (memoryBytes < GB || memoryBytes > 48 * GB) return null
  if (!Number.isInteger(threads) || threads < 1 || threads > 16) return null
  if (!Number.isInteger(idle) || idle < 0 || idle > 1440) return null
  return { engineId, memoryBytes, threads, idleStopSec: idle * 60 }
}

export const sameDraft = (a: LimitsDraft, b: LimitsDraft): boolean => a.memoryGb === b.memoryGb && a.threads === b.threads && a.idleMin === b.idleMin

/** The speed line of a model: real-time factor or time per result, measured or an estimate; null when nothing is known. */
export function modelSpeedText(t: Translate, speed: StudioEngineModelSpec["speed"]): string | null {
  const main = speed.realTimeFactor
    ? t("studioEngines.models.speedRt", { value: Math.round(speed.realTimeFactor * 10) / 10 })
    : speed.secondsPerItem
      ? t("studioEngines.models.speedItem", { time: formatDuration(t, speed.secondsPerItem) })
      : null
  return main ? `${main} · ${t(speed.measured ? "studioEngines.models.measured" : "studioEngines.models.estimated")}` : null
}

/** What a licence badge says: a model that is not clearly fine for commercial work says «только для личного использования». */
export const isPersonalOnly = (model: Pick<StudioEngineModelSpec, "commercialOk">): boolean => model.commercialOk !== true

export function progressLine(t: Translate, progress: StudioEngineProgress): string {
  const parts = [translateOr(t, `studioEngines.phase.${progress.phase}`) ?? progress.phase]
  if (progress.total && progress.total > 0) parts.push(t("studioEngines.progress.of", { done: formatBytes(t, progress.bytes), total: formatBytes(t, progress.total) }))
  if (progress.bytesPerSec && progress.bytesPerSec > 0) parts.push(t("studioEngines.progress.speed", { value: formatBytes(t, progress.bytesPerSec) }))
  if (progress.etaSec && progress.etaSec > 0) parts.push(t("studioEngines.progress.eta", { time: formatDuration(t, progress.etaSec) }))
  return parts.join(" · ")
}

/** «Последний запуск: сегодня в 01:42», or the date and the time when it was not today. */
export function lastUsedText(t: Translate, locale: string, at: number, now: number = Date.now()): string {
  const date = new Date(at)
  const today = new Date(now)
  const time = date.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" })
  if (date.toDateString() === today.toDateString()) return t("studioEngines.usage.lastUsedToday", { time })
  return t("studioEngines.usage.lastUsed", { time: date.toLocaleString(locale, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) })
}

function Meter({ value, label, text }: { value: number | null; label: string; text: string }) {
  const percent = value === null ? 0 : Math.min(100, Math.max(0, Math.round(value)))
  return (
    <div className="studio-engine-meter" data-studio-engine-meter={label}>
      <div className="studio-engine-meter-head"><span>{label}</span><span>{text}</span></div>
      <div className="studio-engine-meter-bar" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
        <span style={{ width: `${percent}%` }} />
      </div>
    </div>
  )
}

export interface EngineCardActions {
  onInstall: () => void
  onCancel: () => void
  onStart: () => void
  onStop: () => void
  onRemove: (removeImage: boolean) => void
  onInstallModel: (modelId: string) => void
  onRemoveModel: (modelId: string) => void
  onSetLimits: (limits: StudioEngineLimitsInput) => void
  /** Only for an attached engine: the owner hides it (or brings it back when it is hidden). */
  onHide?: () => void
}

export interface StudioEngineCardProps extends EngineCardActions {
  spec: StudioEngineSpec
  status: StudioEngineStatus | undefined
  host: StudioEnginesOverview["host"]
  /** A request for this engine is on its way. */
  busy?: boolean
  /** The owner hid this attached engine; the card shows only while the panel lists hidden ones. */
  hidden?: boolean
  /** «Добавить с Hugging Face» for this engine: the button, whether its form is open, and the form itself (the panel owns it). */
  hfOpen?: boolean
  onToggleHf?: () => void
  hfSlot?: ReactNode
}

/**
 * One engine: its state, install progress, use of memory, disk and processor against its limits, the limits, and its models.
 * Everything here is data from the server's overview; the buttons only name what the owner wants.
 */
export function StudioEngineCard({ spec, status, host, busy, onInstall, onCancel, onStart, onStop, onRemove, onInstallModel, onRemoveModel, onSetLimits, onHide, hidden, hfOpen, onToggleHf, hfSlot }: StudioEngineCardProps) {
  const t = useT()
  const locale = useIntlLocale()
  const state = engineState(status)
  const { name, text } = engineTexts(t, spec)
  const attached = spec.runtime === "attach"
  const installed = isInstalledState(state)
  const installing = isBusyState(state)
  const limits = status?.limits ?? { memoryBytes: spec.defaults.memoryBytes, threads: spec.defaults.threads, idleStopSec: spec.defaults.idleStopSec }
  const usage = status?.usage ?? { diskBytes: 0, memoryBytes: null, cpuPercent: null, lastUsedAt: null }
  const preflight = status?.preflight ?? { ok: true, reasonKey: null }
  const [confirmRemove, setConfirmRemove] = useState(false)
  const [removeImage, setRemoveImage] = useState(false)
  const imageId = useId()
  const modelState = (id: string) => status?.models.find((model) => model.id === id)

  const closeRemove = () => { setConfirmRemove(false); setRemoveImage(false) }
  useEffect(() => { if (!installed) closeRemove() }, [installed])

  return (
    <section className="studio-engine" data-studio-engine={spec.id} data-state={state}>
      <div className="studio-engine-head">
        <StudioEngineIcon className="studio-engine-icon" aria-hidden="true" />
        <div className="studio-engine-title">
          <div className="studio-engine-name">
            {name}
            <span className="studio-engine-state" data-studio-engine-state={state}>{t(`studioEngines.state.${state}`)}</span>
          </div>
          {attached ? <div className="studio-engine-text" data-studio-engine-attached>{t("studioEngines.attached")}</div> : text && <div className="studio-engine-text">{text}</div>}
          <div className="studio-engine-kinds">{spec.kinds.map((kind) => t(`studioEngines.kinds.${kind}`)).join(" · ")}</div>
        </div>
        <div className="studio-engine-actions">
          {attached && onHide && <button type="button" className="studio-secondary" onClick={onHide} data-studio-engine-hide>{t(hidden ? "studioEngines.show" : "studioEngines.hide")}</button>}
          {!attached && state === "absent" && (
            <button type="button" className="studio-primary is-compact" onClick={onInstall} disabled={busy || !preflight.ok} data-studio-engine-install>
              <Download className="size-3.5" aria-hidden="true" />
              {t("studioEngines.actions.install")}
            </button>
          )}
          {!attached && installing && (
            <button type="button" className="studio-secondary" onClick={onCancel} disabled={busy} data-studio-engine-cancel>{t("studioEngines.actions.cancel")}</button>
          )}
          {!attached && (state === "stopped" || state === "offline" || state === "error") && (
            <button type="button" className="studio-secondary" onClick={onStart} disabled={busy} data-studio-engine-start>
              {t(state === "error" ? "studioEngines.actions.retry" : "studioEngines.actions.start")}
            </button>
          )}
          {!attached && (state === "ready" || state === "starting") && (
            <button type="button" className="studio-secondary" onClick={onStop} disabled={busy} data-studio-engine-stop>{t("studioEngines.actions.stop")}</button>
          )}
          {!attached && installed && !confirmRemove && (
            <button type="button" className="studio-secondary" onClick={() => setConfirmRemove(true)} disabled={busy} data-studio-engine-remove>{t("studioEngines.actions.remove")}</button>
          )}
        </div>
      </div>

      {state === "absent" && !preflight.ok && !attached && (
        <p className="studio-engine-note is-warn" role="status" data-studio-engine-preflight>
          {translateOr(t, preflight.reasonKey) ?? t("studioEngines.preflight.unknown")}
        </p>
      )}

      {status?.error && state !== "installing" && (
        <div className="studio-provider-error" role="alert" data-studio-engine-error>
          {engineErrorText(status.error, t)}
          <StudioErrorDetail message={status.error.message} />
        </div>
      )}

      {installing && status?.progress && (
        <div className="studio-engine-progress" data-studio-engine-progress>
          <div className="studio-engine-meter-bar" role="progressbar" aria-label={t("studioEngines.state.installing")} aria-valuemin={0} aria-valuemax={100}
            aria-valuenow={status.progress.total ? percentOf(status.progress.bytes, status.progress.total) : undefined}
            data-indeterminate={status.progress.total ? undefined : ""}>
            <span style={{ width: status.progress.total ? `${percentOf(status.progress.bytes, status.progress.total)}%` : undefined }} />
          </div>
          <div className="studio-engine-note" data-studio-engine-progress-line>{progressLine(t, status.progress)}</div>
        </div>
      )}

      {confirmRemove && (
        <div className="studio-engine-confirm" role="alertdialog" aria-label={t("studioEngines.actions.removeConfirmTitle")} data-studio-engine-confirm>
          <div className="studio-engine-confirm-title">{t("studioEngines.actions.removeConfirmTitle")}</div>
          <p className="studio-engine-note">{t("studioEngines.actions.removeConfirmText")}</p>
          <label className="studio-engine-check" htmlFor={imageId}>
            <Checkbox id={imageId} className="border-hairline-strong" checked={removeImage} onCheckedChange={(value) => setRemoveImage(value === true)} data-studio-engine-remove-image />
            <span>{t("studioEngines.actions.removeImage")}</span>
          </label>
          <div className="studio-engine-confirm-row">
            <button type="button" className="studio-secondary" onClick={closeRemove}>{t("common.cancel")}</button>
            <button type="button" className="studio-danger" onClick={() => { onRemove(removeImage); closeRemove() }} data-studio-engine-remove-confirm>{t("studioEngines.actions.removeConfirm")}</button>
          </div>
        </div>
      )}

      {installed && !attached && (
        <>
          <div className="studio-engine-usage" data-studio-engine-usage>
            <Meter
              label={t("studioEngines.usage.ram")}
              value={usage.memoryBytes === null ? null : (usage.memoryBytes / limits.memoryBytes) * 100}
              text={usage.memoryBytes === null ? t("studioEngines.usage.idle") : t("studioEngines.usage.ramOf", { used: formatBytes(t, usage.memoryBytes), limit: formatBytes(t, limits.memoryBytes) })}
            />
            <Meter
              label={t("studioEngines.usage.disk")}
              value={host.diskBudgetBytes > 0 ? (usage.diskBytes / host.diskBudgetBytes) * 100 : null}
              text={formatBytes(t, usage.diskBytes)}
            />
            <Meter
              label={t("studioEngines.usage.cpu")}
              value={usage.cpuPercent === null ? null : Math.min(100, usage.cpuPercent / Math.max(1, limits.threads))}
              text={usage.cpuPercent === null ? t("studioEngines.usage.idle") : `${Math.round(Math.min(100, usage.cpuPercent / Math.max(1, limits.threads)))}%`}
            />
            <div className="studio-engine-note">
              {usage.lastUsedAt ? lastUsedText(t, locale, usage.lastUsedAt) : t("studioEngines.usage.never")}
            </div>
          </div>
          <LimitsEditor engineId={spec.id} limits={limits} disabled={busy} cgroupCpu={host.cgroupCpu} running={state === "ready" || state === "starting"} onSave={onSetLimits} />
        </>
      )}

      <div className="studio-engine-models" data-studio-engine-models>
        <div className="studio-engine-models-head">
          <div>
            <div className="studio-label">{t("studioEngines.models.title")}</div>
            {!attached && !installed && !installing && <p className="studio-engine-note" data-studio-engine-need>{t("studioEngines.models.needEngine")}</p>}
          </div>
          {!attached && onToggleHf && (
            <button type="button" className="studio-secondary" onClick={onToggleHf} aria-expanded={!!hfOpen} data-studio-hf-toggle={spec.id}>
              <Plus className="size-3.5 mr-1" aria-hidden="true" />{t("studioHf.ui.add")}
            </button>
          )}
        </div>
        {hfOpen && hfSlot}
        {spec.models.map((model) => {
          const current = modelState(model.id)
          const modelStatus = attached ? "ready" : current?.state ?? "absent"
          const speed = modelSpeedText(t, model.speed)
          const note = translateOr(t, model.descriptionKey)
          const canChange = !attached && installed
          return (
            <div key={model.id} className="studio-engine-model" data-studio-engine-model={model.id} data-state={modelStatus}>
              <div className="studio-engine-model-main">
                <div className="studio-engine-model-name">
                  {model.label}
                </div>
                <div className="studio-engine-model-tags">
                  {model.user && <span className="studio-engine-badge" data-studio-user-badge>{t("studioHf.ui.fromHf")}</span>}
                  {model.tier !== "default" && <span className="studio-engine-badge">{t(`studioEngines.models.tier.${model.tier}`)}</span>}
                  <span className="studio-engine-badge" data-personal={isPersonalOnly(model) || undefined} title={t("studioEngines.models.licenseNote", { license: model.license })} data-studio-engine-license>
                    {model.commercialOk === true ? t("studioEngines.models.commercial") : t("studioEngines.models.personalOnly")}
                  </span>
                </div>
                {note && <div className="studio-engine-note">{note}</div>}
                {model.user && (
                  <div className="studio-engine-note studio-hf-origin" data-studio-user-model>
                    <button type="button" className="studio-link" onClick={() => openExternal(`https://huggingface.co/${model.user!.repo}`)} aria-label={t("studioHf.ui.userRepo", { repo: model.user.repo })} data-studio-user-model-link>
                      <ExternalLink className="size-3" aria-hidden="true" />{model.user.repo}
                    </button>
                    {!model.user.verified && <span className="studio-engine-badge">{t("studioHf.ui.unverified")}</span>}
                    {model.user.warnings.map((warning) => <span key={warning} className="studio-hf-origin-warn">{reasonText(t, { key: warning, params: {} })}</span>)}
                  </div>
                )}
                <div className="studio-engine-note studio-engine-model-facts">
                  <span><HardDrive aria-hidden="true" />{t("studioEngines.models.disk", { size: formatBytes(t, model.diskBytes) })}</span>
                  <span><Cpu aria-hidden="true" />{t("studioEngines.models.ram", { size: formatBytes(t, model.ramBytes) })}</span>
                  <span><Server aria-hidden="true" />{model.languages.length > 0 ? model.languages.join(", ") : t("studioEngines.models.languagesAny")}</span>
                  {speed && <span data-studio-engine-speed>{speed}</span>}
                </div>
                {current?.error && modelStatus === "error" && <div className="studio-provider-error" role="alert">{t("studio.error.engineStartFailed")}<StudioErrorDetail message={current.error} /></div>}
              </div>
              <div className="studio-engine-model-side">
                {modelStatus === "installing" && <span className="studio-engine-model-state"><Loader2 className="size-3.5 animate-spin" aria-hidden="true" />{t("studioEngines.models.state.installing")}</span>}
                {modelStatus === "ready" && <span className="studio-engine-model-state"><Check className="size-3.5" aria-hidden="true" />{t("studioEngines.models.state.ready")}</span>}
                {canChange && (modelStatus === "absent" || modelStatus === "error") && (
                  <button type="button" className="studio-secondary" onClick={() => onInstallModel(model.id)} disabled={busy} data-studio-model-install>{t("studioEngines.actions.installModel")}</button>
                )}
                {canChange && model.user && modelStatus === "error" && (
                  <button type="button" className="studio-secondary" onClick={() => onRemoveModel(model.id)} disabled={busy} data-studio-model-remove>{t("studioEngines.actions.removeModel")}</button>
                )}
                {canChange && modelStatus === "ready" && (
                  <button type="button" className="studio-secondary" onClick={() => onRemoveModel(model.id)} disabled={busy} data-studio-model-remove>{t("studioEngines.actions.removeModel")}</button>
                )}
              </div>
            </div>
          )
        })}
      </div>
    </section>
  )
}

/** Memory, threads and idle stop: three numbers, saved together; a running engine takes them at its next start. */
function LimitsEditor({ engineId, limits, disabled, cgroupCpu, running, onSave }: {
  engineId: string
  limits: StudioEngineStatus["limits"]
  disabled?: boolean
  cgroupCpu: boolean
  running: boolean
  onSave: (limits: StudioEngineLimitsInput) => void
}) {
  const t = useT()
  const saved = limitsDraftOf(limits)
  const [draft, setDraft] = useState<LimitsDraft>(saved)
  const [invalid, setInvalid] = useState(false)
  // The saved limits changed (the server's answer, another window): the fields follow.
  const key = `${saved.memoryGb}|${saved.threads}|${saved.idleMin}`
  useEffect(() => { setDraft({ memoryGb: key.split("|")[0]!, threads: key.split("|")[1]!, idleMin: key.split("|")[2]! }); setInvalid(false) }, [key])
  const dirty = !sameDraft(draft, saved)
  const set = (patch: Partial<LimitsDraft>) => { setDraft((current) => ({ ...current, ...patch })); setInvalid(false) }

  const submit = () => {
    const parsed = parseLimitsDraft(engineId, draft)
    if (!parsed) { setInvalid(true); return }
    onSave(parsed)
  }
  const field = (name: keyof LimitsDraft, label: string, hint?: string) => (
    <label className="studio-engine-limit">
      <span>{label}</span>
      <input className="studio-input" inputMode="decimal" autoComplete="off" value={draft[name]} disabled={disabled}
        onChange={(event) => set({ [name]: event.target.value })}
        onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); submit() } }}
        aria-invalid={invalid || undefined} data-studio-limit={name} />
      {hint && <span className="studio-engine-note">{hint}</span>}
    </label>
  )
  return (
    <div className="studio-engine-limits" data-studio-engine-limits>
      <div className="studio-label">{t("studioEngines.limits.title")}</div>
      <div className="studio-engine-limit-row">
        {field("memoryGb", t("studioEngines.limits.memory"))}
        {field("threads", t("studioEngines.limits.threads"))}
        {field("idleMin", t("studioEngines.limits.idle"))}
      </div>
      <p className="studio-engine-note" data-studio-limit-hint>{t("studioEngines.limits.idleHint")}</p>
      {!cgroupCpu && <p className="studio-engine-note" data-studio-engine-no-cgroup>{t("studioEngines.host.noCgroup")}</p>}
      {invalid && <p className="studio-provider-error" role="alert" data-studio-limits-invalid>{t("studioEngines.limits.invalid")}</p>}
      {dirty && (
        <div className="studio-engine-limit-actions">
          {running && <span className="studio-engine-note">{t("studioEngines.limits.appliesOnStart")}</span>}
          <span className="flex-1" />
          <button type="button" className="studio-secondary" onClick={() => { setDraft(saved); setInvalid(false) }} disabled={disabled}>{t("studioEngines.limits.reset")}</button>
          <button type="button" className="studio-primary is-compact" onClick={submit} disabled={disabled} data-studio-limits-save>{t("studioEngines.limits.save")}</button>
        </div>
      )}
    </div>
  )
}
