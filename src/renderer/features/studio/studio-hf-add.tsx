import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react"
import { toast } from "sonner"
import { AlertTriangle, Check, ClipboardPaste, Download, ExternalLink, Key, Loader2, Search } from "../../icons/gora"
import { useT } from "../../lib/i18n"
import { trpc } from "../../lib/trpc"
import type { Translate } from "../../../shared/i18n"
import type { StudioEngineFile, StudioEnginesOverview, StudioHfFit, StudioHfPlan, StudioHfPreview, StudioHfRole, StudioHfSlot } from "../../../shared/studio-engines"
import { engineTexts, progressLine } from "./studio-engine-card"
import { failureText, studioErrorFrom } from "./studio-model"
import { formatBytes, percentOf } from "../settings/local-models/format"
import {
  baseName, companionCandidates, fileKey, initialSelection, installInput, licenseOf, missingSlots, openExternal, reasonText, repoUrl, slotFiles,
  type HfSelection,
} from "./studio-hf-model"

/** What the server says when a repo needs a token the owner has not given (or has not accepted the terms for). */
const isUnauthorized = (error: unknown): boolean => studioErrorFrom(error).code === "unauthorized"

// ── The Hugging Face token: set / clear, masked, status only ─────────────────────────────────────

/** The token for gated and private repos. It is stored on the server as a secret; this field only ever sees «set» and the last four characters. */
export function StudioHfToken({ onChanged }: { onChanged?: () => void }) {
  const t = useT()
  const utils = trpc.useUtils()
  const status = trpc.studio.engineHfTokenStatus.useQuery(undefined, { retry: false })
  const setToken = trpc.studio.engineHfTokenSet.useMutation()
  const clearToken = trpc.studio.engineHfTokenClear.useMutation()
  const [value, setValue] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const inputId = useId()
  const set = status.data?.set === true

  const refresh = async () => { await utils.studio.engineHfTokenStatus.invalidate(); onChanged?.() }
  const save = async () => {
    const token = value.trim()
    if (token.length < 8) { setError(t("studioHf.ui.token.invalid")); return }
    setBusy(true); setError(null)
    try { await setToken.mutateAsync({ token }); setValue(""); toast.success(t("studioHf.ui.token.saved")); await refresh() }
    catch (failure) { setError(failureText(failure, t)) }
    finally { setBusy(false) }
  }
  const clear = async () => {
    setBusy(true); setError(null)
    try { await clearToken.mutateAsync(); await refresh() }
    catch (failure) { setError(failureText(failure, t)) }
    finally { setBusy(false) }
  }

  return (
    <div className="studio-hf-token" data-studio-hf-token>
      <label className="studio-label" htmlFor={inputId}><Key className="size-3.5" aria-hidden="true" />{t("studioHf.ui.token.title")}</label>
      <p className="studio-engine-note">{t("studioHf.ui.token.hint")}</p>
      {status.isError ? (
        <p className="studio-engine-note is-warn" role="status">{t("studioHf.ui.token.statusFailed")}</p>
      ) : (
        <p className="studio-engine-note" role="status" data-studio-hf-token-status={set ? "set" : "none"}>
          {status.isLoading ? t("studioEngines.loading") : set ? t("studioHf.ui.token.set", { tail: status.data?.tail ?? "" }) : t("studioHf.ui.token.none")}
        </p>
      )}
      <div className="studio-hf-row">
        <input id={inputId} className="studio-input" type="password" autoComplete="off" spellCheck={false} placeholder="hf_…" value={value} disabled={busy}
          onChange={(event) => { setValue(event.target.value); setError(null) }}
          onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); void save() } }}
          aria-invalid={error ? true : undefined} data-studio-hf-token-input />
        <button type="button" className="studio-secondary" onClick={() => void save()} disabled={busy || value.trim() === ""} data-studio-hf-token-save>{t(set ? "studioHf.ui.token.replace" : "studioHf.ui.token.save")}</button>
        {set && <button type="button" className="studio-secondary" onClick={() => void clear()} disabled={busy} data-studio-hf-token-clear>{t("studioHf.ui.token.clear")}</button>}
      </div>
      {error && <p className="studio-provider-error" role="alert" data-studio-hf-token-error>{error}</p>}
    </div>
  )
}

