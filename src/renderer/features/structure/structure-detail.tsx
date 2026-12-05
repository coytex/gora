import { useMemo, useState, type ReactNode } from "react"
import { Check, ChevronDown, ChevronRight, Copy, Maximize2, X } from "../../icons/gora"
import { useT } from "../../lib/i18n"
import type { Field, StructureItemView } from "../../../shared/structure"
import { Button } from "../../components/ui/button"
import { DeviationChip } from "./status-chip"
import { itemTitle } from "./structure-card"
import { deviationOf, plainTitle } from "./structure-deviation"
import { FlowPanel } from "./structure-flow-panel"

function Section({ title, children, action, testId }: { title: string; children: ReactNode; action?: ReactNode; testId?: string }) {
  return (
    <section className="flex min-w-0 flex-col gap-1" data-testid="structure-detail-section" data-section={testId}>
      <div className="flex min-w-0 items-center gap-1">
        <h4 className="min-w-0 flex-1 text-meta font-medium text-muted-foreground" data-testid="structure-detail-heading">{title}</h4>
        {action}
      </div>
      {children}
    </section>
  )
}

/** A section that stays closed until the owner asks: the body is not rendered while closed. */
function Fold({ title, testId, children, count }: { title: string; testId: string; children: ReactNode; count?: number }) {
  const [open, setOpen] = useState(false)
  const Chevron = open ? ChevronDown : ChevronRight
  return (
    <section className="flex min-w-0 flex-col gap-1" data-testid="structure-detail-fold" data-section={testId} data-open={open}>
      <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} className="flex min-w-0 items-center gap-1 rounded-sm text-left text-meta font-medium text-muted-foreground hover:text-foreground" data-testid={`fold-${testId}`}>
        <Chevron className="h-3 w-3 flex-shrink-0" />
        <span className="min-w-0 flex-1 truncate">{title}</span>
        {count !== undefined ? <span className="flex-shrink-0 font-normal">{count}</span> : null}
      </button>
      {open ? children : null}
    </section>
  )
}

/** Fields as wrapping rows: name and type on one line, flags and reference as small chips below. */
function FieldsTable({ fields, withRef }: { fields: Field[]; withRef?: boolean }) {
  const t = useT()
  const chip = "rounded-sm bg-foreground/[0.06] px-1 text-meta text-muted-foreground"
  return (
    <ul className="flex min-w-0 flex-col rounded-md bg-foreground/[0.04]" data-testid="structure-fields">
      {fields.map((f) => {
        const flags = [
          f.primaryKey ? t("structure.detail.primaryKey") : null,
          f.unique ? t("structure.detail.unique") : null,
          f.optional ? t("structure.detail.optional") : null,
          f.nullable ? t("structure.detail.nullable") : null,
        ].filter((x): x is string => !!x)
        const ref = withRef ? f.ref : undefined
        return (
          <li key={f.name} className="flex min-w-0 flex-col gap-0.5 border-t border-hairline px-2 py-1 first:border-t-0">
            <div className="flex min-w-0 items-baseline gap-2">
              <span className="min-w-0 break-all font-mono text-meta text-foreground">{f.name}</span>
              <span className="ml-auto max-w-[60%] flex-shrink-0 break-all text-right font-mono text-meta text-muted-foreground">{f.type}</span>
            </div>
            {f.enum?.length ? <p className="break-words font-mono text-meta text-muted-foreground">{f.enum.join(" | ")}</p> : null}
            {flags.length || ref ? (
              <div className="flex min-w-0 flex-wrap gap-1">
                {flags.map((x) => <span key={x} className={chip}>{x}</span>)}
                {ref ? <span className={`${chip} break-all font-mono`}>→ {ref}</span> : null}
              </div>
            ) : null}
          </li>
        )
      })}
    </ul>
  )
}

