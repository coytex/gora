import { useEffect, useRef, useState } from "react"
import { modelVariantLabel } from "../../../shared/model-config"
import { Button } from "../../components/ui/button"
import { Input } from "../../components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger } from "../../components/ui/select"
import { getProfileKey, isProfileFenced, useRuntimeTarget } from "../../lib/runtime-target"
import { trpc } from "../../lib/trpc"
import { useT } from "../../lib/i18n"
import { captureLegacySubagentSelection, serializeLegacySubagentSelection } from "../agents/lib/legacy-subagent-selection"
import { ModelRow, Note } from "./models/model-row"
import { useSettingsFormDirty } from "./settings-editing"
import { createSubagentDefaultsState, editSubagentDefaults, hydrateSubagentDefaults, saveSubagentDefaultsInput, settleSubagentDefaultsSave } from "./subagent-defaults-state"
import { confirmDialog } from "../../components/ui/confirm-dialog"
import { ceilingLimits, engineMark, modelMark } from "../agents/lib/routing-marks"

/** Explicit profile-owned policy. Legacy preferences remain an unchanged fallback. */
export function SubagentDefaults({ profileKey }: { profileKey: string }) {
  const t = useT()
  const { target } = useRuntimeTarget()
  const ready = Boolean(target) && !isProfileFenced(target) && (target?.kind !== "server" || target.status === "connected")
  const defaults = trpc.subagents.defaults.useQuery(undefined, { enabled: ready, retry: false })
  // `policy`: the engines and models the owner's routing rules forbid come marked, so they can be greyed out with the reason.
  const catalog = trpc.subagents.catalog.useQuery({ policy: true }, { enabled: ready, retry: false, staleTime: 30_000 })
  const routing = trpc.subagents.routingPolicy.useQuery({}, { enabled: ready, retry: false, staleTime: 30_000 })
  const save = trpc.subagents.saveDefaults.useMutation()
  const legacyPreferences = captureLegacySubagentSelection()
  const legacyEntry = catalog.data?.providers.find(item => item.id === legacyPreferences.provider)
  const legacy = serializeLegacySubagentSelection(legacyPreferences, { customModel: legacyEntry?.defaultModelId, codexModels: legacyEntry?.models })
  const [state, setState] = useState(() => {
    const initial = createSubagentDefaultsState(profileKey, legacy)
    return ready && defaults.isSuccess ? hydrateSubagentDefaults(initial, defaults.data ?? null) : initial
  })
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  useEffect(() => {
    if (ready && defaults.isSuccess) setState(previous => hydrateSubagentDefaults(previous, defaults.data ?? null))
  }, [ready, defaults.isSuccess, defaults.data])
  useSettingsFormDirty(`subagent-default:${profileKey}`, state.dirty || saving)

  const providers = catalog.data?.providers ?? []
  const draft = !state.policy && !state.dirty ? { provider: legacy.provider, model: legacy.model ?? null } : state.draft
  const provider = providers.find(item => item.id === draft.provider)
  const model = draft.model
  const modelKnown = model === null ? provider?.supportsProviderDefault : provider?.models.some(item => item.id === model) || provider?.allowsCustomModel
  const supported = Boolean(provider?.codingSubagentSupported && provider.available && !provider.stale && provider.modelSource !== "unavailable")
  const canSave = ready && defaults.isSuccess && catalog.isSuccess && state.initialized && supported && Boolean(modelKnown) && !saving
  const unavailableRuntime = defaults.error?.data?.code === "NOT_FOUND" || catalog.error?.data?.code === "NOT_FOUND"

  const submit = async (retryConflict = false) => {
    if (!canSave) return
    setError(null)
    const submitted = { ...draft, model }
    let input
    try { input = saveSubagentDefaultsInput({ ...state, draft: submitted }, getProfileKey(), retryConflict) }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); return }
    setState(previous => ({ ...previous, draft: submitted, dirty: true }))
    setSaving(true)
    try {
      const result = await save.mutateAsync(input)
      if (!mounted.current || getProfileKey() !== profileKey) return
      setState(previous => settleSubagentDefaultsSave(previous, result, submitted))
    } catch (cause) {
      if (mounted.current && getProfileKey() === profileKey) setError(cause instanceof Error ? cause.message : String(cause))
    } finally { if (mounted.current && getProfileKey() === profileKey) setSaving(false) }
  }
  const reload = async () => {
    if (state.dirty && !(await confirmDialog({ title: t("settings.subagents.discard.title"), description: t("settings.subagents.discard.description"), confirmText: t("settings.subagents.discard.confirm"), destructive: true }))) return
    const initial = createSubagentDefaultsState(profileKey, legacy)
    setState(defaults.isSuccess ? hydrateSubagentDefaults(initial, defaults.data ?? null) : initial)
    setError(null)
    void defaults.refetch()
  }

  const selectedModel = model === null ? t("settings.subagents.currentModel") : provider?.models.find(item => item.id === model)?.name ?? modelVariantLabel(model, undefined, t)
  const providerName = provider && !supported ? t("settings.subagents.providerUnavailable", { label: provider.label }) : provider?.label ?? draft.provider
  const limits = ceilingLimits(routing.data?.effective.ceiling, t)
  return <section className="settings-group models-group" aria-label={t("settings.subagents.title")}>
    <ModelRow
      title label={t("settings.subagents.title")} info={t("settings.subagents.description")}
      controls={<fieldset disabled={!ready || !defaults.isSuccess || !catalog.isSuccess || saving} aria-busy={saving} className="models-controls m-0 min-w-0 border-0 p-0" style={{ gridTemplateColumns: "minmax(0,190px) minmax(0,1fr)" }}>
        <Select value={draft.provider || undefined} onValueChange={value => setState(previous => editSubagentDefaults({ ...previous, draft }, { provider: value }))}>
          <SelectTrigger aria-label={t("settings.subagents.providerAria")} className="px-2" title={providerName}><span className="truncate text-meta">{providerName}</span></SelectTrigger>
          <SelectContent>
            {!provider && draft.provider && <SelectItem value={draft.provider} disabled>{t("settings.subagents.savedChoice", { provider: draft.provider })}</SelectItem>}
            {providers.map(item => {
              const mark = engineMark(catalog.data, item.id)
              return <SelectItem key={item.id} value={item.id} title={mark ? `${t(`chat.modelSelector.policy.${mark.kind}`)}: ${mark.reason}` : undefined} disabled={!item.codingSubagentSupported || !item.available || item.stale || (Boolean(mark) && item.id !== draft.provider)}>{!item.codingSubagentSupported ? t("settings.subagents.chatOnly", { label: item.label }) : !item.available ? t("settings.subagents.optionUnavailable", { label: item.label }) : mark ? t("settings.subagents.forbiddenOption", { label: item.label }) : item.label}</SelectItem>
            })}
          </SelectContent>
        </Select>
        <Select value={model === null ? "default" : `model:${model}`} onValueChange={value => setState(previous => editSubagentDefaults({ ...previous, draft }, { model: value === "default" ? null : value.slice(6) }))}>
          <SelectTrigger aria-label={t("settings.subagents.modelAria")} className="px-2" title={selectedModel}><span className="truncate text-meta">{selectedModel}</span></SelectTrigger>
          <SelectContent>
            {provider?.supportsProviderDefault && <SelectItem value="default">{t("settings.subagents.currentModel")}</SelectItem>}
            {model !== null && !provider?.models.some(item => item.id === model) && <SelectItem value={`model:${model}`} disabled>{t("settings.subagents.savedModel", { model: modelVariantLabel(model, undefined, t) })}</SelectItem>}
            {provider?.models.map(item => {
              const mark = modelMark(catalog.data, provider.id, item.id)
              return <SelectItem key={item.id} value={`model:${item.id}`} title={mark ? `${t(`chat.modelSelector.policy.${mark.kind}`)}: ${mark.reason}` : undefined} disabled={Boolean(mark) && item.id !== model}>{mark ? t("settings.subagents.forbiddenOption", { label: item.name }) : item.name}</SelectItem>
            })}
          </SelectContent>
        </Select>
        {provider?.allowsCustomModel && <Input aria-label={t("settings.subagents.exactIdAria")} value={draft.model ?? ""} onChange={event => setState(previous => editSubagentDefaults({ ...previous, draft }, { model: event.target.value }))} placeholder={t("settings.subagents.exactIdPlaceholder")} className="min-w-0 text-meta" style={{ gridColumn: "1 / -1" }} />}
      </fieldset>}
    />
    {!ready && <Note>{isProfileFenced(target) ? t("settings.subagents.fenced") : t("settings.subagents.notReady")}</Note>}
    {(defaults.isLoading || catalog.isLoading) && ready && <Note>{t("settings.subagents.loading")}</Note>}
    {(defaults.error || catalog.error) && <div role="alert" className="models-footer text-meta text-muted-foreground"><span className="min-w-0">{unavailableRuntime ? t("settings.subagents.unsupportedRuntime") : defaults.error?.message ?? catalog.error?.message}</span><Button type="button" size="sm" variant="outline" disabled={!ready || saving} onClick={() => { void defaults.refetch(); void catalog.refetch() }}>{t("common.retry")}</Button></div>}
    {limits && <Note>{limits}</Note>}
    {provider?.detail && <Note>{provider.detail}</Note>}
    {provider?.modelSource === "configured" && <Note>{t("settings.subagents.configured")}</Note>}
    {state.dirty && state.observed && state.observed.revision !== state.policy?.revision && state.conflict === undefined && <Note>{t("settings.subagents.changedElsewhereDraft")}</Note>}
    {state.conflict !== undefined && <div role="alert" className="models-footer text-meta text-muted-foreground"><span className="min-w-0">{t("settings.subagents.conflict")}</span><Button type="button" size="sm" variant="outline" disabled={!canSave} onClick={() => void submit(true)}>{t("settings.subagents.retrySave", { revision: String(state.conflict?.revision ?? 0) })}</Button></div>}
    {error && <Note tone="warning">{error}</Note>}
    <div className="models-footer models-footer-end">
      {state.dirty && <Button type="button" size="sm" variant="ghost" disabled={!ready || saving} onClick={reload}>{t("settings.subagents.reload")}</Button>}
      <Button type="button" size="sm" variant={state.dirty || !state.policy ? "default" : "outline"} disabled={!canSave || Boolean(state.policy && !state.dirty)} onClick={() => void submit()}>{saving ? t("settings.subagents.saving") : !state.policy && !state.dirty ? t("settings.subagents.importMac") : target?.kind === "server" ? t("settings.subagents.saveServer") : t("settings.subagents.saveProfile")}</Button>
    </div>
  </section>
}