// ── One slot: the file (or files) that play a role ───────────────────────────────────────────────

function fileLine(t: Translate, file: StudioEngineFile, withRepo: boolean): string {
  return [baseName(file.path), formatBytes(t, file.bytes), withRepo ? file.repo : null].filter(Boolean).join(" · ")
}

function CompanionPicker({ role, onPick, picked }: { role: StudioHfRole; picked: StudioEngineFile[]; onPick: (files: StudioEngineFile[]) => void }) {
  const t = useT()
  const utils = trpc.useUtils()
  const [open, setOpen] = useState(false)
  const [url, setUrl] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [found, setFound] = useState<{ repo: string; files: StudioEngineFile[] } | null>(null)
  const inputId = useId()
  const name = `companion-${role}-${inputId}`

  const look = async () => {
    const link = url.trim()
    if (link.length < 3) return
    setBusy(true); setError(null); setFound(null)
    try {
      const preview = await utils.studio.engineHfInspect.fetch({ url: link, purpose: "companion" })
      const files = companionCandidates(preview, role)
      if (files.length === 0) setError(t("studioHf.ui.companion.empty"))
      else setFound({ repo: preview.repo, files })
    } catch (failure) { setError(isUnauthorized(failure) ? t("studioHf.needsToken") : failureText(failure, t)) }
    finally { setBusy(false) }
  }

  if (!open) return <button type="button" className="studio-link self-start" onClick={() => setOpen(true)} data-studio-hf-companion-open={role}>{t("studioHf.ui.companion.open")}</button>
  return (
    <div className="studio-hf-companion" data-studio-hf-companion={role}>
      <label className="studio-engine-note" htmlFor={inputId}>{t("studioHf.ui.companion.label", { role: t(`studioHf.role.${role}`) })}</label>
      <div className="studio-hf-row">
        <input id={inputId} className="studio-input" inputMode="url" autoComplete="off" spellCheck={false} placeholder="https://huggingface.co/…" value={url} disabled={busy}
          onChange={(event) => setUrl(event.target.value)}
          onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); void look() } }} data-studio-hf-companion-input />
        <button type="button" className="studio-secondary" onClick={() => void look()} disabled={busy || url.trim().length < 3} data-studio-hf-companion-look>
          {busy ? <Loader2 className="size-3.5 studio-spin" aria-hidden="true" /> : <Search className="size-3.5" aria-hidden="true" />}
          <span className="ml-1.5">{t("studioHf.ui.inspect")}</span>
        </button>
      </div>
      {error && <p className="studio-provider-error" role="alert" data-studio-hf-companion-error>{error}</p>}
      {found && (
        <fieldset className="studio-hf-fieldset">
          <legend className="studio-engine-note">{t("studioHf.ui.companion.from", { repo: found.repo })}</legend>
          {found.files.map((file) => (
            <label key={fileKey(file)} className="studio-hf-option">
              <input type="radio" name={name} checked={picked.some((item) => fileKey(item) === fileKey(file))} onChange={() => onPick([file])} />
              <span className="studio-hf-option-text">{fileLine(t, file, false)}</span>
            </label>
          ))}
        </fieldset>
      )}
    </div>
  )
}

