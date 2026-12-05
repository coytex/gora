"use client"

import { useState } from "react"
import { Plus, Sparkles, X } from "../../../../icons/gora"
import { dataIdOf, type BindOp, type BindSuggestion, type LinkFinding } from "../../../../../shared/design-canvas/links"
import { BIND_KINDS, type Bind, type Board, type CanvasNode } from "../../../../../shared/design-canvas/model"
import { canonicalEndpointRef } from "../../../../../shared/design"
import { useT } from "../../../../lib/i18n"
import { Select, type SelectOption } from "./fields"
import { inputClass } from "./links-panel"

/** A request the picker offers: the structure's endpoints (in code or in the server plan) and the ones only a screen has bound as planned. */
export interface EndpointOption { key: string; label: string; inCode: boolean; inPlan: boolean; boundPlanned?: boolean }

export interface DataPanelProps {
  node: CanvasNode | null
  boards: readonly Board[]
  endpoints: readonly EndpointOption[]
  suggestions: readonly BindSuggestion[]
  findings: readonly LinkFinding[]
  canEdit: boolean
  /** Applies one operation (the editor commits the board); returns an error text or null. */
  onOp: (op: BindOp) => string | null
  bind: Bind | null
  /** The board that holds the node (the states offered are the other boards). */
  boardId: string | null
}

const NEW = "__new__"
const needsRequest = (k: Bind["kind"]) => k === "list" || k === "value" || k === "call" || k === "form"

