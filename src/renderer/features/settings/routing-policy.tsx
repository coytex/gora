import { useEffect, useMemo, useRef, useState } from "react"
import { Button } from "../../components/ui/button"
import { Checkbox } from "../../components/ui/checkbox"
import { SegmentedControl } from "../../components/ui/segmented-control"
import { Select, SelectContent, SelectItem, SelectTrigger } from "../../components/ui/select"
import { Switch } from "../../components/ui/switch"
import { ChevronDown, ChevronUp, Plus, X } from "../../icons/gora"
import { isProfileFenced, useRuntimeTarget } from "../../lib/runtime-target"
import { trpc } from "../../lib/trpc"
import { useT } from "../../lib/i18n"
import { cn } from "../../lib/utils"
import type { AgentRef, CeilingEffort, OnLimit } from "../../../shared/subagent-routing"
import type { ModelTier } from "../../../shared/model-profiles"
import type { SubagentCatalog } from "../../../shared/subagent-selection"
import { ModelRow, Note } from "./models/model-row"
import { SettingsInfo } from "./settings-layout"
import { IconAction } from "../../components/ui/icon-action"
import { useSettingsFormDirty } from "./settings-editing"
import {
  addableKinds, addPreference, draftFromStored, draftsEqual, EMPTY_DRAFT, isCovered, isMarked, movePreference, patchFromDraft, refKey, removePreference, setStrict, toggleMark,
  type RoutingDraft,
} from "./routing-policy-state"

/** A visible square box: a hairline border that holds on a dark card, the accent fill when ticked. */
const BOX = "rounded-[4px] border-foreground/40"
const TIERS: Array<ModelTier | "none"> = ["none", "standard", "light"]
const EFFORTS: Array<CeilingEffort | "none"> = ["none", "low", "medium", "high", "xhigh", "max"]
const LIMIT_MODES: Array<{ value: OnLimit; key: "next" | "ask" | "refuse" }> = [
  { value: "next-priority", key: "next" }, { value: "ask", key: "ask" }, { value: "refuse", key: "refuse" },
]

/** `provider` or `provider/model`, one string for a Select value. */
const optionValue = (ref: AgentRef) => `${ref.provider}\u0000${ref.model ?? ""}`
const fromOptionValue = (value: string): AgentRef => {
  const [provider = "", model = ""] = value.split("\u0000")
  return model ? { provider, model } : { provider }
}

/**
 * Settings → Модели (global) and the project's own page: which engines the agent may pick for helpers and tasks, what to prefer for a
 * kind of work, the ceiling (strongest model, deepest effort) and what happens at a usage limit. Saved to the server as one revision-checked write.
 */
