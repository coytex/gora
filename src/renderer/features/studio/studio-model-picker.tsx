import { useEffect, useId, useMemo, useRef, useState } from "react"
import { Check, ChevronsUpDown, RefreshCw, Search } from "../../icons/gora"
import { Popover, PopoverContent, PopoverTrigger } from "../../components/ui/popover"
import { useT } from "../../lib/i18n"
import { cn } from "../../lib/utils"
import { isStudioFree, studioPresetOf, type StudioCatalog, type StudioModel, type StudioProviderId } from "../../../shared/studio"
import { capabilityHints, engineBlockReason, errorText, filterModels, groupModels, localBadges, modelKey, priceLabel, providerName, type ProviderLabels, type StudioEngineStates } from "./studio-model"

/** More rows than this are not drawn at once: the search narrows a long catalog. */
export const MODEL_ROWS_MAX = 150

interface ListProps {
  models: readonly StudioModel[]
  errors?: StudioCatalog["errors"]
  selectedKey: string | null
  onPick: (model: StudioModel) => void
  onRefresh?: () => void
  refreshing?: boolean
  loading?: boolean
  /** The engine behind each local provider (from studio.providers): one that is not set up shows why, with a way to the engines. */
  engineStates?: StudioEngineStates
  /** Names of custom providers (from studio.providers), for their groups. */
  providerLabels?: ProviderLabels
  /** Opens the local models' settings (Connections → Локальные модели). */
  onOpenEngines?: () => void
}

/** Why a model's engine cannot run a job now (a local model whose engine is absent, installing, failed, offline); null when it can. */
const blockedBy = (states: StudioEngineStates | undefined, model: StudioModel) =>
  studioPresetOf(model.provider)?.family === "local" ? engineBlockReason(states?.[model.provider]) : null

/** The searchable list of models under their providers: name, what it can do, the price of one unit. */
export function StudioModelList({ models, errors = [], selectedKey, onPick, onRefresh, refreshing, loading, engineStates, providerLabels, onOpenEngines }: ListProps) {
  const t = useT()
  const [query, setQuery] = useState("")
  const [active, setActive] = useState(0)
  const list = useRef<HTMLDivElement>(null)

  const found = useMemo(() => filterModels(models, query, providerLabels), [models, query, providerLabels])
  const shown = useMemo(() => found.slice(0, MODEL_ROWS_MAX), [found])
  // A local provider whose engine is not set up has no models to list; its group still says why (not while searching).
  const stuckProviders = useMemo<StudioProviderId[]>(
    () => (query.trim() ? [] : (Object.keys(engineStates ?? {}) as StudioProviderId[]).filter((provider) => studioPresetOf(provider)?.family === "local" && engineBlockReason(engineStates?.[provider]) !== null)),
    [engineStates, query],
  )
  const groups = useMemo(() => groupModels(shown, t, stuckProviders, providerLabels), [shown, t, stuckProviders, providerLabels])
  // Rows in the order they are drawn (grouped), for the arrow keys; a row that cannot be picked is skipped.
  const rows = useMemo(() => groups.flatMap((group) => group.models).filter((model) => blockedBy(engineStates, model) === null), [groups, engineStates])

  useEffect(() => { setActive(0) }, [query])
  useEffect(() => {
    list.current?.querySelector<HTMLElement>(`[data-row-index="${active}"]`)?.scrollIntoView?.({ block: "nearest" })
  }, [active])

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === "ArrowDown") { event.preventDefault(); setActive((index) => Math.min(rows.length - 1, index + 1)) }
    else if (event.key === "ArrowUp") { event.preventDefault(); setActive((index) => Math.max(0, index - 1)) }
    else if (event.key === "Enter" && rows[active]) { event.preventDefault(); onPick(rows[active]!) }
  }

  return (
    <div className="studio-models" data-studio-models>
      <div className="studio-models-search">
        <Search className="size-4 shrink-0 text-muted-foreground" />
        <input
          autoFocus
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={onKeyDown}
          placeholder={t("studio.models.search")}
          aria-label={t("studio.models.search")}
          role="combobox"
          aria-expanded
          aria-controls="studio-model-listbox"
          aria-activedescendant={rows[active] ? `studio-model-${active}` : undefined}
        />
        {onRefresh && (
          <button type="button" className="studio-icon-btn is-small" onClick={onRefresh} disabled={refreshing} aria-label={t("studio.models.refresh")} title={t("studio.models.refresh")}>
            <RefreshCw className={cn("size-3.5", refreshing && "studio-spin")} />
          </button>
        )}
      </div>

      <div ref={list} id="studio-model-listbox" role="listbox" aria-label={t("studio.form.model")} className="studio-models-list">
        {/* What did not load comes first: below a long list nobody would see it. */}
        {errors.map(({ provider, error }) => (
          <div key={provider} className="studio-models-error" data-studio-catalog-error={provider}>
            {t("studio.models.providerFailed", { provider: providerName(provider, undefined, providerLabels), reason: errorText(error, t) })}
          </div>
        ))}
        {groups.map((group) => {
          const reason = group.models.length === 0 || group.models.some((model) => blockedBy(engineStates, model)) ? engineBlockReason(engineStates?.[group.provider]) : null
          return (
            <div key={group.provider} role="group" aria-label={group.name} data-studio-provider={group.provider}>
              <div className="studio-models-group">{group.name}</div>
              {reason && (
                <div className="studio-models-engine" data-studio-engine-reason={reason}>
                  <span>{t(reason === "unavailable" && group.provider === "local-mac" ? "studioAudio.engine.unavailableMac" : `studioAudio.engine.${reason}`)}</span>
                  {onOpenEngines && <button type="button" className="studio-link" onClick={onOpenEngines} data-studio-open-engines>{t("studioAudio.engine.open")}</button>}
                </div>
              )}
              {group.models.map((model) => {
                const key = modelKey(model)
                const blocked = blockedBy(engineStates, model) !== null
                const index = blocked ? -1 : rows.indexOf(model)
                const price = isStudioFree(model) && model.local ? t("studioAudio.freeLocal") : priceLabel(model, t)
                const badges = localBadges(model, t)
                const hints = [
                  ...capabilityHints(model, t),
                  ...(badges?.eta ? [badges.eta] : []),
                ]
                return (
                  <button
                    key={key}
                    type="button"
                    role="option"
                    id={blocked ? undefined : `studio-model-${index}`}
                    aria-selected={key === selectedKey}
                    aria-disabled={blocked || undefined}
                    disabled={blocked}
                    data-row-index={blocked ? undefined : index}
                    data-model={key}
                    tabIndex={-1}
                    className={cn("studio-model-row", !blocked && index === active && "is-active", blocked && "is-blocked")}
                    onMouseMove={() => { if (!blocked && active !== index) setActive(index) }}
                    onClick={() => onPick(model)}
                    title={model.description ?? model.id}
                  >
                    <span className="studio-model-row-main">
                      <span className="studio-model-row-name">{model.label}</span>
                      {hints.length > 0 && <span className="studio-model-row-hints">{hints.join(" · ")}</span>}
                      {badges && (badges.slow || badges.personalOnly) && (
                        <span className="studio-model-row-badges">
                          {badges.slow && <span className="studio-badge" data-studio-badge="slow">{t("studioAudio.badge.slow")}</span>}
                          {badges.personalOnly && <span className="studio-badge" data-studio-badge="personal">{t("studioAudio.badge.personalOnly")}</span>}
                        </span>
                      )}
                    </span>
                    {price && <span className="studio-model-row-price">{price}</span>}
                    {key === selectedKey && <Check className="size-3.5 shrink-0" />}
                  </button>
                )
              })}
            </div>
          )
        })}

        {rows.length === 0 && (
          <div className="studio-models-empty">{loading ? t("common.loading") : query.trim() ? t("studio.models.nothingFound") : t("studio.models.empty")}</div>
        )}
        {found.length > shown.length && (
          <div className="studio-models-more">{t("studio.models.more", { count: found.length - shown.length })}</div>
        )}
      </div>
    </div>
  )
}

