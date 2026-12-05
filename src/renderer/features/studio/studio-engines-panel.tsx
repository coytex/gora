import { useCallback, useEffect, useMemo, useState } from "react"
import { toast } from "sonner"
import { useT } from "../../lib/i18n"
import { trpc } from "../../lib/trpc"
import type { StudioTarget } from "../../../shared/studio"
import type { StudioEngineLimitsInput } from "../../../shared/studio-engines"
import { ChipGroup } from "./studio-controls"
import { StudioEngineCard, anyInstalling } from "./studio-engine-card"
import { StudioHfAdd, StudioHfToken } from "./studio-hf-add"
import { failureText, studioErrorFrom } from "./studio-model"
import { formatBytes } from "../settings/local-models/format"
import "./studio.css"
import "./studio-engines.css"

const HIDDEN_KEY = "gora.studio.engines.hidden"
const TARGETS: readonly StudioTarget[] = ["server", "mac"]
/** While something installs the panel asks every 1.5 s; otherwise on open and every 15 s. */
export const ENGINES_POLL_FAST_MS = 1500
export const ENGINES_POLL_IDLE_MS = 15_000

/** Engines the owner hid: a per-viewer convenience, so it lives in this browser only and the panel works without it. */
function readHidden(): string[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(HIDDEN_KEY) ?? "[]")
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : []
  } catch { return [] }
}
function writeHidden(ids: string[]) {
  try { localStorage.setItem(HIDDEN_KEY, JSON.stringify(ids)) } catch { /* private window: the choice lasts until the panel closes */ }
}

/**
 * «Локальные модели»: the engines that run on the Gora server (and, later, on the Mac), with their install progress, limits,
 * use of the machine and models. Lives in the Connections dialog under the cloud keys.
 */