function SlotPicker({ slot, selected, companionAllowed, onChange }: {
  slot: StudioHfSlot
  selected: StudioEngineFile[]
  companionAllowed: boolean
  onChange: (files: StudioEngineFile[]) => void
}) {
  const t = useT()
  const uid = useId()
  const label = t(`studioHf.role.${slot.role}`)
  const mine = slotFiles(slot)
  const chosen = new Set(selected.map(fileKey))
  const external = selected.filter((file) => !mine.some((item) => fileKey(item) === fileKey(file)))
  const showGroupNames = slot.groups.length > 1 || slot.groups.some((group) => group.quant !== null)
  const prefilled = slot.selected.length === 0 && slot.prefill.length > 0

  return (
    <fieldset className="studio-hf-slot" data-studio-hf-slot={slot.role}>
      <legend className="studio-hf-slot-title">
        {label}
        <span className="studio-engine-badge">{t(slot.required ? "studioHf.ui.required" : "studioHf.ui.optional")}</span>
      </legend>
      {prefilled && <p className="studio-engine-note" data-studio-hf-prefill>{t("studioHf.ui.prefill", { repo: slot.prefill[0]?.repo ?? "" })}</p>}
      {mine.length === 0 && slot.prefill.length === 0 && <p className="studio-engine-note">{t("studioHf.ui.slotEmpty")}</p>}

      {slot.groups.map((group) => (
        <div key={group.quant ?? "none"} className="studio-hf-group" data-studio-hf-quant={group.quant ?? ""}>
          {showGroupNames && <div className="studio-hf-group-title">{group.quant ?? t("studioHf.ui.quantNone")}</div>}
          {group.files.map((file) => (
            <label key={fileKey(file)} className="studio-hf-option">
              {slot.multi
                ? <input type="checkbox" checked={chosen.has(fileKey(file))}
                    onChange={(event) => onChange(event.target.checked ? [...selected, file] : selected.filter((item) => fileKey(item) !== fileKey(file)))} />
                : <input type="radio" name={`${uid}-${slot.role}`} checked={chosen.has(fileKey(file))} onChange={() => onChange([file])} />}
              <span className="studio-hf-option-text">{fileLine(t, file, false)}</span>
            </label>
          ))}
        </div>
      ))}

      {!slot.multi && slot.prefill.length > 0 && mine.length > 0 && (
        <label className="studio-hf-option">
          <input type="radio" name={`${uid}-${slot.role}`} checked={slot.prefill.every((file) => chosen.has(fileKey(file)))} onChange={() => onChange(slot.prefill)} />
          <span className="studio-hf-option-text">{t("studioHf.ui.recommended")}: {slot.prefill.map((file) => fileLine(t, file, true)).join(", ")}</span>
        </label>
      )}
      {!slot.multi && slot.prefill.length > 0 && mine.length === 0 && external.length === 0 && selected.length === 0 && (
        <button type="button" className="studio-secondary self-start" onClick={() => onChange(slot.prefill)} data-studio-hf-use-prefill>{t("studioHf.ui.usePrefill")}</button>
      )}
      {external.length > 0 && !slot.prefill.every((file) => chosen.has(fileKey(file))) && external.map((file) => (
        <label key={fileKey(file)} className="studio-hf-option" data-studio-hf-external>
          <input type="radio" name={`${uid}-${slot.role}`} checked readOnly />
          <span className="studio-hf-option-text">{fileLine(t, file, true)}</span>
        </label>
      ))}
      {!slot.required && !slot.multi && (
        <label className="studio-hf-option">
          <input type="radio" name={`${uid}-${slot.role}`} checked={selected.length === 0} onChange={() => onChange([])} />
          <span className="studio-hf-option-text">{t("studioHf.ui.noFile")}</span>
        </label>
      )}
      {!slot.multi && companionAllowed && <CompanionPicker role={slot.role} picked={selected} onPick={onChange} />}
    </fieldset>
  )
}

// ── The preview card ─────────────────────────────────────────────────────────────────────────────

function PlanLines({ plan, host, busy }: { plan: StudioHfPlan | null; host: StudioEnginesOverview["host"]; busy: boolean }) {
  const t = useT()
  if (!plan) return null
  const budgetLeft = Math.max(0, host.diskBudgetBytes - host.diskUsedBytes)
  const diskOk = plan.diskBytes <= host.diskFreeBytes && plan.diskBytes <= budgetLeft
  const ramOk = plan.ramBytes <= host.ramAvailableBytes
  return (
    <div className="studio-hf-plan" data-studio-hf-plan aria-busy={busy || undefined}>
      <div className="studio-engine-note studio-engine-model-facts">
        <span data-studio-hf-plan-disk data-ok={diskOk}>{t("studioHf.ui.plan.disk", { size: formatBytes(t, plan.diskBytes), free: formatBytes(t, Math.min(host.diskFreeBytes, budgetLeft)) })}</span>
        <span data-studio-hf-plan-ram data-ok={ramOk}>{t("studioHf.ui.plan.ram", { size: formatBytes(t, plan.ramBytes), free: formatBytes(t, host.ramAvailableBytes) })}</span>
      </div>
      {plan.reasons.length > 0 && (
        <ul className="studio-hf-reasons" role="alert" data-studio-hf-reasons>
          {plan.reasons.map((reason, index) => <li key={`${reason.key}-${index}`}>{reasonText(t, reason)}</li>)}
        </ul>
      )}
    </div>
  )
}