export function SubagentRouting({ projectId }: { projectId?: string }) {
  const t = useT()
  const { target } = useRuntimeTarget()
  const ready = Boolean(target) && !isProfileFenced(target) && (target?.kind !== "server" || target.status === "connected")
  const scope = projectId ? "project" : "global"
  const policy = trpc.subagents.routingPolicy.useQuery({ projectId }, { enabled: ready, retry: false })
  const catalog = trpc.subagents.catalog.useQuery(undefined, { enabled: ready, retry: false, staleTime: 30_000 })
  const save = trpc.subagents.saveRoutingPolicy.useMutation()
  const utils = trpc.useUtils()
  const stored = scope === "project" ? policy.data?.project : policy.data?.global
  const revision = (scope === "project" ? policy.data?.project?.revision : policy.data?.global.revision) ?? 0
  const saved = useMemo(() => draftFromStored(stored, scope), [stored, scope])
  const [draft, setDraft] = useState<RoutingDraft>(EMPTY_DRAFT)
  const [loadedRevision, setLoadedRevision] = useState<number | null>(null)
  const [conflict, setConflict] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const dirty = loadedRevision !== null && !draftsEqual(draft, saved)
  useEffect(() => {
    // Take the stored rules in when they first arrive or change under a clean form; a form with edits keeps them.
    if (!policy.isSuccess) return
    if (loadedRevision === null || (!dirty && loadedRevision !== revision)) { setDraft(saved); setLoadedRevision(revision) }
  }, [policy.isSuccess, saved, revision, loadedRevision, dirty])
  useSettingsFormDirty(`subagent-routing:${projectId ?? "global"}`, dirty || saving)

  const providers = (catalog.data as SubagentCatalog | undefined)?.providers.filter(entry => entry.codingSubagentSupported) ?? []
  const edit = (patch: Partial<RoutingDraft>) => setDraft(previous => ({ ...previous, ...patch }))
  const disabled = !ready || !policy.isSuccess || saving || (scope === "project" && !draft.enabled)

  const submit = async () => {
    setError(null)
    setSaving(true)
    try {
      const result = await save.mutateAsync({
        scope: projectId ? { kind: "project", projectId } : { kind: "global" },
        expectedRevision: revision,
        policy: patchFromDraft(draft, scope),
      })
      if (!mounted.current) return
      if (!result.ok) { setConflict(true); return }
      setConflict(false)
      setLoadedRevision(null)
      await utils.subagents.routingPolicy.invalidate()
    } catch (cause) {
      if (mounted.current) setError(cause instanceof Error ? cause.message : String(cause))
    } finally { if (mounted.current) setSaving(false) }
  }
  const reload = async () => { setConflict(false); setLoadedRevision(null); await policy.refetch() }

  const engineOptions = providers.flatMap(entry => [
    { value: optionValue({ provider: entry.id }), label: t("settings.routing.priorities.anyOfProvider", { provider: entry.label }) },
    ...entry.models.map(model => ({ value: optionValue({ provider: entry.id, model: model.id }), label: `${entry.label} · ${model.name}` })),
  ])
  const labelOf = (ref: AgentRef) => {
    const entry = providers.find(item => item.id === ref.provider)
    if (!ref.model) return t("settings.routing.priorities.anyOfProvider", { provider: entry?.label ?? ref.provider })
    return `${entry?.label ?? ref.provider} · ${entry?.models.find(model => model.id === ref.model)?.name ?? ref.model}`
  }
  // One fixed meaning for the owner: a ticked engine may be used. Under the hood the stored rule is either a list of
  // forbidden engines (a tick is the absence of a mark) or a list of allowed ones (a tick is a mark).
  const forbidMode = draft.mode === "forbid"
  const markLabel = t("settings.routing.engines.markAllow")
  const coveredLabel = draft.mode === "forbid" ? t("settings.routing.engines.covered") : t("settings.routing.engines.coveredAllow")

  const sub = (title: string, info: string) => <div className="models-sub"><span>{title}</span><SettingsInfo text={info} /></div>
  const taskKinds = (kind: string) => t(`settings.routing.kinds.${kind}`)
  return <section className="settings-group models-group" aria-label={t("settings.routing.title")} data-routing-scope={scope}>
    <ModelRow title label={t("settings.routing.title")} info={t("settings.routing.description")}
      end={scope === "project" ? <Switch aria-label={t("settings.routing.project.toggle")} checked={draft.enabled} disabled={!ready || !policy.isSuccess || saving} onCheckedChange={enabled => edit({ enabled })} /> : undefined} />
    {scope === "project" && <Note>{t("settings.routing.project.toggle")} · {t("settings.routing.project.hint")}</Note>}

    <fieldset disabled={disabled} className="m-0 min-w-0 border-0 p-0">
      {sub(t("settings.routing.engines.title"), t("settings.routing.engines.tierHint"))}
      <div className="px-4 pb-3">
        {providers.length === 0 && <p className="text-meta text-muted-foreground">{t("settings.routing.engines.empty")}</p>}
        <ul className="models-engines">
          {providers.map(entry => {
            const providerRef: AgentRef = { provider: entry.id }
            const providerMarked = isMarked(draft.marks, providerRef)
            return <li key={entry.id} className="min-w-0">
              <label className="models-engine" title={entry.label}>
                <Checkbox className={BOX} checked={forbidMode ? !providerMarked : providerMarked} onCheckedChange={() => edit({ marks: toggleMark(draft.marks, providerRef) })} aria-label={`${entry.label}: ${markLabel}`} />
                <span className="font-medium">{entry.label}</span>
                {entry.limited && !entry.limited.advisory && <span className="models-dim text-warning">{t("settings.routing.engines.limited")}</span>}
              </label>
              {entry.models.map(model => {
                const ref: AgentRef = { provider: entry.id, model: model.id }
                const covered = isCovered(draft.marks, ref)
                return <label key={refKey(ref)} className={cn("models-engine models-engine-model", covered && "text-muted-foreground")} title={covered ? coveredLabel : model.name}>
                  <Checkbox className={BOX} checked={forbidMode ? !(covered || isMarked(draft.marks, ref)) : (covered || isMarked(draft.marks, ref))} disabled={covered} onCheckedChange={() => edit({ marks: toggleMark(draft.marks, ref) })} aria-label={`${model.name}: ${markLabel}`} />
                  <span>{model.name}</span>
                  {model.profile && <span className="models-dim">{t(`settings.routing.engines.tier.${model.profile.tier}`)}</span>}
                  {model.limited && !model.limited.advisory && <span className="models-dim text-warning">{t("settings.routing.engines.limited")}</span>}
                </label>
              })}
            </li>
          })}
        </ul>
      </div>

      {sub(t("settings.routing.priorities.title"), t("settings.routing.priorities.description"))}
      <div className="flex min-w-0 flex-col gap-2 px-4 pb-3">
        {draft.priorities.length === 0 && <p className="text-meta text-muted-foreground">{t("settings.routing.priorities.empty")}</p>}
        {draft.priorities.map(entry => <div key={entry.taskKind} className="models-prio">
          <div className="models-prio-head">
            <span>{taskKinds(entry.taskKind)}</span>
            <label className="flex items-center gap-2 text-meta font-normal text-muted-foreground">
              <Checkbox checked={entry.strict === true} onCheckedChange={value => edit({ priorities: setStrict(draft.priorities, entry.taskKind, value === true) })} aria-label={`${taskKinds(entry.taskKind)}: ${t("settings.routing.priorities.strict")}`} />
              {t("settings.routing.priorities.strict")}
            </label>
          </div>
          <ol className="m-0 min-w-0 list-none p-0">
            {entry.prefer.map((ref, index) => <li key={refKey(ref)} className="models-prio-item">
              <span className="w-4 shrink-0 text-right tabular-nums text-muted-foreground">{index + 1}</span>
              <span className="models-prio-label" title={labelOf(ref)}>{labelOf(ref)}</span>
              <IconAction size="sm" label={t("settings.routing.priorities.up")} disabled={index === 0} onClick={() => edit({ priorities: movePreference(draft.priorities, entry.taskKind, index, -1) })}><ChevronUp aria-hidden="true" className="h-3.5 w-3.5" /></IconAction>
              <IconAction size="sm" label={t("settings.routing.priorities.down")} disabled={index === entry.prefer.length - 1} onClick={() => edit({ priorities: movePreference(draft.priorities, entry.taskKind, index, 1) })}><ChevronDown aria-hidden="true" className="h-3.5 w-3.5" /></IconAction>
              <IconAction size="sm" danger label={t("settings.routing.priorities.remove")} onClick={() => edit({ priorities: removePreference(draft.priorities, entry.taskKind, index) })}><X aria-hidden="true" className="h-3.5 w-3.5" /></IconAction>
            </li>)}
          </ol>
          <div className="models-prio-add">
            <Select value="" onValueChange={value => edit({ priorities: addPreference(draft.priorities, entry.taskKind, fromOptionValue(value)) })}>
              <SelectTrigger aria-label={`${taskKinds(entry.taskKind)}: ${t("settings.routing.priorities.addEngine")}`} className="w-auto max-w-full px-2"><span className="flex items-center gap-1 text-meta"><Plus aria-hidden="true" className="h-3.5 w-3.5" />{t("settings.routing.priorities.addEngine")}</span></SelectTrigger>
              <SelectContent>{engineOptions.map(option => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}</SelectContent>
            </Select>
          </div>
        </div>)}
        {addableKinds(draft.priorities).length > 0 && <div>
          <Select value="" onValueChange={kind => edit({ priorities: [...draft.priorities, { taskKind: kind, prefer: [] }] })}>
            <SelectTrigger aria-label={t("settings.routing.priorities.addKind")} className="w-auto max-w-full px-2"><span className="flex items-center gap-1 text-meta"><Plus aria-hidden="true" className="h-3.5 w-3.5" />{t("settings.routing.priorities.addKind")}</span></SelectTrigger>
            <SelectContent>{addableKinds(draft.priorities).map(kind => <SelectItem key={kind} value={kind}>{taskKinds(kind)}</SelectItem>)}</SelectContent>
          </Select>
        </div>}
      </div>

      {sub(t("settings.routing.ceiling.title"), t("settings.routing.ceiling.description"))}
      <div className="models-row">
        <div className="models-row-head">
          <span className="settings-row-label">{t("settings.routing.ceiling.tier")}</span>
          <Select value={draft.maxTier} onValueChange={value => edit({ maxTier: value as ModelTier | "none" })}>
            <SelectTrigger aria-label={t("settings.routing.ceiling.tier")} className="w-[200px] px-2"><span className="truncate text-meta">{t(`settings.routing.ceiling.tierOptions.${draft.maxTier}`)}</span></SelectTrigger>
            <SelectContent>{TIERS.map(tier => <SelectItem key={tier} value={tier}>{t(`settings.routing.ceiling.tierOptions.${tier}`)}</SelectItem>)}</SelectContent>
          </Select>
        </div>
      </div>
      <div className="models-row">
        <div className="models-row-head">
          <span className="settings-row-label">{t("settings.routing.ceiling.effort")}</span>
          <Select value={draft.maxEffort} onValueChange={value => edit({ maxEffort: value as CeilingEffort | "none" })}>
            <SelectTrigger aria-label={t("settings.routing.ceiling.effort")} className="w-[200px] px-2"><span className="truncate text-meta">{t(`settings.routing.ceiling.effortOptions.${draft.maxEffort}`)}</span></SelectTrigger>
            <SelectContent>{EFFORTS.map(effort => <SelectItem key={effort} value={effort}>{t(`settings.routing.ceiling.effortOptions.${effort}`)}</SelectItem>)}</SelectContent>
          </Select>
        </div>
      </div>

      <ModelRow label={t("settings.routing.onLimit.title")}
        controls={<SegmentedControl<OnLimit> size="sm" fullWidth aria-label={t("settings.routing.onLimit.title")} value={draft.onLimit} onChange={onLimit => edit({ onLimit })}
          options={LIMIT_MODES.map(mode => ({ value: mode.value, label: t(`settings.routing.onLimit.${mode.key}`) }))} />} />
    </fieldset>

    {!ready && <Note>{t("settings.routing.notReady")}</Note>}
    {policy.isLoading && ready && <Note>{t("settings.routing.loading")}</Note>}
    {policy.error && <Note tone="warning">{policy.error.message}</Note>}
    {conflict && <div role="alert" className="models-footer text-meta text-muted-foreground"><span className="min-w-0">{t("settings.routing.conflict")}</span><Button type="button" size="sm" variant="outline" onClick={() => void reload()}>{t("settings.routing.reload")}</Button></div>}
    {error && <Note tone="warning">{error}</Note>}
    <div className="models-footer models-footer-end">
      {dirty && !saving && <Button type="button" size="sm" variant="ghost" onClick={() => setDraft(saved)}>{t("settings.routing.reload")}</Button>}
      <Button type="button" size="sm" variant={dirty ? "default" : "outline"} disabled={!ready || !policy.isSuccess || saving || !dirty} onClick={() => void submit()}>{saving ? t("settings.routing.saving") : t("settings.routing.save")}</Button>
    </div>
  </section>
}
