"use client"

import { useEffect, useMemo, useState } from "react"
import { toast } from "sonner"
import { ArrowLeft, Check, Eye, HandCoins, Pencil, Plus, RotateCcw, Trash2 } from "../../icons/gora"
import { Button } from "../../components/ui/button"
import { IconAction } from "../../components/ui/icon-action"
import { Input } from "../../components/ui/input"
import { financeDateField, financeFieldOnFill, financeRow, financeSectionTitle, financeTile, PillSwitch } from "./finance-ui"
import { Skeleton } from "../../components/ui/skeleton"
import type { inferRouterOutputs } from "@trpc/server"
import { trpc, trpcClient, type RendererRouter } from "../../lib/trpc"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../components/ui/select"
import { currentIntlLocale, translate, useT } from "../../lib/i18n"
import { DateField } from "./time-field"
import { deferredDelete, EntityContextMenu, EntityMenuButton, useDeferredDelete, type DeferredDeleteOptions, type EntityAction } from "./life-actions"

export type LiabilityKind = "debt" | "credit_card" | "loan"

function OptionSelect({ value, onChange, options, ariaLabel }: { value: string; onChange: (v: string) => void; options: Array<{ value: string; label: string }>; ariaLabel: string }) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger aria-label={ariaLabel} className={financeFieldOnFill}><SelectValue /></SelectTrigger>
      <SelectContent>{options.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}</SelectContent>
    </Select>
  )
}

export function money(minor: number, currency = "RUB"): string {
  const value = minor / 100
  const whole = Number.isInteger(value)
  try {
    return new Intl.NumberFormat(currentIntlLocale(), { style: "currency", currency, minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: whole ? 0 : 2 }).format(value)
  } catch {
    return `${value.toLocaleString(currentIntlLocale())} ${currency}`
  }
}

const toMinor = (raw: string): number | null => {
  const t = raw.trim().replace(/\s/g, "").replace(",", ".")
  if (!t) return null
  const n = Number(t)
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : null
}
const fromMinor = (minor: number | null | undefined) => (minor === null || minor === undefined ? "" : String(minor / 100))
const int = (raw: string) => (raw.trim() === "" ? null : Number.isFinite(Number(raw)) ? Math.round(Number(raw)) : null)
const num = (raw: string) => (raw.trim() === "" ? null : Number.isFinite(Number(raw.replace(",", "."))) ? Number(raw.replace(",", ".")) : null)
const todayLocal = () => {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
}
const dateLabel = (date: string | null | undefined) => {
  if (!date) return ""
  const [y, m, d] = date.split("-").map(Number)
  return new Date(y!, m! - 1, d!).toLocaleDateString(currentIntlLocale(), { day: "numeric", month: "short", year: y === new Date().getFullYear() ? undefined : "numeric" })
}
const daysLeftLabel = (days: number) => (days < 0 ? translate("finance.liabilities.daysLeft.overdue", { count: -days }) : days === 0 ? translate("finance.liabilities.daysLeft.today") : days === 1 ? translate("finance.liabilities.daysLeft.tomorrow") : translate("finance.liabilities.daysLeft.soon", { count: days }))
const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone

type Liability = inferRouterOutputs<RendererRouter>["finance"]["liabilities"]["list"][number]

function Field({ label, children, className }: { label: string; children: React.ReactNode; className?: string }) {
  return (
    <div className={`space-y-2 ${className ?? ""}`}>
      <label className="text-meta text-muted-foreground">{label}</label>
      {children}
    </div>
  )
}

// ── overview ────────────────────────────────────────────────────────────

