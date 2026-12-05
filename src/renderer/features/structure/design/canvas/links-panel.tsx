"use client"

import { useState } from "react"
import { ArrowLeft, Target, Plus, Trash2, X } from "../../../../icons/gora"
import { LINK_DOS, LINK_TRIGGERS, type LinkDo, type LinkFinding, type LinkOp, type LinkRef, type LinkSpec, type LinkTrigger, TARGET_DOS } from "../../../../../shared/design-canvas/links"
import type { Board, CanvasNode } from "../../../../../shared/design-canvas/model"
import { useT } from "../../../../lib/i18n"
import { cn } from "../../../../lib/utils"
import { Select } from "./fields"
import { TriggerGlyph } from "./links-overlay"

export const inputClass = "h-6 w-full min-w-0 rounded bg-foreground/[0.06] px-1.5 text-meta text-foreground outline-none placeholder:text-muted-foreground focus:ring-1 focus:ring-ring disabled:opacity-50"
const smallBtn = "flex h-6 w-6 flex-shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-foreground/[0.08] hover:text-foreground disabled:opacity-40"
const MOTIONS = ["DISSOLVE", "SMART_ANIMATE", "MOVE_IN", "MOVE_OUT", "PUSH", "SLIDE_IN", "SLIDE_OUT"] as const
/** The do's a person picks from (set and cond come from Figma and are kept as they are). */
const PICKABLE: readonly LinkDo[] = LINK_DOS.filter((d) => d !== "set" && d !== "cond")

export interface LinksPanelProps {
  node: CanvasNode | null
  boards: readonly Board[]
  links: readonly LinkRef[]
  findings: readonly LinkFinding[]
  selectedLink: string | null
  onSelectLink: (id: string | null) => void
  canEdit: boolean
  /** Applies one operation (the editor commits the board); returns an error text or null. */
  onOp: (op: LinkOp) => string | null
  /** Starts the pick of a target board on the canvas; `then` gets the board id. */
  onPick: (then: (boardId: string) => void) => void
  picking: boolean
  onCancelPick: () => void
}