export function StudioEnginesPanel() {
  const t = useT()
  const utils = trpc.useUtils()
  const [fast, setFast] = useState(false)
  const overview = trpc.studio.engines.useQuery(undefined, { refetchInterval: fast ? ENGINES_POLL_FAST_MS : ENGINES_POLL_IDLE_MS, retry: false })
  const data = overview.data
  useEffect(() => { setFast(anyInstalling(data)) }, [data])

  const [target, setTarget] = useState<StudioTarget>("server")
  const [hidden, setHidden] = useState<string[]>(readHidden)
  const [showHidden, setShowHidden] = useState(false)
  const [pending, setPending] = useState<string | null>(null)
  /** Which «Добавить с Hugging Face» form is open: an engine id, "*" for the general one, or none. */
  const [hfOpen, setHfOpen] = useState<string | null>(null)
  const toggleHf = (key: string) => setHfOpen((current) => (current === key ? null : key))

  const install = trpc.studio.engineInstall.useMutation()
  const cancel = trpc.studio.engineCancelInstall.useMutation()
  const remove = trpc.studio.engineRemove.useMutation()
  const installModel = trpc.studio.engineInstallModel.useMutation()
  const removeModel = trpc.studio.engineRemoveModel.useMutation()
  const start = trpc.studio.engineStart.useMutation()
  const stop = trpc.studio.engineStop.useMutation()
  const setLimits = trpc.studio.engineSetLimits.useMutation()

  /** Runs one request for an engine; the overview is read again at once, and a failure says why. */
  const run = useCallback(async (engineId: string, action: () => Promise<unknown>, failure = "studioEngines.actions.failed") => {
    setPending(engineId)
    try {
      await action()
    } catch (error) {
      toast.error(t(failure), { description: failureText(error, t) })
    } finally {
      setPending(null)
      void utils.studio.engines.invalidate()
      void utils.studio.providers.invalidate()
      void utils.studio.catalog.invalidate()
    }
  }, [t, utils])

  const hide = (id: string) => { const next = [...hidden.filter((item) => item !== id), id]; setHidden(next); writeHidden(next) }
  const unhide = (id: string) => { const next = hidden.filter((item) => item !== id); setHidden(next); writeHidden(next) }

  const specs = useMemo(() => (data?.specs ?? []).filter((spec) => spec.target === target), [data, target])
  const visible = specs.filter((spec) => showHidden || !(spec.runtime === "attach" && hidden.includes(spec.id)))
  const hiddenCount = specs.filter((spec) => spec.runtime === "attach" && hidden.includes(spec.id)).length

  const failure = overview.error ? studioErrorFrom(overview.error) : null
  return (
    <div className="studio-engines" data-studio-engines>
      <div className="studio-engines-head">
        <div className="studio-engines-title">{t("studioEngines.title")}</div>
        <p className="studio-engines-text">{t("studioEngines.text")}</p>
      </div>

      <ChipGroup name="engine-target" label={t("studioEngines.target.label")} options={TARGETS} value={target} onChange={setTarget} format={(value) => t(`studioEngines.target.${value}`)} />

      {failure?.code === "engine-unavailable" ? (
        <p className="studio-engine-note" data-studio-engines-unavailable>{t("studioEngines.unavailable")}</p>
      ) : overview.error ? (
        <div className="studio-provider-error" role="alert" data-studio-engines-error>
          {t("studioEngines.loadFailed")}
          <button type="button" className="studio-secondary self-start" onClick={() => void overview.refetch()}>{t("common.retry")}</button>
        </div>
      ) : !data ? (
        <p className="studio-engine-note">{t("studioEngines.loading")}</p>
      ) : (
        <>
          {target === "server" && (
            <div className="studio-engines-host" data-studio-engines-host>
              <span>{t("studioEngines.host.ram")}: {formatBytes(t, data.host.ramAvailableBytes)}</span>
              <span>{t("studioEngines.host.disk")}: {t("studioEngines.host.diskOf", { used: formatBytes(t, data.host.diskUsedBytes), budget: formatBytes(t, data.host.diskBudgetBytes) })}</span>
            </div>
          )}
          {target === "server" && specs.some((spec) => spec.runtime !== "attach") && (
            <section className="studio-hf-general" data-studio-hf-general>
              <div className="studio-engine-models-head">
                <div className="min-w-0">
                  <div className="studio-engine-name">{t("studioHf.ui.title")}</div>
                  <p className="studio-engine-note">{t("studioHf.ui.shortHint")}</p>
                </div>
                <button type="button" className="studio-secondary" onClick={() => toggleHf("*")} aria-expanded={hfOpen === "*"} data-studio-hf-toggle="*">{t(hfOpen === "*" ? "common.close" : "studioHf.ui.addShort")}</button>
              </div>
              {hfOpen === "*" && <StudioHfAdd overview={data} />}
              {hfOpen === "*" && <StudioHfToken />}
            </section>
          )}
          {target === "mac" && specs.length === 0 && <p className="studio-engine-note" data-studio-engines-mac-soon>{t("studioEngines.target.macSoon")}</p>}
          {target === "server" && specs.length === 0 && <p className="studio-engine-note">{t("studioEngines.empty")}</p>}
          {visible.map((spec) => (
            <StudioEngineCard
              key={spec.id}
              spec={spec}
              status={data.engines.find((engine) => engine.id === spec.id)}
              host={data.host}
              busy={pending === spec.id}
              onInstall={() => void run(spec.id, () => install.mutateAsync({ engineId: spec.id }))}
              onCancel={() => void run(spec.id, () => cancel.mutateAsync({ engineId: spec.id }))}
              onStart={() => void run(spec.id, () => start.mutateAsync({ engineId: spec.id }))}
              onStop={() => void run(spec.id, () => stop.mutateAsync({ engineId: spec.id }))}
              onRemove={(removeImage) => void run(spec.id, () => remove.mutateAsync({ engineId: spec.id, removeImage }))}
              onInstallModel={(modelId) => void run(spec.id, () => installModel.mutateAsync({ engineId: spec.id, modelId }))}
              onRemoveModel={(modelId) => void run(spec.id, () => removeModel.mutateAsync({ engineId: spec.id, modelId }), "studioEngines.actions.removeModelFailed")}
              onSetLimits={(limits: StudioEngineLimitsInput) => void run(spec.id, async () => { await setLimits.mutateAsync(limits); toast.success(t("studioEngines.limits.saved")) }, "studioEngines.limits.saveFailed")}
              hidden={hidden.includes(spec.id)}
              onHide={spec.runtime === "attach" ? () => (hidden.includes(spec.id) ? unhide(spec.id) : hide(spec.id)) : undefined}
            />
          ))}
          {hiddenCount > 0 && !showHidden && (
            <button type="button" className="studio-link self-start" onClick={() => setShowHidden(true)} data-studio-engines-show-hidden>
              {t("studioEngines.hiddenCount", { count: hiddenCount })}
            </button>
          )}
        </>
      )}
    </div>
  )
}