/** The model field of the form: shows the chosen model, opens the list. */
export function StudioModelPicker({ model, labelId, failed, ...list }: Omit<ListProps, "selectedKey" | "onPick"> & {
  model: StudioModel | null
  onPick: (model: StudioModel) => void
  /** The id of the field's visible label («Модель»): the trigger is named by it and by the chosen model. */
  labelId?: string
  /** The whole catalog request failed (no list at all). */
  failed?: boolean
}) {
  const t = useT()
  const valueId = useId()
  const [open, setOpen] = useState(false)
  const errors = list.errors ?? []
  const trouble = failed
    ? t("studio.models.loadFailed")
    : errors.length === 1 ? t("studio.models.providerFailed", { provider: providerName(errors[0]!.provider, undefined, list.providerLabels), reason: errorText(errors[0]!.error, t) })
    : errors.length > 1 ? t("studio.models.providersFailed", { providers: errors.map(({ provider }) => providerName(provider, undefined, list.providerLabels)).join(", ") })
    : null
  const price = model ? (isStudioFree(model) && model.local ? t("studioAudio.freeLocal") : priceLabel(model, t)) : null
  return (
    <>
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="studio-model-trigger"
          {...(labelId ? { "aria-labelledby": `${labelId} ${valueId}` } : { "aria-label": t("studio.form.model") })}
          data-studio-model-trigger
        >
          <span className="studio-model-row-main" id={valueId}>
            <span className="studio-model-row-name">{model ? model.label : list.loading ? t("common.loading") : t("studio.form.pickModel")}</span>
            {model && (
              <span className="studio-model-row-hints">
                {[providerName(model.provider, t, list.providerLabels), price].filter(Boolean).join(" · ")}
              </span>
            )}
          </span>
          <ChevronsUpDown className="size-4 shrink-0 text-muted-foreground" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" sideOffset={6} className="studio-models-popover p-0">
        <StudioModelList {...list} selectedKey={model ? modelKey(model) : null} onPick={(picked) => { list.onPick(picked); setOpen(false) }} />
      </PopoverContent>
    </Popover>
    {trouble && (
      <p className="studio-model-trouble" role="alert" data-studio-catalog-trouble>
        <span>{trouble}</span>
        {list.onRefresh && (
          <button type="button" className="studio-link" onClick={list.onRefresh} disabled={list.refreshing} data-studio-catalog-retry>
            {t(list.refreshing ? "studio.models.refreshing" : "studio.models.refreshShort")}
          </button>
        )}
      </p>
    )}
    </>
  )
}