/** The transitions of the selected element: trigger, action, target, motion, one row each. */
export function LinksPanel(p: LinksPanelProps) {
  const t = useT()
  const [error, setError] = useState<string | null>(null)
  const run = (op: LinkOp) => setError(p.onOp(op))
  if (!p.node) return <p className="text-meta text-muted-foreground">{t("structure.designCanvasLinks.none")}</p>
  const node = p.node
  const set = (l: LinkRef, spec: Partial<LinkSpec>) => run({ op: "set", link: l.id, spec })
  const targets = p.boards.map((b) => ({ id: b.header.id, name: b.header.name, dev: b.header.dev }))
  const ownLinks = p.links.filter((l) => l.node === node.id)
  return (
    <section className="flex min-w-0 flex-col gap-1.5 border-t border-border pt-2 first:border-t-0 first:pt-0" data-testid="links-panel">
      <div className="flex min-w-0 items-center gap-1">
        <h3 className="min-w-0 flex-1 truncate text-meta font-medium text-foreground" title={node.name}>{t("structure.designCanvasLinks.transitions")}</h3>
        {p.canEdit ? (
          <>
            <button type="button" className={smallBtn} onClick={() => p.onPick((to) => run({ op: "add", node: node.id, spec: { on: "click", do: "go", to } }))} title={t("structure.designCanvasLinks.add")} aria-label={t("structure.designCanvasLinks.add")} data-testid="links-add"><Plus className="h-3.5 w-3.5" /></button>
            <button type="button" className={smallBtn} onClick={() => run({ op: "add", node: node.id, spec: { on: "click", do: "back" } })} title={t("structure.designCanvasLinks.addBack")} aria-label={t("structure.designCanvasLinks.addBack")} data-testid="links-add-back"><ArrowLeft className="h-3.5 w-3.5" /></button>
          </>
        ) : null}
      </div>
      {p.picking ? (
        <div className="flex items-center gap-1 rounded bg-[#0a4dff]/10 px-1.5 py-1 text-meta text-foreground" data-testid="links-picking">
          <Target className="h-3 w-3 flex-shrink-0" aria-hidden />
          <span className="min-w-0 flex-1">{t("structure.designCanvasLinks.pick")}</span>
          <button type="button" className={smallBtn} onClick={p.onCancelPick} title={t("structure.designCanvasLinks.pickCancel")} aria-label={t("structure.designCanvasLinks.pickCancel")}><X className="h-3 w-3" /></button>
        </div>
      ) : null}
      {ownLinks.length === 0 && !p.picking ? <p className="text-meta text-muted-foreground">{t("structure.designCanvasLinks.noLinks")}</p> : null}
      {ownLinks.map((l) => {
        const editable = p.canEdit && PICKABLE.includes(l.do)
        const dangling = l.dangling
        return (
          <div key={l.id} className={cn("flex min-w-0 flex-col gap-1 rounded-md border p-1.5", l.id === p.selectedLink ? "border-[#0a4dff] dark:border-[#7b95ff]" : dangling ? "border-[#e5484d]/70" : "border-border")} onClick={() => p.onSelectLink(l.id === p.selectedLink ? null : l.id)} data-testid="link-row" data-link={l.id}>
            <div className="flex min-w-0 items-center gap-1">
              <TriggerGlyph on={l.on} className="h-3 w-3 flex-shrink-0 text-muted-foreground" />
              <Select value={l.on} options={LINK_TRIGGERS.map((x) => ({ value: x, label: t(`structure.designCanvasLinks.on.${x}`) }))} disabled={!editable} label={t("structure.designCanvasLinks.trigger")} testId="link-on" onChange={(v) => set(l, { on: v })} />
              {p.canEdit ? <button type="button" className={smallBtn} onClick={(e) => { e.stopPropagation(); run({ op: "remove", link: l.id }) }} title={t("structure.designCanvasLinks.remove")} aria-label={t("structure.designCanvasLinks.remove")} data-testid="link-remove"><Trash2 className="h-3 w-3" /></button> : null}
            </div>
            <Select
              value={l.do}
              options={(PICKABLE.includes(l.do) ? PICKABLE : [...PICKABLE, l.do]).map((x) => ({ value: x, label: t(`structure.designCanvasLinks.do.${x}`) }))}
              disabled={!editable}
              label={t("structure.designCanvasLinks.action")}
              testId="link-do"
              onChange={(d) => {
                if (TARGET_DOS.includes(d) && d !== "scroll" && !l.toBoard) p.onPick((to) => run({ op: "set", link: l.id, spec: { do: d, to } }))
                else set(l, { do: d, ...(d === "url" && !l.url ? { url: "https://" } : {}) })
              }}
            />
            {l.do === "go" || l.do === "replace" || l.do === "overlay" ? (
              <div className="flex min-w-0 items-center gap-1">
                <Select value={l.toBoard ?? ""} options={[...(l.toBoard ? [] : [{ value: "", label: t(dangling ? "structure.designCanvasLinks.missing" : "structure.designCanvasLinks.nowhere") }]), ...targets.map((b) => ({ value: b.id, label: `${b.name}${b.dev ? ` · ${b.dev.replace(/^[a-z]+/, "")}` : ""}` }))]} disabled={!editable} label={t("structure.designCanvasLinks.target")} testId="link-to" onChange={(v) => set(l, { to: v })} />
                {editable ? <button type="button" className={smallBtn} onClick={(e) => { e.stopPropagation(); p.onPick((to) => set(l, { to })) }} title={t("structure.designCanvasLinks.pickTarget")} aria-label={t("structure.designCanvasLinks.pickTarget")} data-testid="link-pick"><Target className="h-3 w-3" /></button> : null}
              </div>
            ) : null}
            {l.do === "scroll" ? <p className="truncate text-meta text-muted-foreground">{t("structure.designCanvasLinks.do.scroll")}: {l.to}</p> : null}
            {l.do === "url" ? <input className={inputClass} value={l.url ?? ""} disabled={!editable} placeholder={t("structure.designCanvasLinks.urlPlaceholder")} onClick={(e) => e.stopPropagation()} onChange={(e) => set(l, { url: e.target.value })} data-testid="link-url" /> : null}
            {l.on === "after" ? <label className="flex items-center gap-1 text-meta text-muted-foreground" onClick={(e) => e.stopPropagation()}><input className={inputClass} inputMode="numeric" value={l.ms ?? 0} disabled={!editable} onChange={(e) => set(l, { ms: Math.max(0, Number(e.target.value.replace(/\D/g, "")) || 0) })} data-testid="link-ms" />{t("structure.designCanvasLinks.ms")}</label> : null}
            {l.on === "key" ? <input className={inputClass} value={l.key ?? ""} disabled={!editable} placeholder={t("structure.designCanvasLinks.key")} onClick={(e) => e.stopPropagation()} onChange={(e) => set(l, { key: e.target.value })} data-testid="link-key" /> : null}
            {l.do === "go" || l.do === "replace" || l.do === "overlay" ? (
              <Select value={l.tr ?? ""} options={[{ value: "", label: t("structure.designCanvasLinks.motion.none") }, ...MOTIONS.map((m) => ({ value: m, label: t(`structure.designCanvasLinks.motion.${m}`) }))]} disabled={!editable} label={t("structure.designCanvasLinks.motionLabel")} testId="link-tr" onChange={(v) => set(l, { tr: v || undefined, trMs: v ? l.trMs ?? 300 : undefined })} />
            ) : null}
            {!PICKABLE.includes(l.do) ? <p className="text-meta text-muted-foreground">{t("structure.designCanvasLinks.keptAsIs")}</p> : null}
          </div>
        )
      })}
      {p.findings.map((f, i) => <p key={`${f.id}${i}`} className="text-meta leading-snug text-[#b4540a] dark:text-[#f0a35e]" data-testid="link-finding">{t(`structure.designCanvasLinks.finding.${f.id.replace(/[.-]/g, "_")}`, { name: String(f.args?.name ?? ""), endpoint: String(f.args?.endpoint ?? ""), board: String(f.args?.board ?? "") })}</p>)}
      {error ? <p className="text-meta text-[#e5484d]" role="alert" data-testid="links-error">{error}</p> : null}
    </section>
  )
}