/** Total debt, owed to me, monthly obligations and net worth per currency + payments due soon. */
export function LiabilitiesOverview({ onOpen }: { onOpen: (kind: LiabilityKind, id: string) => void }) {
  const t = useT()
  const overview = trpc.finance.liabilities.overview.useQuery({})
  const [picked, setPicked] = useState<string | null>(null)
  if (overview.isLoading) return <Skeleton className="h-24 w-full rounded-[14px]" />
  const data = overview.data
  if (!data || (!data.totals.some((t) => t.count > 0) && !data.totals.length)) return null
  const hasLiabilities = data.counts.debt + data.counts.credit_card + data.counts.loan > 0
  // Three tiles for one currency at a time; a switch appears only when there is more than one currency.
  const tot = data.totals.find((x) => x.currency === picked) ?? data.totals[0]
  return (
    <div className="space-y-3">
      {tot && (
        <div className="space-y-2">
          {data.totals.length > 1 && (
            <PillSwitch aria-label={t("finance.liabilities.overview.currency")} value={tot.currency} onChange={setPicked}
              options={data.totals.map((x) => ({ value: x.currency, label: x.currency }))} />
          )}
          <div className="grid auto-cols-fr grid-flow-col gap-3 overflow-x-auto">
            <Stat label={t("finance.liabilities.overview.netWorth")} value={money(tot.netWorth, tot.currency)} hint={t("finance.liabilities.overview.netWorthHint")} tone={tot.netWorth < 0 ? "bad" : undefined} />
            {hasLiabilities && <Stat label={t("finance.liabilities.overview.totalDebt")} value={money(tot.totalDebt, tot.currency)} hint={t("finance.liabilities.overview.totalDebtHint")} note={tot.owedToMe > 0 ? t("finance.liabilities.overview.owedToMeNote", { amount: money(tot.owedToMe, tot.currency) }) : undefined} />}
            {hasLiabilities && <Stat label={t("finance.liabilities.overview.monthly")} value={money(tot.monthlyObligations, tot.currency)} hint={t("finance.liabilities.overview.monthlyHint")} />}
          </div>
        </div>
      )}
      {data.upcoming.length > 0 && (
        <div className="space-y-1">
          <div className={`${financeSectionTitle} px-3`}>{t("finance.liabilities.overview.upcoming")}</div>
          {data.upcoming.slice(0, 6).map((u) => (
            <button key={u.id} type="button" onClick={() => onOpen(u.kind as LiabilityKind, u.id)}
              className={`${financeRow} w-full text-left`}>
              <div className="min-w-0 flex-1">
                <div className="truncate text-caption">{u.direction === "owed_to_me" ? t("finance.liabilities.overview.willReturn", { name: u.counterparty ?? u.name }) : u.name}</div>
                <div className={`text-meta ${u.overdue ? "text-negative" : "text-muted-foreground"}`}>{dateLabel(u.date)} · {daysLeftLabel(u.daysLeft)}</div>
              </div>
              <div className="shrink-0 text-caption font-medium tabular-nums">{money(u.amount, u.currency)}</div>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

/** A tile: the formula behind the figure is its tooltip, not a line of text. */
function Stat({ label, value, hint, note, tone }: { label: string; value: string; hint?: string; note?: string; tone?: "good" | "bad" }) {
  return (
    <div className={`min-w-44 p-4 ${financeTile}`} title={hint}>
      <div className="text-meta text-muted-foreground">{label}</div>
      <div className={`mt-1 whitespace-nowrap text-display font-medium tabular-nums ${tone === "bad" ? "text-negative" : ""}`}>{value}</div>
      {note && <div className="mt-1 text-meta text-muted-foreground">{note}</div>}
    </div>
  )
}

// ── tab ─────────────────────────────────────────────────────────────────

export const LIABILITY_KINDS: LiabilityKind[] = ["debt", "credit_card", "loan"]

/** «Долги и кредиты»: debts, credit cards and loans on one page, a section per kind that has something in it. */
export function LiabilitiesTab({ openId, onOpenId, addingKind, onAddingKindChange }: {
  openId: string | null
  onOpenId: (id: string | null) => void
  addingKind: LiabilityKind | null
  onAddingKindChange: (kind: LiabilityKind | null) => void
}) {
  const t = useT()
  const utils = trpc.useUtils()
  const list = trpc.finance.liabilities.list.useQuery({ includeClosed: true })
  const { hiddenIds } = useDeferredDelete("liabilities")
  const items = (list.data ?? []).filter((i) => !hiddenIds.has(i.id))
  const open = items.filter((i) => !i.closed)
  const closed = items.filter((i) => i.closed)
  const [mode, setMode] = useState<DetailMode>("view")
  const update = trpc.finance.liabilities.update.useMutation({
    onSuccess: (row) => { void utils.finance.invalidate(); void utils.reminders.invalidate(); toast.success(row.closed ? t("finance.liabilities.tab.closed") : t("finance.liabilities.tab.reopened")) },
    onError: (e) => toast.error(e.message),
  })
  const openWith = (id: string, next: DetailMode) => { setMode(next); onOpenId(id) }
  const actionsFor = (item: Liability): EntityAction[] => [
    { id: "open", label: t("common.open"), icon: <Eye className="size-4" />, onSelect: () => openWith(item.id, "view") },
    { id: "edit", label: t("finance.shared.edit"), icon: <Pencil className="size-4" />, onSelect: () => openWith(item.id, "edit") },
    { id: "pay", label: item.kind === "debt" && item.direction === "owed_to_me" ? t("finance.liabilities.tab.paidBack") : t("finance.liabilities.tab.payment"), icon: <Plus className="size-4" />, hidden: item.closed, onSelect: () => openWith(item.id, "pay") },
    item.closed
      ? { id: "reopen", label: t("finance.liabilities.tab.reopen"), icon: <RotateCcw className="size-4" />, separator: true, onSelect: () => update.mutate({ id: item.id, closed: false }) }
      : { id: "close", label: t("common.close"), icon: <Check className="size-4" />, separator: true, onSelect: () => update.mutate({ id: item.id, closed: true }) },
    { id: "delete", label: t("common.delete"), icon: <Trash2 className="size-4" />, destructive: true, onSelect: () => removeLiability(item, () => { void utils.finance.invalidate(); void utils.reminders.invalidate() }) },
  ]

  if (openId) return <LiabilityDetail id={openId} initialMode={mode} onBack={() => { setMode("view"); onOpenId(null) }} />

  return (
    <div className="space-y-4">
      {addingKind && <LiabilityForm kind={addingKind} onDone={(id) => { onAddingKindChange(null); if (id) onOpenId(id) }} />}
      {list.isLoading ? (
        <div className="space-y-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-16 w-full rounded-[14px]" />)}</div>
      ) : !items.length && !addingKind ? (
        <div className="flex flex-col items-center justify-center px-4 py-16 text-center">
          <HandCoins className="mb-3 size-6 text-muted-foreground" />
          <div className="text-caption font-medium">{t("finance.liabilities.tab.emptyTitle")}</div>
          <div className="mt-1 max-w-sm text-meta text-muted-foreground">{t("finance.liabilities.tab.emptyHint")}</div>
        </div>
      ) : (
        <>
          {LIABILITY_KINDS.map((kind) => {
            const group = open.filter((i) => i.kind === kind)
            if (!group.length) return null
            return (
              <div key={kind} className="space-y-2">
                <div className={financeSectionTitle}>{t(`finance.liabilities.kindTitle.${kind}`)}</div>
                {group.map((item) => <LiabilityRow key={item.id} item={item} actions={actionsFor(item)} onOpen={() => openWith(item.id, "view")} />)}
              </div>
            )
          })}
          {closed.length > 0 && (
            <div className="space-y-2">
              <div className={financeSectionTitle}>{t("finance.liabilities.tab.closedHeading")}</div>
              {closed.map((item) => <LiabilityRow key={item.id} item={item} actions={actionsFor(item)} onOpen={() => openWith(item.id, "view")} />)}
            </div>
          )}
        </>
      )}
    </div>
  )
}

type DetailMode = "view" | "edit" | "pay"

/** Deferred delete (payments history goes with it): hidden now, deleted when the undo toast expires. */
function removeLiability(item: { id: string; name: string }, refresh: () => void, remove: (opts: DeferredDeleteOptions) => unknown = (opts) => deferredDelete("liabilities", opts)) {
  void remove({
    id: item.id,
    label: translate("finance.liabilities.quotedName", { name: item.name }),
    description: translate("finance.liabilities.withHistory"),
    run: () => trpcClient.finance.liabilities.delete.mutate({ id: item.id }),
    onDone: refresh,
  })
}

function LiabilityRow({ item, onOpen, actions }: { item: Liability; onOpen: () => void; actions: EntityAction[] }) {
  const t = useT()
  const s = item.status
  const owedToMe = item.kind === "debt" && item.direction === "owed_to_me"
  const progress = item.kind === "credit_card"
    ? (s.card?.utilization ?? 0)
    : (item.amount ?? item.openingBalance) > 0 ? 1 - s.remaining / (item.amount ?? item.openingBalance) : 0
  const subtitle = item.kind === "debt"
    ? [owedToMe ? t("finance.liabilities.row.owedToMe") : t("finance.liabilities.row.iOwe"), item.counterpartyLabel].filter(Boolean).join(" · ")
    : item.kind === "credit_card"
      ? t("finance.liabilities.row.cardAvailable", { available: money(s.card?.available ?? 0, item.currency), limit: money(item.creditLimit ?? 0, item.currency) })
      : t("finance.liabilities.row.loanLeft", { rate: String(item.annualRate ?? 0), count: s.loan?.paymentsLeft ?? 0 })
  return (
    <EntityContextMenu actions={actions}>
    <div role="button" tabIndex={0} onClick={onOpen} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onOpen() } }}
      className={`group block w-full cursor-pointer p-4 text-left transition-colors hover:bg-fill-2 ${financeTile} ${item.closed ? "opacity-60" : ""}`}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="truncate text-caption font-medium">{item.name}</div>
          <div className="mt-1 truncate text-meta text-muted-foreground">{subtitle}</div>
        </div>
        <EntityMenuButton actions={actions} className="-mr-1 -mt-1 order-last opacity-60 group-hover:opacity-100" />
        <div className="shrink-0 text-right">
          <div className="text-lead font-medium tabular-nums">{money(s.remaining, item.currency)}</div>
          {s.nextPayment && (
            <div className={`text-meta ${s.overdue ? "text-negative" : "text-muted-foreground"}`}>
              {t(s.overdue ? "finance.liabilities.row.nextPaymentOverdue" : "finance.liabilities.row.nextPayment", { amount: money(s.nextPayment.amount, item.currency), date: dateLabel(s.nextPayment.date) })}
            </div>
          )}
          {item.closed && <div className="text-meta text-muted-foreground">{t("finance.liabilities.row.closed")}</div>}
        </div>
      </div>
      <div className="mt-3 h-1 overflow-hidden rounded-full bg-fill-2">
        <div className={`h-full rounded-full ${item.kind === "credit_card" ? (progress > 0.8 ? "bg-negative" : "bg-foreground/40") : "bg-foreground/40"}`} style={{ width: `${Math.round(Math.max(0, Math.min(1, progress)) * 100)}%` }} />
      </div>
    </div>
    </EntityContextMenu>
  )
}

// ── form ────────────────────────────────────────────────────────────────

type FormState = Record<string, string>

function initialForm(kind: LiabilityKind, item?: Liability): FormState {
  if (!item) return { name: "", currency: "RUB", direction: "i_owe", personName: "", note: "", amount: "", balance: "", dueDate: "", creditLimit: "", graceDays: "", statementDay: "", paymentDueDay: "", minPaymentPercent: kind === "credit_card" ? "5" : "", annualRate: "", termMonths: "", startDate: todayLocal(), paymentType: "annuity", monthlyPayment: "", remindDays: "3, 1" }
  return {
    name: item.name, currency: item.currency, direction: item.direction ?? "i_owe", personName: item.counterpartyLabel ?? "", note: item.note ?? "",
    amount: fromMinor(item.amount), balance: fromMinor(item.status.remaining), dueDate: item.dueDate ?? "", creditLimit: fromMinor(item.creditLimit),
    graceDays: item.graceDays?.toString() ?? "", statementDay: item.statementDay?.toString() ?? "", paymentDueDay: item.paymentDueDay?.toString() ?? "",
    minPaymentPercent: item.minPaymentPercent?.toString() ?? "", annualRate: item.annualRate?.toString() ?? "", termMonths: item.termMonths?.toString() ?? "",
    startDate: item.startDate ?? "", paymentType: item.paymentType ?? "annuity", monthlyPayment: fromMinor(item.monthlyPayment), remindDays: item.remindDays.join(", "),
  }
}

function LiabilityForm({ kind, item, onDone }: { kind: LiabilityKind; item?: Liability; onDone: (id?: string) => void }) {
  const t = useT()
  const utils = trpc.useUtils()
  const [form, setForm] = useState<FormState>(() => initialForm(kind, item))
  const set = (key: string) => (value: string) => setForm((f) => ({ ...f, [key]: value }))
  const bind = (key: string) => ({ value: form[key] ?? "", onChange: (e: React.ChangeEvent<HTMLInputElement>) => set(key)(e.target.value) })
  const peopleList = trpc.people.list.useQuery(undefined, { enabled: kind === "debt" })
  const refresh = () => { void utils.finance.liabilities.invalidate(); void utils.reminders.invalidate() }
  const create = trpc.finance.liabilities.create.useMutation({ onSuccess: (row) => { refresh(); toast.success(t("finance.liabilities.form.added")); onDone(row.id) }, onError: (e) => toast.error(e.message) })
  const update = trpc.finance.liabilities.update.useMutation({ onSuccess: () => { refresh(); toast.success(t("finance.shared.saved")); onDone() }, onError: (e) => toast.error(e.message) })

  const submit = () => {
    const remindDays = form.remindDays!.split(/[,\s]+/).filter(Boolean).map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n <= 60)
    const common = { name: form.name!.trim() || null, currency: (form.currency!.trim().toUpperCase() || "RUB"), note: form.note!.trim() || null, remindDays, timeZone: zone() }
    let fields: Record<string, unknown>
    if (kind === "debt") {
      const amount = toMinor(form.amount!)
      if (!item && !amount) return toast.error(t("finance.shared.enterAmount"))
      fields = { ...common, direction: form.direction, personName: form.personName!.trim() || null, amount, dueDate: form.dueDate || null, ...(item ? { balance: toMinor(form.balance!) } : {}) }
    } else if (kind === "credit_card") {
      const creditLimit = toMinor(form.creditLimit!)
      if (creditLimit === null) return toast.error(t("finance.liabilities.form.enterLimit"))
      fields = { ...common, creditLimit, balance: toMinor(form.balance!) ?? 0, statementDay: int(form.statementDay!), paymentDueDay: int(form.paymentDueDay!), graceDays: int(form.graceDays!), minPaymentPercent: num(form.minPaymentPercent!), annualRate: num(form.annualRate!) }
    } else {
      const amount = toMinor(form.amount!)
      if (!amount) return toast.error(t("finance.liabilities.form.enterLoanAmount"))
      if (!int(form.termMonths!)) return toast.error(t("finance.liabilities.form.enterTerm"))
      const balance = toMinor(form.balance!)
      fields = { ...common, amount, annualRate: num(form.annualRate!) ?? 0, termMonths: int(form.termMonths!), startDate: form.startDate || todayLocal(), paymentType: form.paymentType, monthlyPayment: toMinor(form.monthlyPayment!), ...(balance !== null && (!item || balance !== item.status.remaining) ? { balance } : {}) }
    }
    if (item) {
      if (kind === "debt" && toMinor(form.balance!) === item.status.remaining) delete fields.balance
      if (kind === "credit_card" && toMinor(form.balance!) === item.status.remaining) delete fields.balance
      update.mutate({ id: item.id, ...fields } as never)
    } else create.mutate({ kind, ...fields } as never)
  }

  const busy = create.isPending || update.isPending
  return (
    <div className={`space-y-3 p-4 ${financeTile}`}>
      <div className="text-caption font-medium">{item ? t("finance.shared.edit") : kind === "credit_card" ? t("finance.liabilities.form.newCard") : kind === "loan" ? t("finance.liabilities.form.newLoan") : t("finance.liabilities.form.newDebt")}</div>
      <div className="grid gap-3 sm:grid-cols-3">
        {kind === "debt" && (
          <>
            <Field label={t("finance.liabilities.form.who")}>
              <OptionSelect ariaLabel={t("finance.liabilities.form.who")} value={form.direction ?? "i_owe"} onChange={set("direction")} options={[{ value: "i_owe", label: t("finance.liabilities.form.iOwe") }, { value: "owed_to_me", label: t("finance.liabilities.overview.owedToMe") }]} />
            </Field>
            <Field label={t("finance.liabilities.form.person")}>
              <Input className={financeFieldOnFill} {...bind("personName")} list="finance-people" placeholder={t("finance.liabilities.form.personPlaceholder")} />
              <datalist id="finance-people">{(peopleList.data ?? []).map((p: { id: string; name: string }) => <option key={p.id} value={p.name} />)}</datalist>
            </Field>
            <Field label={item ? t("finance.liabilities.form.initialAmount") : t("finance.shared.amount")}><Input className={financeFieldOnFill} {...bind("amount")} inputMode="decimal" placeholder="5000" /></Field>
            {item && <Field label={t("finance.liabilities.form.remainingNow")}><Input className={financeFieldOnFill} {...bind("balance")} inputMode="decimal" /></Field>}
            <Field label={t("finance.liabilities.form.returnBy")}><DateField value={form.dueDate!} onChange={set("dueDate")} size="md" className={financeDateField} aria-label={t("finance.liabilities.form.dueAria")} /></Field>
          </>
        )}
        {kind === "credit_card" && (
          <>
            <Field label={t("finance.shared.name")}><Input className={financeFieldOnFill} {...bind("name")} placeholder={t("finance.liabilities.form.cardPlaceholder")} /></Field>
            <Field label={t("finance.liabilities.form.creditLimit")}><Input className={financeFieldOnFill} {...bind("creditLimit")} inputMode="decimal" placeholder="150000" /></Field>
            <Field label={t("finance.liabilities.form.cardBalance")}><Input className={financeFieldOnFill} {...bind("balance")} inputMode="decimal" placeholder="0" /></Field>
            <Field label={t("finance.liabilities.form.statementDay")}><Input className={financeFieldOnFill} {...bind("statementDay")} inputMode="numeric" placeholder="10" /></Field>
            <Field label={t("finance.liabilities.form.paymentDay")}><Input className={financeFieldOnFill} {...bind("paymentDueDay")} inputMode="numeric" placeholder="30" /></Field>
            <Field label={t("finance.liabilities.form.graceDays")}><Input className={financeFieldOnFill} {...bind("graceDays")} inputMode="numeric" placeholder="55" /></Field>
            <Field label={t("finance.liabilities.form.minPayment")}><Input className={financeFieldOnFill} {...bind("minPaymentPercent")} inputMode="decimal" /></Field>
            <Field label={t("finance.liabilities.form.rate")}><Input className={financeFieldOnFill} {...bind("annualRate")} inputMode="decimal" placeholder="29.9" /></Field>
          </>
        )}
        {kind === "loan" && (
          <>
            <Field label={t("finance.shared.name")}><Input className={financeFieldOnFill} {...bind("name")} placeholder={t("finance.liabilities.form.loanPlaceholder")} /></Field>
            <Field label={t("finance.liabilities.form.loanAmount")}><Input className={financeFieldOnFill} {...bind("amount")} inputMode="decimal" placeholder="1000000" /></Field>
            <Field label={t("finance.liabilities.form.rate")}><Input className={financeFieldOnFill} {...bind("annualRate")} inputMode="decimal" placeholder="12" /></Field>
            <Field label={t("finance.liabilities.form.termMonths")}><Input className={financeFieldOnFill} {...bind("termMonths")} inputMode="numeric" placeholder="60" /></Field>
            <Field label={t("finance.liabilities.form.issueDate")}><DateField value={form.startDate!} onChange={set("startDate")} size="md" className={financeDateField} aria-label={t("finance.liabilities.form.issueDate")} /></Field>
            <Field label={t("finance.liabilities.form.paymentType")}>
              <OptionSelect ariaLabel={t("finance.liabilities.form.paymentType")} value={form.paymentType ?? "annuity"} onChange={set("paymentType")} options={[{ value: "annuity", label: t("finance.liabilities.form.annuity") }, { value: "differentiated", label: t("finance.liabilities.form.differentiated") }]} />
            </Field>
            <Field label={t("finance.liabilities.form.monthlyPayment")}><Input className={financeFieldOnFill} {...bind("monthlyPayment")} inputMode="decimal" placeholder={t("finance.liabilities.form.monthlyPlaceholder")} /></Field>
            <Field label={t("finance.liabilities.form.balanceNow")}><Input className={financeFieldOnFill} {...bind("balance")} inputMode="decimal" placeholder={t("finance.liabilities.form.balancePlaceholder")} /></Field>
          </>
        )}
        {kind !== "credit_card" && kind !== "loan" && <Field label={t("finance.shared.name")}><Input className={financeFieldOnFill} {...bind("name")} placeholder={t("finance.liabilities.form.debtNamePlaceholder")} /></Field>}
        <Field label={t("finance.shared.currency")}><Input className={financeFieldOnFill} {...bind("currency")} maxLength={3} placeholder="RUB" /></Field>
        <Field label={t("finance.liabilities.form.remindDays")}><Input className={financeFieldOnFill} {...bind("remindDays")} placeholder="3, 1" /></Field>
        <Field label={t("finance.shared.note")} className="sm:col-span-3"><Input className={financeFieldOnFill} {...bind("note")} placeholder={t("finance.shared.optional")} /></Field>
      </div>
      <div className="flex items-center justify-end gap-2">
        <Button type="button" size="sm" variant="ghost" onClick={() => onDone()}>{t("common.cancel")}</Button>
        <Button type="button" size="sm" disabled={busy} onClick={submit}>{busy ? t("finance.shared.saving") : item ? t("common.save") : t("common.add")}</Button>
      </div>
    </div>
  )
}

// ── detail ──────────────────────────────────────────────────────────────

function LiabilityDetail({ id, onBack, initialMode = "view" }: { id: string; onBack: () => void; initialMode?: DetailMode }) {
  const t = useT()
  const utils = trpc.useUtils()
  const detail = trpc.finance.liabilities.get.useQuery({ id })
  const accounts = trpc.finance.accountsList.useQuery()
  const [editing, setEditing] = useState(initialMode === "edit")
  const [paying, setPaying] = useState(initialMode === "pay")
  const { hiddenIds: hiddenPayments, remove: removeDeferred } = useDeferredDelete("liability-payments")
  const [payment, setPayment] = useState({ amount: "", date: todayLocal(), note: "", accountId: "" })
  const refresh = () => { void utils.finance.invalidate(); void utils.reminders.invalidate() }
  const pay = trpc.finance.liabilities.paymentCreate.useMutation({
    onSuccess: (r) => { refresh(); setPaying(false); toast.success(r.liability.closed ? t("finance.liabilities.detail.paidOff") : t("finance.liabilities.detail.paymentRecorded")) },
    onError: (e) => toast.error(e.message),
  })
  const update = trpc.finance.liabilities.update.useMutation({ onSuccess: refresh, onError: (e) => toast.error(e.message) })
  const d = detail.data
  const removePayment = (p: { id: string; amount: number; date: string }) => void removeDeferred({
    id: p.id,
    label: t("finance.liabilities.detail.paymentLabel", { amount: money(p.amount, d?.currency), date: dateLabel(p.date) }),
    run: () => trpcClient.finance.liabilities.paymentDelete.mutate({ id: p.id }),
    onDone: refresh,
  })
  useEffect(() => {
    if (paying && d) setPayment((p) => ({ ...p, amount: fromMinor(d.status.nextPayment?.amount ?? d.status.remaining) }))
  }, [paying, d?.id]) // eslint-disable-line react-hooks/exhaustive-deps
  const [showAll, setShowAll] = useState(false)
  const { remove: removeDeferredLiability } = useDeferredDelete("liabilities")
  const schedule = useMemo(() => (d?.schedule ?? []), [d?.schedule])

  if (detail.isLoading || !d) {
    return <div className="space-y-3"><Skeleton className="h-6 w-40" /><Skeleton className="h-28 w-full rounded-[14px]" /><Skeleton className="h-40 w-full rounded-[14px]" /></div>
  }
  const s = d.status
  const kind = d.kind as LiabilityKind
  const owedToMe = kind === "debt" && d.direction === "owed_to_me"
  const visibleSchedule = showAll ? schedule : schedule.filter((r) => r.state !== "past").slice(0, 12)

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <IconAction label={t("common.back")} onClick={onBack}><ArrowLeft /></IconAction>
        <div className="min-w-0 flex-1">
          <div className="truncate text-lead font-medium">{d.name}</div>
          <div className="truncate text-meta text-muted-foreground">
            {kind === "debt" ? `${owedToMe ? t("finance.liabilities.detail.owesMe") : t("finance.liabilities.detail.iOweCap")}${d.counterpartyLabel ? ` · ${d.counterpartyLabel}` : ""}` : kind === "credit_card" ? t("finance.liabilities.detail.creditCard") : t("finance.liabilities.detail.loanSubtitle", { type: d.paymentType === "differentiated" ? t("finance.liabilities.detail.differentiatedLower") : t("finance.liabilities.detail.annuityLower"), rate: String(d.annualRate ?? 0), months: String(d.termMonths) })}
            {d.closed ? ` · ${t("finance.liabilities.row.closed")}` : ""}
          </div>
        </div>
        {!d.closed && <Button type="button" size="sm" className="gap-1" onClick={() => setPaying((v) => !v)}><Plus className="size-4" />{owedToMe ? t("finance.liabilities.tab.paidBack") : t("finance.liabilities.tab.payment")}</Button>}
        <IconAction label={t("finance.shared.edit")} pressed={editing} onClick={() => setEditing((v) => !v)}><Pencil /></IconAction>
      </div>

      {editing && <LiabilityForm kind={kind} item={d} onDone={() => setEditing(false)} />}

      {paying && (
        <div className={`space-y-3 p-4 ${financeTile}`}>
          <div className="grid gap-3 sm:grid-cols-4">
            <Field label={t("finance.shared.amount")}><Input className={financeFieldOnFill} value={payment.amount} onChange={(e) => setPayment((p) => ({ ...p, amount: e.target.value }))} inputMode="decimal" autoFocus /></Field>
            <Field label={t("finance.shared.date")}><DateField value={payment.date} onChange={(date) => setPayment((p) => ({ ...p, date }))} size="md" className={financeDateField} aria-label={t("finance.liabilities.detail.paymentDateAria")} /></Field>
            <Field label={t("finance.liabilities.detail.fromAccount")}>
              <OptionSelect ariaLabel={t("finance.liabilities.detail.fromAccountAria")} value={payment.accountId || "none"} onChange={(v) => setPayment((p) => ({ ...p, accountId: v === "none" ? "" : v }))}
                options={[{ value: "none", label: t("finance.liabilities.detail.dontRecord") }, ...(accounts.data ?? []).map((a) => ({ value: a.id, label: a.name }))]} />
            </Field>
            <Field label={t("finance.shared.note")}><Input className={financeFieldOnFill} value={payment.note} onChange={(e) => setPayment((p) => ({ ...p, note: e.target.value }))} placeholder={t("finance.shared.optional")} /></Field>
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" size="sm" variant="ghost" onClick={() => setPaying(false)}>{t("common.cancel")}</Button>
            <Button type="button" size="sm" disabled={pay.isPending} onClick={() => {
              const amount = toMinor(payment.amount)
              if (!amount) return toast.error(t("finance.shared.enterAmount"))
              pay.mutate({ liabilityId: d.id, amount, date: payment.date, note: payment.note.trim() || null, accountId: payment.accountId || null })
            }}>{pay.isPending ? t("finance.shared.saving") : t("finance.liabilities.detail.record")}</Button>
          </div>
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label={owedToMe ? t("finance.liabilities.detail.remainingToMe") : kind === "credit_card" ? t("finance.liabilities.detail.cardDebt") : t("finance.liabilities.detail.remaining")} value={money(s.remaining, d.currency)} />
        {s.nextPayment && <Stat label={s.overdue ? t("finance.liabilities.detail.paymentOverdue") : t("finance.liabilities.detail.nextPayment")} value={money(s.nextPayment.amount, d.currency)} hint={dateLabel(s.nextPayment.date)} tone={s.overdue ? "bad" : undefined} />}
        {s.card && <Stat label={t("finance.liabilities.detail.available")} value={money(s.card.available, d.currency)} hint={t("finance.liabilities.detail.availableOf", { limit: money(d.creditLimit ?? 0, d.currency) })} />}
        {s.card?.graceEnd && <Stat label={t("finance.liabilities.detail.graceUntil")} value={dateLabel(s.card.graceEnd)} hint={s.card.graceDaysLeft !== null ? daysLeftLabel(s.card.graceDaysLeft) : undefined} tone={(s.card.graceDaysLeft ?? 1) < 0 ? "bad" : undefined} />}
        {s.loan && <Stat label={t("finance.liabilities.detail.overpayment")} value={money(s.loan.totalInterest, d.currency)} hint={s.loan.endDate ? t("finance.liabilities.detail.lastPayment", { date: dateLabel(s.loan.endDate) }) : undefined} />}
        <Stat label={t("finance.liabilities.detail.paid")} value={money(s.paid, d.currency)} hint={s.interestPaid ? t("finance.liabilities.detail.interestPaid", { amount: money(s.interestPaid, d.currency) }) : t("finance.liabilities.detail.paymentsCount", { count: d.payments.length })} />
        {kind === "credit_card" && <Stat label={t("finance.liabilities.detail.cardPurchases")} value={money(s.purchased, d.currency)} hint={t("finance.liabilities.detail.purchasesHint", { date: dateLabel(d.openingDate), count: d.purchases.length })} />}
      </div>

      {schedule.length > 0 && (
        <div className={`overflow-hidden pb-2 ${financeTile}`}>
          <div className="flex items-center justify-between px-4 pt-3">
            <div className={financeSectionTitle}>{t("finance.liabilities.detail.schedule")}</div>
            <button type="button" className="text-meta text-muted-foreground hover:text-foreground" onClick={() => setShowAll((v) => !v)}>{showAll ? t("finance.liabilities.detail.upcomingOnly") : t("finance.liabilities.detail.fullSchedule", { count: schedule.length })}</button>
          </div>
          <table className="mt-2 w-full text-caption tabular-nums">
            <thead className="text-meta text-muted-foreground">
              <tr><th className="px-4 py-2 text-left font-normal">№</th><th className="px-2 py-2 text-left font-normal">{t("finance.shared.date")}</th><th className="px-2 py-2 text-right font-normal">{t("finance.liabilities.detail.colPayment")}</th><th className="px-2 py-2 text-right font-normal">{t("finance.liabilities.detail.colInterest")}</th><th className="px-2 py-2 text-right font-normal">{t("finance.liabilities.detail.colPrincipal")}</th><th className="px-4 py-2 text-right font-normal">{t("finance.liabilities.detail.colBalance")}</th></tr>
            </thead>
            <tbody>
              {visibleSchedule.map((r) => (
                <tr key={r.n} className={`[&>td:first-child]:rounded-l-xl [&>td:last-child]:rounded-r-xl ${r.state === "past" ? "text-muted-foreground" : ""} ${r.state === "next" ? "[&>td]:bg-fill-2 font-medium" : ""}`}>
                  <td className="px-4 py-1">{r.n}</td><td className="px-2 py-1">{dateLabel(r.date)}</td>
                  <td className="px-2 py-1 text-right">{money(r.payment, d.currency)}</td><td className="px-2 py-1 text-right">{money(r.interest, d.currency)}</td>
                  <td className="px-2 py-1 text-right">{money(r.principal, d.currency)}</td><td className="px-4 py-1 text-right">{money(r.balance, d.currency)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {kind === "credit_card" && <CardActivity detail={d} hiddenPayments={hiddenPayments} onRemovePayment={removePayment} onChanged={refresh} />}

      <div className={kind === "credit_card" ? "hidden" : "space-y-2"}>
        <div className={financeSectionTitle}>{t("finance.liabilities.detail.history")}</div>
        {!d.payments.length ? (
          <div className="px-3 py-4 text-meta text-muted-foreground">{t("finance.liabilities.detail.noPayments")}</div>
        ) : (
          <div>
            {d.payments.filter((p) => !hiddenPayments.has(p.id)).map((p) => {
              const actions: EntityAction[] = [{ id: "delete", label: t("finance.liabilities.detail.deletePayment"), icon: <Trash2 className="size-4" />, destructive: true, onSelect: () => removePayment(p) }]
              return (
                <EntityContextMenu key={p.id} actions={actions}>
                  <div className={financeRow}>
                    <div className="min-w-0 flex-1">
                      <div className="text-caption">{dateLabel(p.date)}</div>
                      {(p.note || p.transactionId) && <div className="truncate text-meta text-muted-foreground">{[p.note, p.transactionId ? t("finance.liabilities.detail.recordedInTx") : null].filter(Boolean).join(" · ")}</div>}
                    </div>
                    <div className="text-caption font-medium tabular-nums">{money(p.amount, d.currency)}</div>
                    <EntityMenuButton actions={actions} className="opacity-60 group-hover:opacity-100" />
                  </div>
                </EntityContextMenu>
              )
            })}
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2 px-1 pt-2 text-meta text-muted-foreground">
        <span>{d.remindDays.length ? t("finance.liabilities.detail.reminders", { days: d.remindDays.join(t("finance.liabilities.detail.remindJoin")) }) : t("finance.liabilities.detail.remindersOff")}</span>
        <span className="flex-1" />
        <Button type="button" size="sm" variant="ghost" onClick={() => update.mutate({ id: d.id, closed: !d.closed })}>{d.closed ? t("finance.liabilities.tab.reopen") : t("common.close")}</Button>
        <Button type="button" size="sm" variant="ghost" className="text-destructive" onClick={() => { removeLiability(d, refresh, removeDeferredLiability); onBack() }}>{t("common.delete")}</Button>
      </div>
    </div>
  )
}

type CardDetail = inferRouterOutputs<RendererRouter>["finance"]["liabilities"]["get"]

/**
 * A credit card's history: purchases made with it (add to the debt) and
 * payments into it (reduce it), newest first. Deleting a purchase deletes its
 * operation (with undo) and the debt recalculates.
 */
function CardActivity({ detail: d, hiddenPayments, onRemovePayment, onChanged }: {
  detail: CardDetail
  hiddenPayments: ReadonlySet<string>
  onRemovePayment: (payment: { id: string; amount: number; date: string }) => void
  onChanged: () => void
}) {
  const t = useT()
  const restore = trpc.finance.transactionsRestore.useMutation({ onSuccess: onChanged, onError: (e) => toast.error(e.message) })
  const remove = trpc.finance.transactionsDelete.useMutation({
    onSuccess: (_r, v) => { onChanged(); toast.success(t("finance.liabilities.card.purchaseDeleted"), { action: { label: t("finance.liabilities.card.undo"), onClick: () => restore.mutate({ id: v.id }) } }) },
    onError: (e) => toast.error(e.message),
  })
  const rows = [
    ...d.purchases.map((p) => ({ key: `buy-${p.transactionId}`, kind: "purchase" as const, date: p.date, at: p.at, amount: p.amount, title: p.category || p.note || t("finance.liabilities.card.purchase"), sub: p.category && p.note ? p.note : null, id: p.transactionId })),
    ...d.payments.filter((p) => !hiddenPayments.has(p.id)).map((p) => ({ key: `pay-${p.id}`, kind: "payment" as const, date: p.date, at: p.createdAt instanceof Date ? p.createdAt.getTime() : Number(p.createdAt), amount: p.amount, title: t("finance.liabilities.card.cardPayment"), sub: p.note, id: p.id, payment: p })),
  ].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : b.at - a.at))
  return (
    <div className="space-y-2">
      <div className={financeSectionTitle}>{t("finance.liabilities.card.heading")}</div>
      {!rows.length ? (
        <div className="px-3 py-4 text-meta text-muted-foreground">{t("finance.liabilities.card.empty")}</div>
      ) : (
        <div>
          {rows.map((r) => {
            const actions: EntityAction[] = r.kind === "purchase"
              ? [{ id: "delete", label: t("finance.liabilities.card.deletePurchase"), icon: <Trash2 className="size-4" />, destructive: true, onSelect: () => remove.mutate({ id: r.id }) }]
              : [{ id: "delete", label: t("finance.liabilities.detail.deletePayment"), icon: <Trash2 className="size-4" />, destructive: true, onSelect: () => onRemovePayment(r.payment!) }]
            return (
              <EntityContextMenu key={r.key} actions={actions}>
                <div className={financeRow}>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-caption">{r.title}</div>
                    <div className="truncate text-meta text-muted-foreground">{[dateLabel(r.date), r.sub].filter(Boolean).join(" · ")}</div>
                  </div>
                  <div className="text-caption font-medium tabular-nums">
                    {r.kind === "purchase" ? "+" : "−"}{money(r.amount, d.currency)}
                  </div>
                  <EntityMenuButton actions={actions} className="opacity-60 group-hover:opacity-100" />
                </div>
              </EntityContextMenu>
            )
          })}
        </div>
      )}
      <div className="text-meta text-muted-foreground">{t("finance.liabilities.card.hint")}</div>
    </div>
  )
}