function PreviewCard({ preview, url, overview, engineId, onInstalled, onReinspect }: {
  preview: StudioHfPreview
  url: string
  overview: StudioEnginesOverview
  engineId?: string
  onInstalled: (started: { engineId: string; modelId: string }) => void
  onReinspect: () => void
}) {
  const t = useT()
  const utils = trpc.useUtils()
  const install = trpc.studio.engineHfInstall.useMutation()
  const installEngine = trpc.studio.engineInstall.useMutation()
  const nameId = useId()
  const fitName = useId()

  const fits = useMemo(() => (engineId ? preview.fits.filter((fit) => fit.engineId === engineId) : preview.fits), [preview, engineId])
  const [fitId, setFitId] = useState(fits[0]?.fitId ?? "")
  const fit: StudioHfFit | undefined = fits.find((item) => item.fitId === fitId) ?? fits[0]
  const [selection, setSelection] = useState<HfSelection>(() => (fits[0] ? initialSelection(fits[0]) : {}))
  const [label, setLabel] = useState(fits[0]?.label ?? "")
  const [plan, setPlan] = useState<StudioHfPlan | null>(fits[0]?.plan ?? null)
  const [planBusy, setPlanBusy] = useState(false)
  const [planError, setPlanError] = useState<string | null>(null)
  const [error, setError] = useState<{ text: string; token: boolean } | null>(null)
  const [starting, setStarting] = useState(false)
  const planSeq = useRef(0)

  const chooseFit = (next: StudioHfFit) => { setFitId(next.fitId); setSelection(initialSelection(next)); setLabel(next.label); setPlan(next.plan); setError(null) }

  // The same checks as the install, again whenever the chosen files change.
  const initialKey = useMemo(() => (fit ? JSON.stringify(installInput(preview, fit, url, initialSelection(fit)).roles) : ""), [preview, fit, url])
  const rolesKey = useMemo(() => (fit ? JSON.stringify(installInput(preview, fit, url, selection).roles) : ""), [preview, fit, url, selection])
  useEffect(() => {
    if (!fit) return
    if (rolesKey === initialKey) { planSeq.current += 1; setPlan(fit.plan); setPlanBusy(false); setPlanError(null); return }
    const id = ++planSeq.current
    setPlanBusy(true)
    utils.studio.engineHfPlan.fetch(installInput(preview, fit, url, selection))
      .then((next) => { if (id === planSeq.current) { setPlan(next); setPlanError(null) } })
      .catch((failure) => { if (id === planSeq.current) { setPlan(null); setPlanError(failureText(failure, t)) } })
      .finally(() => { if (id === planSeq.current) setPlanBusy(false) })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- rolesKey stands for the selection
  }, [rolesKey, initialKey, fit?.fitId])

  const license = licenseOf(preview)
  const engineName = (id: string) => engineTexts(t, { id }).name
  const missing = fit ? missingSlots(fit, selection) : []
  const canDownload = !!fit && fit.engineInstalled && !!plan?.ok && !planBusy && missing.length === 0 && !starting
  const labelValid = label.trim().length > 0

  const download = async () => {
    if (!fit) return
    setStarting(true); setError(null)
    try {
      const started = await install.mutateAsync(installInput(preview, fit, url, selection, labelValid ? label : undefined))
      onInstalled(started)
    } catch (failure) {
      setError({ text: isUnauthorized(failure) ? t("studioHf.needsToken") : failureText(failure, t), token: isUnauthorized(failure) })
    } finally {
      setStarting(false)
      void utils.studio.engines.invalidate()
    }
  }

  const noFitForEngine = engineId && fits.length === 0 && preview.fits.length > 0

  return (
    <div className="studio-hf-preview" data-studio-hf-preview aria-live="polite">
      <div className="studio-hf-head">
        <div className="studio-engine-model-name" data-studio-hf-name>
          {preview.name}
          <button type="button" className="studio-link" onClick={() => openExternal(preview.url || repoUrl(preview.repo))} data-studio-hf-open aria-label={t("studioHf.ui.openRepo", { repo: preview.repo })}>
            <ExternalLink className="size-3" aria-hidden="true" />{preview.repo}
          </button>
        </div>
        <div className="studio-engine-note">{t("studioHf.ui.by", { author: preview.author })}</div>
        <div className="studio-hf-badges">
          <span className="studio-engine-badge" data-personal={license !== "commercial" || undefined} data-studio-hf-license={license}
            title={preview.licenseName ?? preview.license ?? undefined}>
            {license === "commercial" ? t("studioEngines.models.commercial") : license === "personal" ? t("studioEngines.models.personalOnly") : t("studioHf.ui.licenseUnknown")}
            {(preview.licenseName ?? preview.license) && license !== "unknown" ? ` · ${preview.licenseName ?? preview.license}` : ""}
          </span>
          {preview.gated !== "no" && <span className="studio-engine-badge" data-studio-hf-gated={preview.gated}>{t(preview.gated === "manual" ? "studioHf.ui.gatedManual" : "studioHf.ui.gatedAuto")}</span>}
          {preview.private && <span className="studio-engine-badge" data-studio-hf-private>{t("studioHf.ui.private")}</span>}
          {preview.pipelineTag && <span className="studio-engine-badge">{preview.pipelineTag}</span>}
          {preview.library && <span className="studio-engine-badge">{preview.library}</span>}
          <span className="studio-engine-badge" title={preview.revision}>{preview.revision.slice(0, 7)}</span>
        </div>
        <div className="studio-engine-note studio-engine-model-facts">
          <span data-studio-hf-total>{t("studioHf.ui.total", { size: formatBytes(t, preview.totalBytes), count: preview.fileCount })}</span>
          {preview.subdir && <span>{t("studioHf.ui.subdir", { dir: preview.subdir })}</span>}
          {preview.focusFile && <span>{t("studioHf.ui.focusFile", { file: baseName(preview.focusFile) })}</span>}
        </div>
        {preview.truncated && <p className="studio-engine-note is-warn">{t("studioHf.ui.truncated")}</p>}
        {license === "unknown" && <p className="studio-engine-note is-warn" data-studio-hf-license-note>{t("studioHf.ui.licenseUnknownNote")}</p>}
      </div>

      {preview.needsToken && (
        <div className="studio-hf-notice" data-studio-hf-needs-token role="status">
          <AlertTriangle className="size-3.5" aria-hidden="true" />
          <div>
            <p>{preview.tokenSet ? t("studioHf.ui.tokenSetButRefused") : t("studioHf.needsToken")}</p>
            <button type="button" className="studio-link" onClick={() => openExternal(repoUrl(preview.repo))}>{t("studioHf.ui.acceptTerms")}</button>
            {!preview.tokenSet && <StudioHfToken onChanged={onReinspect} />}
          </div>
        </div>
      )}

      <details className="studio-hf-files" data-studio-hf-files>
        <summary>{t("studioHf.ui.allFiles", { count: preview.files.length })}</summary>
        <ul>
          {preview.files.map((file) => (
            <li key={file.path}>
              <span className="studio-hf-file-path">{file.path}</span>
              <span className="studio-hf-file-size">{file.quant ? `${file.quant} · ` : ""}{formatBytes(t, file.bytes)}</span>
            </li>
          ))}
        </ul>
      </details>

      {preview.fits.length === 0 || !fit ? (
        <div className="studio-hf-refusal" role="alert" data-studio-hf-refusal>
          <div className="studio-engine-confirm-title">{t("studioHf.ui.unsupported")}</div>
          {noFitForEngine
            ? <p className="studio-engine-note">{t("studioHf.ui.otherEngine", { engines: Array.from(new Set(preview.fits.map((item) => engineName(item.engineId)))).join(", ") })}</p>
            : preview.refusals.length > 0
              ? <ul className="studio-hf-reasons">{preview.refusals.map((reason, index) => <li key={`${reason.key}-${index}`}>{reasonText(t, reason)}</li>)}</ul>
              : <p className="studio-engine-note">{t("studioHf.ui.noReason")}</p>}
        </div>
      ) : (
        <div className="studio-hf-fit" data-studio-hf-fit={fit.fitId}>
          {fits.length > 1 ? (
            <fieldset className="studio-hf-fieldset">
              <legend className="studio-label">{t("studioHf.ui.fitsLegend")}</legend>
              {fits.map((item) => (
                <label key={item.fitId} className="studio-hf-option">
                  <input type="radio" name={fitName} checked={item.fitId === fit.fitId} onChange={() => chooseFit(item)} />
                  <span className="studio-hf-option-text">{engineName(item.engineId)} · {t(`studioEngines.kinds.${item.kind}`)} · {item.family}</span>
                </label>
              ))}
            </fieldset>
          ) : (
            <div className="studio-engine-note" data-studio-hf-fit-line>
              {t("studioHf.ui.fitsLine", { engine: engineName(fit.engineId), kind: t(`studioEngines.kinds.${fit.kind}`), family: fit.family })}
            </div>
          )}
          <div className="studio-hf-badges">
            <span className="studio-engine-badge" data-studio-hf-verified={fit.verified}>{t(fit.verified ? "studioHf.ui.verified" : "studioHf.ui.unverified")}</span>
            {fit.mode === "speaches-pull" && <span className="studio-engine-badge">{t("studioHf.ui.modePull")}</span>}
            {fit.languages.length > 0 && <span className="studio-engine-badge">{fit.languages.join(", ")}</span>}
          </div>
          {fit.warnings.map((warning, index) => <p key={`${warning.key}-${index}`} className="studio-engine-note is-warn" data-studio-hf-warning>{reasonText(t, warning)}</p>)}

          {!fit.engineInstalled && (
            <div className="studio-hf-notice" role="status" data-studio-hf-engine-missing>
              <AlertTriangle className="size-3.5" aria-hidden="true" />
              <div>
                <p>{t("studioHf.engineNotInstalled", { engine: engineName(fit.engineId) })}</p>
                <button type="button" className="studio-secondary" disabled={installEngine.isPending}
                  onClick={() => void installEngine.mutateAsync({ engineId: fit.engineId }).then(() => utils.studio.engines.invalidate()).catch((failure) => toast.error(t("studioEngines.actions.failed"), { description: failureText(failure, t) }))}
                  data-studio-hf-install-engine>{t("studioHf.ui.installEngine")}</button>
              </div>
            </div>
          )}

          {fit.mode === "files" && fit.slots.map((slot) => (
            <SlotPicker key={`${fit.fitId}-${slot.role}`} slot={slot} selected={selection[slot.role] ?? []} companionAllowed
              onChange={(files) => setSelection((current) => ({ ...current, [slot.role]: files }))} />
          ))}
          {fit.mode === "speaches-pull" && <p className="studio-engine-note">{t("studioHf.ui.pullNote")}</p>}
          {missing.length > 0 && <p className="studio-engine-note is-warn" role="status" data-studio-hf-missing>{missing.map((slot) => t("studioHf.missingRole", { role: t(`studioHf.role.${slot.role}`) })).join(" ")}</p>}

          <div className="studio-hf-name">
            <label className="studio-engine-note" htmlFor={nameId}>{t("studioHf.ui.modelName")}</label>
            <input id={nameId} className="studio-input" maxLength={80} value={label} onChange={(event) => setLabel(event.target.value)} data-studio-hf-label />
          </div>

          <PlanLines plan={plan} host={overview.host} busy={planBusy} />
          {planError && <p className="studio-provider-error" role="alert" data-studio-hf-plan-error>{planError}</p>}
          {error && (
            <div className="studio-provider-error" role="alert" data-studio-hf-error>
              {error.text}
              {error.token && !preview.tokenSet && <StudioHfToken onChanged={onReinspect} />}
            </div>
          )}

          <div className="studio-engine-confirm-row">
            <button type="button" className="studio-primary is-compact" onClick={() => void download()} disabled={!canDownload} data-studio-hf-download>
              {starting ? <Loader2 className="size-3.5 studio-spin" aria-hidden="true" /> : <Download className="size-3.5" aria-hidden="true" />}
              {plan ? t("studioHf.ui.download", { size: formatBytes(t, plan.diskBytes) }) : t("studioHf.ui.downloadPlain")}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

// ── Progress of a started install ────────────────────────────────────────────────────────────────

function InstallProgress({ started, overview, onDone, onRetryPreview }: {
  started: { engineId: string; modelId: string }
  overview: StudioEnginesOverview
  onDone: () => void
  onRetryPreview: () => void
}) {
  const t = useT()
  const utils = trpc.useUtils()
  const cancel = trpc.studio.engineCancelInstall.useMutation()
  const retry = trpc.studio.engineInstallModel.useMutation()
  const remove = trpc.studio.engineRemoveModel.useMutation()
  const [busy, setBusy] = useState(false)
  const [cancelled, setCancelled] = useState(false)
  const seen = useRef(false)

  const status = overview.engines.find((engine) => engine.id === started.engineId)
  const model = status?.models.find((item) => item.id === started.modelId)
  const progress = status?.progress && status.progress.modelId === started.modelId ? status.progress : null
  const state = model?.state ?? "absent"
  if (state !== "absent") seen.current = true
  // A cancelled add leaves nothing behind: the model is gone and the owner is back at the preview.
  const gone = state === "absent" && (cancelled || seen.current)
  useEffect(() => { if (gone) onRetryPreview() }, [gone, onRetryPreview])

  const act = async (action: () => Promise<unknown>, after?: () => void) => {
    setBusy(true)
    try { await action(); after?.() }
    catch (failure) { toast.error(t("studioEngines.actions.failed"), { description: failureText(failure, t) }) }
    finally { setBusy(false); void utils.studio.engines.invalidate(); void utils.studio.catalog.invalidate() }
  }

  return (
    <div className="studio-hf-progress" data-studio-hf-progress data-state={state} aria-live="polite">
      {state === "ready" ? (
        <>
          <p className="studio-engine-model-state" data-studio-hf-done><Check className="size-3.5" aria-hidden="true" />{t("studioHf.ui.done")}</p>
          <div className="studio-engine-confirm-row"><button type="button" className="studio-secondary" onClick={onDone} data-studio-hf-done-close>{t("studioHf.ui.addMore")}</button></div>
        </>
      ) : state === "error" ? (
        <>
          <div className="studio-provider-error" role="alert" data-studio-hf-failed>{t("studioHf.ui.failed")}{model?.error && <span className="studio-provider-error-detail" title={model.error}>{model.error}</span>}</div>
          <div className="studio-engine-confirm-row">
            <button type="button" className="studio-secondary" disabled={busy} data-studio-hf-remove
              onClick={() => void act(() => remove.mutateAsync({ engineId: started.engineId, modelId: started.modelId }), onRetryPreview)}>{t("studioEngines.actions.removeModel")}</button>
            <button type="button" className="studio-primary is-compact" disabled={busy} data-studio-hf-retry
              onClick={() => void act(() => retry.mutateAsync({ engineId: started.engineId, modelId: started.modelId }))}>{t("studioEngines.actions.retry")}</button>
          </div>
        </>
      ) : (
        <>
          <div className="studio-engine-meter-bar" role="progressbar" aria-label={t("studioHf.ui.downloading")} aria-valuemin={0} aria-valuemax={100}
            aria-valuenow={progress?.total ? percentOf(progress.bytes, progress.total) : undefined} data-indeterminate={progress?.total ? undefined : ""}>
            <span style={{ width: progress?.total ? `${percentOf(progress.bytes, progress.total)}%` : undefined }} />
          </div>
          <div className="studio-engine-note" data-studio-hf-progress-line>{progress ? progressLine(t, progress) : t("studioHf.ui.starting")}</div>
          <div className="studio-engine-confirm-row">
            <button type="button" className="studio-secondary" disabled={busy} data-studio-hf-cancel
              onClick={() => void act(() => cancel.mutateAsync({ engineId: started.engineId }), () => setCancelled(true))}>{t("studioEngines.actions.cancel")}</button>
          </div>
        </>
      )}
    </div>
  )
}

// ── The entry: link, inspect, preview, download ──────────────────────────────────────────────────

/**
 * «Добавить с Hugging Face»: the owner pastes a link, Gora shows what is in it and where it fits, nothing downloads until «Скачать».
 * `engineId` limits it to one engine's card; without it any engine that fits is offered.
 */
export function StudioHfAdd({ overview, engineId, onClose }: { overview: StudioEnginesOverview; engineId?: string; onClose?: () => void }) {
  const t = useT()
  const utils = trpc.useUtils()
  const inputId = useId()
  const [link, setLink] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [preview, setPreview] = useState<{ data: StudioHfPreview; url: string; nonce: number } | null>(null)
  const [started, setStarted] = useState<{ engineId: string; modelId: string } | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const seq = useRef(0)

  const inspect = useCallback(async (value: string) => {
    const url = value.trim()
    if (url.length < 3) return
    const id = ++seq.current
    setBusy(true); setError(null); setNote(null)
    try {
      const data = await utils.studio.engineHfInspect.fetch({ url, purpose: "model" })
      if (id === seq.current) setPreview((current) => ({ data, url, nonce: (current?.nonce ?? 0) + 1 }))
    } catch (failure) {
      if (id === seq.current) { setPreview(null); setError(isUnauthorized(failure) ? t("studioHf.needsToken") : failureText(failure, t)) }
    } finally { if (id === seq.current) setBusy(false) }
  }, [t, utils])

  const paste = async () => {
    try {
      const text = (await navigator.clipboard.readText()).trim()
      if (text) { setLink(text); void inspect(text) }
    } catch { setError(t("studioHf.ui.pasteBlocked")) }
  }
  const reinspect = useCallback(() => { if (preview) void inspect(preview.url) }, [preview, inspect])
  const backToPreview = useCallback(() => { setStarted(null); setNote(t("studioHf.ui.cancelledNote")) }, [t])

  return (
    <div className="studio-hf" data-studio-hf={engineId ?? "all"}>
      {!started && (
        <>
          <label className="studio-engine-note" htmlFor={inputId}>{t("studioHf.ui.linkLabel")}</label>
          <div className="studio-hf-row">
            <input id={inputId} className="studio-input" inputMode="url" autoComplete="off" spellCheck={false} placeholder={t("studioHf.ui.linkPlaceholder")} value={link} disabled={busy}
              onChange={(event) => { setLink(event.target.value); setError(null) }}
              onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); void inspect(link) } }}
              aria-invalid={error ? true : undefined} data-studio-hf-link />
            <button type="button" className="studio-icon-btn" onClick={() => void paste()} disabled={busy} aria-label={t("studioHf.ui.paste")} title={t("studioHf.ui.paste")} data-studio-hf-paste>
              <ClipboardPaste className="size-4" aria-hidden="true" />
            </button>
            <button type="button" className="studio-secondary" onClick={() => void inspect(link)} disabled={busy || link.trim().length < 3} data-studio-hf-inspect>
              {busy ? <Loader2 className="size-3.5 studio-spin" aria-hidden="true" /> : <Search className="size-3.5" aria-hidden="true" />}
              <span className="ml-1.5">{t("studioHf.ui.inspect")}</span>
            </button>
            {onClose && <button type="button" className="studio-secondary" onClick={onClose} data-studio-hf-close>{t("common.close")}</button>}
          </div>
          <p className="studio-engine-note">{t("studioHf.ui.hint")}</p>
          {busy && <p className="studio-engine-note" role="status" data-studio-hf-loading>{t("studioHf.ui.loading")}</p>}
          {error && <p className="studio-provider-error" role="alert" data-studio-hf-inspect-error>{error}</p>}
          {note && <p className="studio-engine-note" role="status" data-studio-hf-note>{note}</p>}
          {preview && <PreviewCard key={`${preview.data.revision}-${preview.nonce}`} preview={preview.data} url={preview.url} overview={overview} engineId={engineId} onInstalled={setStarted} onReinspect={reinspect} />}
        </>
      )}
      {started && <InstallProgress started={started} overview={overview} onDone={() => { setStarted(null); setPreview(null); setLink(""); setNote(null) }} onRetryPreview={backToPreview} />}
    </div>
  )
}