/** The binding of the selected element to the server: list, value, form, field, button; the request from the structure's list or a new planned one. */
export function DataPanel(p: DataPanelProps) {
  const t = useT()
  const [draft, setDraft] = useState("")
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set())
  const [error, setError] = useState<string | null>(null)
  if (!p.node) return null
  const node = p.node
  const bind = p.bind
  const run = (op: BindOp) => setError(p.onOp(op))
  const write = (next: Bind) => run({ op: "set", node: node.id, bind: { ...next, by: next.by === "suggest" || !next.by ? "owner" : next.by } })
  const patch = (extra: Partial<Bind>) => { if (bind) write({ ...bind, ...extra }) }
  const mine = p.suggestions.filter((s) => s.node === node.id && !hidden.has(`${s.node}:${s.bind.kind}`))
  const inCode = p.endpoints.filter((e) => e.inCode)
  const inPlan = p.endpoints.filter((e) => !e.inCode && (e.inPlan || e.boundPlanned))
  const known = (key: string | undefined) => !!key && p.endpoints.some((e) => e.key === key)
  const states = bind?.states ?? {}
  const otherBoards = p.boards.filter((b) => b.header.id !== p.boardId)
  const kindLabel = (k: string) => t(`structure.designCanvasLinks.bind.${k}`)
  const draftKey = draft.trim() ? canonicalEndpointRef(draft.trim().startsWith("endpoint:") ? draft.trim() : `endpoint:${draft.trim()}`) : null
  const pickEndpoint = (key: string) => {
    if (!bind) return
    if (key === NEW) { setDraft(""); patch({ endpoint: undefined, planned: undefined }); return }
    const opt = p.endpoints.find((x) => x.key === key)
    // a request that only a screen has bound, or that stands in the server plan without code, is stored as planned
    patch({ endpoint: key || undefined, planned: key && opt && !opt.inCode ? true : undefined, ...(key && (bind.kind === "list" || bind.kind === "value") ? { data: dataIdOf(key, node.name) } : {}) })
  }
  const endpointOptions: SelectOption[] = [
    { value: "", label: t("structure.designCanvasLinks.bind.requestNone") },
    ...(bind?.endpoint && !known(bind.endpoint) ? [{ value: bind.endpoint, label: `${bind.endpoint.replace(/^endpoint:/, "")}${bind.planned ? ` · ${t("structure.designCanvasLinks.bind.planned")}` : ""}` }] : []),
    ...inCode.map((e) => ({ value: e.key, label: e.label, group: t("structure.designCanvasLinks.bind.inCode") })),
    ...inPlan.map((e) => ({ value: e.key, label: e.label, group: t("structure.designCanvasLinks.bind.inPlan") })),
    { value: NEW, label: t("structure.designCanvasLinks.bind.newRequest") },
  ]
  return (
    <section className="flex min-w-0 flex-col gap-1.5 border-t border-border pt-2" data-testid="data-panel">
      <h3 className="min-w-0 truncate text-meta font-medium text-foreground">{t("structure.designCanvasLinks.data")}</h3>
      {mine.map((s) => (
        <div key={`${s.node}:${s.bind.kind}`} className="flex min-w-0 flex-col gap-1 rounded-md border border-dashed border-[#0a4dff]/60 p-1.5 dark:border-[#7b95ff]/60" data-testid="bind-suggestion">
          <p className="flex min-w-0 items-center gap-1 text-meta text-foreground"><Sparkles className="h-3 w-3 flex-shrink-0 text-[#0a4dff] dark:text-[#7b95ff]" aria-hidden />{kindLabel(s.bind.kind)}{s.bind.endpoint ? <span className="min-w-0 truncate text-muted-foreground">{s.bind.endpoint.replace(/^endpoint:/, "")}</span> : null}</p>
          <p className="text-meta text-muted-foreground">{s.reason}</p>
          {p.canEdit ? (
            <div className="flex gap-1">
              <button type="button" className="h-6 flex-1 rounded bg-foreground/[0.08] px-2 text-meta text-foreground hover:bg-foreground/[0.14]" onClick={() => run({ op: "apply", node: node.id, suggestion: s, by: "owner" })} data-testid="bind-apply">{t("structure.designCanvasLinks.bind.apply")}</button>
              <button type="button" className="flex h-6 w-6 items-center justify-center rounded text-muted-foreground hover:bg-foreground/[0.08]" onClick={() => setHidden((h) => new Set([...h, `${s.node}:${s.bind.kind}`]))} title={t("structure.designCanvasLinks.bind.dismiss")} aria-label={t("structure.designCanvasLinks.bind.dismiss")}><X className="h-3 w-3" /></button>
            </div>
          ) : null}
        </div>
      ))}
      <Select
        value={bind?.kind ?? ""}
        options={[{ value: "", label: t("structure.designCanvasLinks.bind.none") }, ...BIND_KINDS.filter((k) => k !== "route").map((k) => ({ value: k as string, label: kindLabel(k) }))]}
        disabled={!p.canEdit}
        label={t("structure.designCanvasLinks.data")}
        testId="bind-kind"
        onChange={(v) => (v ? write({ ...(bind ?? {}), kind: v as Bind["kind"] } as Bind) : run({ op: "clear", node: node.id }))}
      />
      {bind && needsRequest(bind.kind) ? (
        <div className="flex min-w-0 flex-col gap-1">
          <Select value={bind.endpoint ?? ""} options={endpointOptions} disabled={!p.canEdit} label={t("structure.designCanvasLinks.bind.request")} testId="bind-endpoint" onChange={pickEndpoint} />
          {!bind.endpoint ? (
            <div className="flex min-w-0 items-center gap-1">
              <input className={inputClass} value={draft} disabled={!p.canEdit} placeholder={t("structure.designCanvasLinks.bind.newPlaceholder")} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && draftKey) { patch({ endpoint: draftKey, planned: true }); setDraft("") } }} data-testid="bind-new-input" />
              <button type="button" className="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-foreground/[0.08] hover:text-foreground disabled:opacity-40" disabled={!p.canEdit || !draftKey} onClick={() => { patch({ endpoint: draftKey!, planned: true }); setDraft("") }} title={t("structure.designCanvasLinks.bind.create")} aria-label={t("structure.designCanvasLinks.bind.create")} data-testid="bind-new"><Plus className="h-3.5 w-3.5" /></button>
            </div>
          ) : null}
          {bind.endpoint && bind.planned ? <p className="truncate text-meta text-muted-foreground" title={t("structure.designCanvasLinks.bind.plannedNote")} data-testid="bind-planned">{t("structure.designCanvasLinks.bind.planned")}</p> : null}
        </div>
      ) : null}
      
      {bind?.kind === "value" ? (
        <div className="grid grid-cols-2 gap-1">
          <input className={inputClass} value={bind.path ?? ""} disabled={!p.canEdit} placeholder={t("structure.designCanvasLinks.bind.path")} onChange={(e) => patch({ path: e.target.value || undefined })} data-testid="bind-path" />
          <Select value={bind.as ?? "text"} options={(["text", "src", "visible", "state"] as const).map((a) => ({ value: a, label: t(`structure.designCanvasLinks.bind.as.${a}`) }))} disabled={!p.canEdit} label={t("structure.designCanvasLinks.bind.asLabel")} onChange={(v) => patch({ as: v })} />
        </div>
      ) : null}
      {bind?.kind === "form" ? <input className={inputClass} value={bind.form ?? ""} disabled={!p.canEdit} placeholder={t("structure.designCanvasLinks.bind.formName")} onChange={(e) => patch({ form: e.target.value || undefined })} data-testid="bind-form" /> : null}
      {bind?.kind === "field" ? <input className={inputClass} value={bind.field ?? ""} disabled={!p.canEdit} placeholder={t("structure.designCanvasLinks.bind.fieldName")} onChange={(e) => patch({ field: e.target.value || undefined })} data-testid="bind-field" /> : null}
      {bind?.kind === "call" ? (
        <Select value={bind.on ?? "click"} options={(["click", "submit"] as const).map((o) => ({ value: o, label: t(`structure.designCanvasLinks.bind.trigger.${o}`) }))} disabled={!p.canEdit} label={t("structure.designCanvasLinks.bind.triggerLabel")} onChange={(v) => patch({ on: v })} />
      ) : null}
      {bind && (bind.kind === "list" || bind.kind === "value") ? (
        <div className="flex flex-col gap-1" data-testid="bind-states">
          <p className="text-meta text-muted-foreground">{t("structure.designCanvasLinks.bind.states")}</p>
          {(["loading", "empty", "error"] as const).map((st) => (
            <label key={st} className="flex min-w-0 items-center gap-1 text-meta text-muted-foreground">
              <span className="w-16 flex-shrink-0 truncate">{t(`structure.designCanvasLinks.bind.state.${st}`)}</span>
              <Select value={states[st] ?? ""} options={[{ value: "", label: t("structure.designCanvasLinks.bind.stateNone") }, ...otherBoards.map((b) => ({ value: b.header.id, label: b.header.name }))]} disabled={!p.canEdit} label={t(`structure.designCanvasLinks.bind.state.${st}`)} testId={`bind-state-${st}`} onChange={(v) => patch({ states: { ...states, [st]: v || undefined } })} />
            </label>
          ))}
        </div>
      ) : null}
      {bind?.by ? <p className="text-meta text-muted-foreground">{t(`structure.designCanvasLinks.bind.by.${bind.by}`)}</p> : null}
      {p.findings.map((f, i) => <p key={`${f.id}${i}`} className="text-meta leading-snug text-[#b4540a] dark:text-[#f0a35e]" data-testid="bind-finding">{t(`structure.designCanvasLinks.finding.${f.id.replace(/[.-]/g, "_")}`, { name: String(f.args?.name ?? ""), endpoint: String(f.args?.endpoint ?? ""), board: String(f.args?.board ?? "") })}</p>)}
      {error ? <p className="text-meta text-[#e5484d]" role="alert">{error}</p> : null}
    </section>
  )
}