function CopyButton({ text }: { text: string }) {
  const t = useT()
  const [done, setDone] = useState(false)
  return (
    <button
      type="button"
      title={done ? t("structure.detail.copied") : t("structure.detail.copy")}
      aria-label={t("structure.detail.copy")}
      className="flex h-5 w-5 flex-shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground"
      onClick={() => {
        void navigator.clipboard?.writeText(text).then(() => {
          setDone(true)
          setTimeout(() => setDone(false), 1200)
        }, () => undefined)
      }}
    >
      {done ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
    </button>
  )
}

const MAX_FIELD_CHIPS = 12
const MAX_PART_CHIPS = 6
const chipBase = "max-w-full truncate rounded-md px-2 py-0.5 text-meta"
const chipButton = `${chipBase} bg-foreground/[0.06] text-foreground hover:bg-foreground/[0.10]`
const chipQuiet = `${chipBase} bg-foreground/[0.04] text-muted-foreground`

/** The plain name of an item: its description when there is one, else its technical label. */
function plainName(item: StructureItemView): string {
  const tech = itemTitle(item)
  return plainTitle(item, `${tech.method ? `${tech.method} ` : ""}${tech.text}`)
}

/** A labelled row of chips inside a section: «читает», «меняет», «те же данные используют». */
function ChipRow({ label, testId, children }: { label: string; testId: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-wrap items-baseline gap-1.5" data-testid={testId}>
      <span className="flex-shrink-0 text-meta text-muted-foreground">{label}</span>
      {children}
    </div>
  )
}

export interface StructureDetailProps {
  item: StructureItemView
  /** All items of the view (unfiltered): the links are derived from the ones of kind link. */
  items: StructureItemView[]
  onSelect: (key: string) => void
  onClose: () => void
  /** Needed for the steps of an action; without it «Что делает» shows only the description. */
  projectId?: string
  /** Opens the wide diagram of the action's steps. */
  onExpandFlow?: (key: string) => void
  /** Names of the parts by resource key (`StructureView.resources`); a part with no entry is named by its key. */
  resources?: readonly { key: string; label: string }[]
  /** A click on a part chip: the tab narrows the views to that part. */
  onPickPart?: (label: string) => void
  /** «Поручить агенту изменить…»: sends the owner's words with the context of this place to the project chat. */
  onAssign?: (message: string) => Promise<void>
  /** «Описать шаги (ИИ)» for an action whose steps the scanner does not read. */
  onDescribeSteps?: (item: StructureItemView) => Promise<void>
}

/**
 * Side panel of the picked card. It answers three questions in plain words, always in this order: what it does
 * (steps), what data it touches (reads / changes, tables as chips), what it is connected with (parts). Only a
 * deviation is said about its state, with the reason. Where it lives in code is a quiet footer line, the field-level
 * details are folded for a developer, and the one primary action hands the place to an agent.
 */
export function StructureDetail({ item, items, onSelect, onClose, projectId, onExpandFlow, resources, onPickPart, onAssign, onDescribeSteps }: StructureDetailProps) {
  const t = useT()
  const d = item.details
  const tech = itemTitle(item)
  const techText = `${tech.method ? `${tech.method} ` : ""}${tech.text}`
  const plain = plainTitle(item, techText)
  const deviation = deviationOf(item)
  const diffs = item.diff.filter((x) => x.kind !== "extra_in_code")
  const extras = item.diff.filter((x) => x.kind === "extra_in_code")
  const isEndpoint = item.kind === "endpoint"
  const isTable = item.kind === "table"
  const hasTech = (isEndpoint && (!!d.middleware?.length || !!d.inputs?.length || !!d.outputs?.length)) || (isTable && (!!d.columns?.length || !!d.indexes?.length || !!d.relations?.length)) || (item.kind === "service" && !!(d.serviceKind || d.host)) || extras.length > 0

  const model = useMemo(() => {
    const byKey = new Map(items.map((i) => [i.key, i]))
    const labels = new Map((resources ?? []).map((r) => [r.key, r.label]))
    const partOf = (i: StructureItemView | undefined): string | null => (i?.resource ? (labels.get(i.resource) ?? i.resource) : null)
    const kindOf = (key: string) => byKey.get(key)?.kind ?? key.split(":")[0]
    const allLinks = items.filter((i) => i.kind === "link" && i.details.from && i.details.to)
    const mine = allLinks.filter((l) => l.details.from === item.key || l.details.to === item.key)
    const otherEnd = (l: StructureItemView) => (l.details.from === item.key ? l.details.to! : l.details.from!)
    // Tables it touches, split by what is done to them (a table can be both read and changed)
    const reads = new Set<string>()
    const writes = new Set<string>()
    const others = new Set<string>()
    for (const l of mine) {
      const key = otherEnd(l)
      if (kindOf(key) === "table" && !isTable) (l.details.relation === "reads" || l.details.relation === "references" ? reads : writes).add(key)
      else others.add(key)
    }
    // Parts that use it (for a table: the actions on it) or share its data (for an action: through its tables)
    const ownPart = partOf(item)
    const partCounts = new Map<string, number>()
    const bump = (key: string) => {
      const part = partOf(byKey.get(key))
      if (part && part !== ownPart) partCounts.set(part, (partCounts.get(part) ?? 0) + 1)
    }
    if (isEndpoint) {
      const tables = new Set([...reads, ...writes])
      for (const l of allLinks) {
        const from = l.details.from!
        const to = l.details.to!
        if (tables.has(to) && from !== item.key && kindOf(from) === "endpoint") bump(from)
        else if (tables.has(from) && to !== item.key && kindOf(to) === "endpoint") bump(to)
      }
    } else {
      for (const key of others) if (kindOf(key) === "endpoint") bump(key)
    }
    const parts = [...partCounts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([label]) => label)
    // For a table the actions are told as parts; only other tables, services and queues are listed one by one
    const direct = [...others].filter((key) => !(isTable && kindOf(key) === "endpoint") || partOf(byKey.get(key)) === null)
    return { byKey, ownPart, reads: [...reads], writes: [...writes], direct, parts }
  }, [item, items, resources, isEndpoint, isTable])

  const itemChip = (key: string) => {
    const other = model.byKey.get(key)
    return other ? (
      <button key={key} type="button" className={chipButton} title={itemTitle(other).text} onClick={() => onSelect(other.key)} data-testid="detail-item-chip" data-key={key}>{plainName(other)}</button>
    ) : (
      <span key={key} className={chipQuiet} title={t("structure.detail.dangling")} data-testid="detail-item-chip" data-key={key}>{key.replace(/^[a-z]+:/, "")}</span>
    )
  }
  const partChip = (label: string) =>
    onPickPart ? (
      <button key={label} type="button" className={chipButton} onClick={() => onPickPart(label)} data-testid="detail-part-chip">{label}</button>
    ) : (
      <span key={label} className={chipQuiet} data-testid="detail-part-chip">{label}</span>
    )

  const columns = d.columns ?? []
  const hasData = isTable ? columns.length > 0 : model.reads.length + model.writes.length > 0
  const hasLinks = !!model.ownPart || model.parts.length > 0 || model.direct.length > 0
  const code = item.evidence[0] ? `${item.evidence[0].file}:${item.evidence[0].line}` : null

  return (
    <aside className="flex min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-y-auto p-3" data-testid="structure-detail">
      <header className="flex min-w-0 flex-col gap-2">
        <div className="flex min-w-0 items-start gap-2">
          <div className="min-w-0 flex-1">
            <p className="break-words text-[15px] font-semibold leading-6 text-foreground" data-testid="detail-title">{plain}</p>
            <p className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-meta text-muted-foreground" data-testid="detail-meta">
              <span data-testid="detail-kind">{t(`structure.kind.${item.kind}`)}</span>
              {item.planned && item.planState ? (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="rounded-full bg-foreground/[0.06] px-2 leading-5 text-foreground" data-testid="detail-plan-state" data-state={item.planState}>{t(item.planState === "approved" ? "structure.plan.approvedMark" : "structure.plan.proposedMark")}</span>
                </>
              ) : null}
            </p>
          </div>
          <button type="button" aria-label={t("structure.detail.close")} title={t("structure.detail.close")} onClick={onClose} className="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
        {deviation && !(deviation === "planned" && item.planState && diffs.length === 0) ? (
          <div className="flex min-w-0 flex-col items-start gap-1.5" data-testid="detail-deviation">
            {/* a planned card already says «предложено» / «утверждено» in the line above: one status, not two */}
            {deviation === "planned" && item.planState ? null : <DeviationChip deviation={deviation} />}
            {diffs.length ? (
              <ul className="flex min-w-0 flex-col gap-1" aria-label={t("structure.panel.diffTitle")}>
                {diffs.map((x, i) => (
                  <li key={`${x.field}-${i}`} className="break-words text-meta text-foreground" data-testid="structure-diff-entry">
                    <span className="font-mono">{x.field}</span>: {t(x.kind === "missing_in_code" ? "structure.detail.missing" : "structure.detail.mismatch")}
                    {x.plan ? <span className="text-muted-foreground"> · {t("structure.detail.inPlan")}: {x.plan}</span> : null}
                    {x.code ? <span className="text-muted-foreground"> · {t("structure.detail.inCode")}: {x.code}</span> : null}
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}
        {onAssign ? <AssignAgent item={item} title={plain} tech={techText} part={model.ownPart} code={code} onAssign={onAssign} /> : null}
      </header>

      <Section
        title={t("structure.panel.what")}
        testId="what"
        action={
          isEndpoint && projectId && onExpandFlow ? (
            <button type="button" aria-label={t("structure.panel.openDiagram")} title={t("structure.panel.openDiagram")} className="flex h-5 w-5 flex-shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground" onClick={() => onExpandFlow(item.key)} data-testid="detail-open-diagram">
              <Maximize2 className="h-3 w-3" />
            </button>
          ) : null
        }
      >
        {isEndpoint && projectId ? (
          <FlowPanel projectId={projectId} item={item} variant="compact" onExpandFlow={onExpandFlow} onDescribeSteps={onDescribeSteps} />
        ) : (
          <p className={item.summary ? "break-words text-body text-foreground" : "text-meta text-muted-foreground"}>{item.summary || t("structure.panel.noWhat")}</p>
        )}
      </Section>

      <Section title={t(isTable ? "structure.panel.stores" : "structure.panel.data")} testId="data">
        {!hasData ? (
          <p className="text-meta text-muted-foreground" data-testid="detail-no-data">{t(isTable ? "structure.panel.noFields" : "structure.panel.noData")}</p>
        ) : isTable ? (
          <ChipRow label={t("structure.summary.fields", { count: columns.length })} testId="detail-fields">
            {columns.slice(0, MAX_FIELD_CHIPS).map((c) => <span key={c.name} className={`${chipQuiet} font-mono`}>{c.name}</span>)}
            {columns.length > MAX_FIELD_CHIPS ? <span className="text-meta text-muted-foreground">{t("structure.panel.moreFields", { count: columns.length - MAX_FIELD_CHIPS })}</span> : null}
          </ChipRow>
        ) : (
          <div className="flex min-w-0 flex-col gap-1.5">
            {model.reads.length ? <ChipRow label={t("structure.panel.reads")} testId="detail-reads">{model.reads.map(itemChip)}</ChipRow> : null}
            {model.writes.length ? <ChipRow label={t("structure.panel.writes")} testId="detail-writes">{model.writes.map(itemChip)}</ChipRow> : null}
          </div>
        )}
      </Section>

      <Section title={t("structure.panel.linked")} testId="linked">
        {!hasLinks ? (
          <p className="text-meta text-muted-foreground" data-testid="detail-no-links">{t("structure.panel.noLinks")}</p>
        ) : (
          <div className="flex min-w-0 flex-col gap-1.5">
            {model.ownPart ? <ChipRow label={t("structure.panel.inPart")} testId="detail-own-part">{partChip(model.ownPart)}</ChipRow> : null}
            {model.parts.length ? (
              <ChipRow label={t(isEndpoint ? "structure.panel.sameData" : "structure.panel.usedBy")} testId="detail-parts">
                {model.parts.slice(0, MAX_PART_CHIPS).map(partChip)}
                {model.parts.length > MAX_PART_CHIPS ? <span className="text-meta text-muted-foreground">{t("structure.panel.moreFields", { count: model.parts.length - MAX_PART_CHIPS })}</span> : null}
              </ChipRow>
            ) : null}
            {model.direct.length ? <ChipRow label={t(isTable ? "structure.panel.linkedTables" : "structure.panel.talksTo")} testId="detail-direct">{model.direct.map(itemChip)}</ChipRow> : null}
          </div>
        )}
      </Section>

      {hasTech ? (
        <Fold title={t("structure.panel.tech")} testId="tech">
          <div className="flex min-w-0 flex-col gap-2">
            {isEndpoint && d.middleware?.length ? (
              <div className="flex min-w-0 flex-col gap-1">
                <p className="text-meta text-muted-foreground">{t("structure.detail.middleware")}</p>
                <div className="flex min-w-0 flex-wrap gap-1">
                  {d.middleware.map((m, i) => <span key={`${m}-${i}`} className="rounded-sm bg-foreground/[0.06] px-1 font-mono text-meta text-foreground">{m}</span>)}
                </div>
              </div>
            ) : null}
            {isEndpoint ? d.inputs?.map((input, i) => (
              <div key={`${input.in}-${i}`} className="flex min-w-0 flex-col gap-1">
                <p className="text-meta text-foreground">
                  <span className="text-muted-foreground">{t("structure.detail.inputs")}: </span>
                  <span className="font-mono">{input.in}</span>
                  {input.schemaRef ? <span className="font-mono text-muted-foreground"> · {input.schemaRef}</span> : null}
                  {input.inexact ? <span className="text-amber-600 dark:text-amber-400"> · {t("structure.detail.inexact")}</span> : null}
                </p>
                {input.fields?.length ? <FieldsTable fields={input.fields} /> : null}
              </div>
            )) : null}
            {isEndpoint ? d.outputs?.map((output, i) => (
              <div key={`${output.status}-${i}`} className="flex min-w-0 flex-col gap-1">
                <p className="font-mono text-meta text-foreground"><span className="font-sans text-muted-foreground">{t("structure.detail.outputs")}: </span>{output.status}{output.schemaRef ? <span className="text-muted-foreground"> · {output.schemaRef}</span> : null}</p>
                {output.fields?.length ? <FieldsTable fields={output.fields} /> : null}
              </div>
            )) : null}
            {isTable && columns.length ? <FieldsTable fields={columns} withRef /> : null}
            {isTable && d.indexes?.length ? (
              <div className="flex min-w-0 flex-col gap-0.5">
                <p className="text-meta text-muted-foreground">{t("structure.detail.indexes")}</p>
                {d.indexes.map((ix, i) => (
                  <p key={`${ix.name ?? ""}-${i}`} className="break-words font-mono text-meta text-foreground">
                    {ix.name ? `${ix.name}: ` : ""}{ix.columns.join(", ")}{ix.unique ? ` (${t("structure.detail.unique")})` : ""}
                  </p>
                ))}
              </div>
            ) : null}
            {isTable && d.relations?.length ? (
              <div className="flex min-w-0 flex-col gap-0.5">
                <p className="text-meta text-muted-foreground">{t("structure.detail.relations")}</p>
                {d.relations.map((r, i) => <p key={`${r.to}-${i}`} className="break-words font-mono text-meta text-foreground">{r.kind} {r.to}{r.via ? ` (${r.via})` : ""}</p>)}
              </div>
            ) : null}
            {item.kind === "service" && (d.serviceKind || d.host) ? (
              <p className="break-all font-mono text-meta text-foreground"><span className="font-sans text-muted-foreground">{t("structure.detail.host")}: </span>{d.host}{d.serviceKind ? <span className="text-muted-foreground"> · {d.serviceKind}</span> : null}</p>
            ) : null}
            {extras.length ? (
              <p className="break-words text-meta text-muted-foreground">{t("structure.detail.extra")}: <span className="font-mono">{extras.map((x) => x.field).join(", ")}</span></p>
            ) : null}
          </div>
        </Fold>
      ) : null}

      <footer className="flex min-w-0 flex-col gap-0.5 text-meta text-muted-foreground" data-testid="detail-footer">
        {plain !== techText ? <p className="break-all font-mono" data-testid="detail-tech">{techText}</p> : null}
        {item.evidence.map((e, i) => {
          const text = `${e.file}:${e.line}`
          return (
            <p key={`${text}-${i}`} className="flex min-w-0 items-center gap-1" data-testid="detail-code">
              <span className="flex-shrink-0">{t("structure.panel.code")}:</span>
              <span className="min-w-0 flex-1 break-all font-mono">{text}</span>
              <CopyButton text={text} />
            </p>
          )
        })}
        {item.likely ? <p data-testid="detail-by-ai">{t("structure.panel.byAi")}</p> : null}
      </footer>
    </aside>
  )
}

/**
 * The primary action of the panel. A click opens one field for the owner's own words; sending posts them to the
 * project chat together with what this place is (its name, technical label, part and code line), so the agent
 * starts from the exact spot.
 */
function AssignAgent({ item, title, tech, part, code, onAssign }: { item: StructureItemView; title: string; tech: string; part: string | null; code: string | null; onAssign: (message: string) => Promise<void> }) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const [text, setText] = useState("")
  const [busy, setBusy] = useState(false)
  const send = async () => {
    const words = text.trim()
    if (!words || busy) return
    setBusy(true)
    try {
      await onAssign(t("structure.assignPrompt", { title, tech, part: part ?? "—", code: code ?? "—", text: words }))
      setText("")
      setOpen(false)
    } catch {
      // not sent: the tab has told the owner, the words stay in the field
    } finally {
      setBusy(false)
    }
  }
  if (!open) {
    return (
      <Button size="sm" className="h-7 w-full px-3 text-meta" onClick={() => setOpen(true)} data-testid="detail-assign" data-key={item.key}>
        {t("structure.panel.assign")}
      </Button>
    )
  }
  return (
    <form className="flex min-w-0 flex-col gap-1.5 rounded-lg bg-foreground/[0.04] p-2" onSubmit={(e) => { e.preventDefault(); void send() }} data-testid="detail-assign-form">
      <textarea
        autoFocus
        rows={3}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") setOpen(false)
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void send()
        }}
        placeholder={t("structure.panel.assignPlaceholder")}
        aria-label={t("structure.panel.assignPlaceholder")}
        className="min-h-[60px] w-full min-w-0 resize-y rounded-md bg-background px-2 py-1.5 text-body text-foreground outline-none placeholder:text-muted-foreground"
        data-testid="detail-assign-input"
      />
      <div className="flex items-center gap-1">
        <Button type="submit" size="sm" className="h-7 px-3 text-meta" disabled={busy || !text.trim()} data-testid="detail-assign-send">{t("structure.panel.assignSend")}</Button>
        <Button type="button" variant="ghost" size="sm" className="h-7 px-3 text-meta" onClick={() => setOpen(false)}>{t("structure.panel.assignCancel")}</Button>
      </div>
    </form>
  )
}
