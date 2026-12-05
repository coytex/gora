"use client"

import { useMemo, useState } from "react"
import type { inferRouterOutputs } from "@trpc/server"
import {
  Archive,
  ArrowDown,
  ArrowUp,
  Copy,
  Eye,
  Pencil,
  Plus,
  Receipt,
  RotateCcw,
  Trash2,
  Wallet,
} from "../../icons/gora"
import { toast } from "sonner"
import { trpc, trpcClient, type RendererRouter } from "../../lib/trpc"
import { Button } from "../../components/ui/button"
import { IconAction } from "../../components/ui/icon-action"
import { Input } from "../../components/ui/input"
import { NumberInput } from "../../components/ui/number-input"
import { SegmentedControl } from "../../components/ui/segmented-control"
import { SearchableSelect } from "../../components/ui/search-combobox"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../components/ui/select"
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "../../components/ui/dialog"
import { deleteWithUndo } from "../../components/ui/undo-toast"
import { cn } from "../../lib/utils"
import { currentIntlLocale, useT } from "../../lib/i18n"
import {
  DashboardHeader,
  DashHeaderNewButton,
} from "./dashboard-header"
import { DateField } from "./time-field"
import { financeDateFieldOnDialog, financeField, financeRow, financeSectionTitle, financeTile } from "./finance-ui"
import { LIABILITY_KINDS, LiabilitiesOverview, LiabilitiesTab, money, type LiabilityKind } from "./finance-liabilities"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../../components/ui/dropdown-menu"
import { EntityContextMenu, EntityMenuButton, type EntityAction } from "./life-actions"

type FinanceTab = "overview" | "liabilities"
const FINANCE_TABS: FinanceTab[] = ["overview", "liabilities"]

type TxType = "income" | "expense" | "transfer"
type Outputs = inferRouterOutputs<RendererRouter>["finance"]
type Account = Outputs["accountsList"][number]
type Transaction = Outputs["transactionsList"][number]

const TX_TYPE_KEY: Record<TxType, string> = { income: "finance.view.txType.income", expense: "finance.view.txType.expense", transfer: "finance.view.txType.transfer" }

/** Common currencies first; any other ISO code can still be typed in the search. */
export const CURRENCIES = ["RUB", "USD", "EUR", "GBP", "CNY", "KZT", "AMD", "GEL", "BYN", "UAH", "TRY", "AED", "THB", "JPY", "CHF"]

export function CurrencySelect({ value, onChange, className }: { value: string; onChange: (v: string) => void; className?: string }) {
  const t = useT()
  const options = useMemo(() => {
    const codes = CURRENCIES.includes(value) || !value ? CURRENCIES : [value, ...CURRENCIES]
    return codes.map((c) => ({ value: c, label: c }))
  }, [value])
  return (
    <SearchableSelect
      value={value || null}
      onChange={onChange}
      options={options}
      placeholder={t("finance.shared.currency")}
      searchPlaceholder={t("finance.view.currencySearch")}
      className={cn(financeField, className)}
      aria-label={t("finance.shared.currency")}
    />
  )
}

function toYmd(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`
}

function ymdToMs(value: string): number {
  const [y, m, d] = value.split("-").map(Number)
  if (!y || !m || !d) return Date.now()
  return new Date(y, m - 1, d, 12).getTime()
}

/** «30 октября»; the year only when it is not the current one. */
function dayLabel(value: Date | string | number | null | undefined): string {
  if (value == null) return ""
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) return ""
  return date.toLocaleDateString(currentIntlLocale(), { day: "numeric", month: "long", year: date.getFullYear() === new Date().getFullYear() ? undefined : "numeric" })
}

const toMinor = (major: number | null) => (major === null ? null : Math.round(major * 100))
const toMajor = (minor: number | null | undefined) => (minor === null || minor === undefined ? null : minor / 100)

// ── dialogs ─────────────────────────────────────────────────────────────

type AccountDraft = { id?: string; name: string; currency: string; balance: number | null }

function AccountDialog({ draft, onClose }: { draft: AccountDraft; onClose: () => void }) {
  const t = useT()
  const utils = trpc.useUtils()
  const [form, setForm] = useState(draft)
  const done = () => { void utils.finance.invalidate(); onClose() }
  const create = trpc.finance.accountsCreate.useMutation({ onSuccess: () => { toast.success(t("finance.view.accountAdded")); done() }, onError: (e) => toast.error(e.message) })
  const update = trpc.finance.accountsUpdate.useMutation({ onSuccess: () => { toast.success(t("finance.shared.saved")); done() }, onError: (e) => toast.error(e.message) })
  const busy = create.isPending || update.isPending
  const submit = () => {
    const name = form.name.trim()
    if (!name || busy) return
    const payload = { name, currency: form.currency || "RUB", balance: toMinor(form.balance) ?? 0 }
    if (form.id) update.mutate({ id: form.id, ...payload })
    else create.mutate(payload)
  }
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent className="max-w-md">
        <DialogHeader><DialogTitle>{form.id ? t("finance.view.editAccount") : t("finance.view.newAccount")}</DialogTitle></DialogHeader>
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); submit() }}>
          <Field label={t("finance.shared.name")}>
            <Input className={financeField} autoFocus value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} placeholder={t("finance.view.accountNamePlaceholder")} />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label={t("finance.shared.currency")}><CurrencySelect value={form.currency} onChange={(currency) => setForm((f) => ({ ...f, currency }))} /></Field>
            <Field label={t("finance.view.balance")}>
              <NumberInput className={financeField} value={form.balance} onChange={(balance) => setForm((f) => ({ ...f, balance }))} step={0.01} precision={2} allowEmpty hideSteppers placeholder="0" suffix={form.currency} />
            </Field>
          </div>
          <DialogFooter>
            <Button type="button" size="sm" variant="ghost" onClick={onClose}>{t("common.cancel")}</Button>
            <Button type="submit" size="sm" disabled={!form.name.trim() || busy}>{busy ? t("finance.shared.saving") : form.id ? t("common.save") : t("finance.view.addAccount")}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

type TxDraft = { id?: string; type: TxType; amount: number | null; category: string; note: string; accountId: string; liabilityId?: string; date: string }

/** «Списать с»: an account, or (for an expense) a credit card — then it is a card purchase that adds to its debt. */
const payerValue = (form: TxDraft) => (form.liabilityId ? `card:${form.liabilityId}` : form.accountId ? `acc:${form.accountId}` : "none")

function TransactionDialog({ draft, accounts, onClose }: { draft: TxDraft; accounts: Account[]; onClose: () => void }) {
  const t = useT()
  const utils = trpc.useUtils()
  const [form, setForm] = useState(draft)
  const { data: cards = [] } = trpc.finance.liabilities.list.useQuery({ kind: "credit_card" })
  const done = () => { void utils.finance.invalidate(); onClose() }
  const create = trpc.finance.transactionsCreate.useMutation({ onSuccess: () => { toast.success(t("finance.view.transactionAdded")); done() }, onError: (e) => toast.error(e.message) })
  const update = trpc.finance.transactionsUpdate.useMutation({ onSuccess: () => { toast.success(t("finance.shared.saved")); done() }, onError: (e) => toast.error(e.message) })
  const busy = create.isPending || update.isPending
  const currency = (form.liabilityId ? cards.find((c) => c.id === form.liabilityId)?.currency : accounts.find((a) => a.id === form.accountId)?.currency) ?? ""
  const expense = form.type === "expense"
  const submit = () => {
    const amount = toMinor(form.amount)
    if (!amount || amount <= 0) return toast.error(t("finance.view.amountPositive"))
    if (busy) return
    const payload = {
      type: form.type,
      amount,
      accountId: form.liabilityId && expense ? null : form.accountId || null,
      liabilityId: expense ? form.liabilityId || null : null,
      category: form.category.trim() || null,
      note: form.note.trim() || null,
      date: ymdToMs(form.date),
    }
    if (form.id) update.mutate({ id: form.id, ...payload })
    else create.mutate(payload)
  }
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent className="max-w-lg">
        <DialogHeader><DialogTitle>{form.id ? t("finance.view.editTransaction") : t("finance.view.newTransaction")}</DialogTitle></DialogHeader>
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); submit() }}>
          <SegmentedControl<TxType>
            fullWidth
            aria-label={t("finance.view.txTypeAria")}
            value={form.type}
            onChange={(type) => setForm((f) => ({ ...f, type }))}
            options={(["expense", "income", "transfer"] as const).map((ty) => ({ value: ty, label: t(TX_TYPE_KEY[ty]) }))}
          />
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t("finance.shared.amount")}>
              <NumberInput className={financeField} value={form.amount} onChange={(amount) => setForm((f) => ({ ...f, amount }))} min={0} step={0.01} precision={2} allowEmpty hideSteppers placeholder="0" suffix={currency} aria-label={t("finance.shared.amount")} />
            </Field>
            <Field label={t("finance.shared.date")}>
              <DateField value={form.date} onChange={(date) => setForm((f) => ({ ...f, date: date || toYmd(new Date()) }))} clearable={false} className={financeDateFieldOnDialog} aria-label={t("finance.view.txDateAria")} />
            </Field>
            <Field label={expense ? t("finance.view.payFrom") : t("finance.view.account")}>
              <Select
                value={expense ? payerValue(form) : form.accountId ? `acc:${form.accountId}` : "none"}
                onValueChange={(v) => setForm((f) => ({ ...f, accountId: v.startsWith("acc:") ? v.slice(4) : "", liabilityId: v.startsWith("card:") ? v.slice(5) : "" }))}
              >
                <SelectTrigger className={financeField} aria-label={expense ? t("finance.view.payFrom") : t("finance.view.account")}><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">{t("finance.view.noAccount")}</SelectItem>
                  {accounts.map((a) => <SelectItem key={a.id} value={`acc:${a.id}`}>{a.name}{a.archivedAt ? t("finance.view.archivedParen") : ""}</SelectItem>)}
                  {expense && cards.filter((c) => !c.closed).map((c) => (
                    <SelectItem key={c.id} value={`card:${c.id}`}>
                      {c.status.card ? t("finance.view.cardOptionAvailable", { name: c.name, amount: money(c.status.card.available, c.currency) }) : t("finance.view.cardOption", { name: c.name })}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field label={t("finance.view.category")}>
              <Input className={financeField} value={form.category} onChange={(e) => setForm((f) => ({ ...f, category: e.target.value }))} placeholder={t("finance.view.categoryPlaceholder")} />
            </Field>
          </div>
          <Field label={t("finance.shared.note")}>
            <Input className={financeField} value={form.note} onChange={(e) => setForm((f) => ({ ...f, note: e.target.value }))} placeholder={t("finance.shared.optional")} />
          </Field>
          <DialogFooter>
            <Button type="button" size="sm" variant="ghost" onClick={onClose}>{t("common.cancel")}</Button>
            <Button type="submit" size="sm" disabled={form.amount === null || busy}>{busy ? t("finance.shared.saving") : form.id ? t("common.save") : t("common.add")}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function Field({ label, children, className }: { label: string; children: React.ReactNode; className?: string }) {
  return (
    <div className={cn("space-y-2", className)}>
      <label className="text-meta text-muted-foreground">{label}</label>
      {children}
    </div>
  )
}

// ── view ────────────────────────────────────────────────────────────────

export function FinanceView() {
  const t = useT()
  const utils = trpc.useUtils()
  const [filterAccountId, setFilterAccountId] = useState<string>("")
  const [tab, setTab] = useState<FinanceTab>("overview")
  const [openLiabilityId, setOpenLiabilityId] = useState<string | null>(null)
  const [addingKind, setAddingKind] = useState<LiabilityKind | null>(null)
  const [accountDraft, setAccountDraft] = useState<AccountDraft | null>(null)
  const [txDraft, setTxDraft] = useState<TxDraft | null>(null)
  const [showArchived, setShowArchived] = useState(false)
  const switchTab = (next: FinanceTab) => { setTab(next); setOpenLiabilityId(null); setAddingKind(null) }

  const { data: allAccounts = [], isLoading: accountsLoading } = trpc.finance.accountsList.useQuery({ includeArchived: true })
  const { data: transactions = [], isLoading: txLoading } = trpc.finance.transactionsList.useQuery(filterAccountId ? { accountId: filterAccountId } : {})
  const accounts = useMemo(() => allAccounts.filter((a) => !a.archivedAt), [allAccounts])
  const archived = useMemo(() => allAccounts.filter((a) => a.archivedAt), [allAccounts])
  const accountMap = useMemo(() => new Map(allAccounts.map((a) => [a.id, a])), [allAccounts])
  const { data: cardList = [] } = trpc.finance.liabilities.list.useQuery({ kind: "credit_card", includeClosed: true })
  const cardMap = useMemo(() => new Map(cardList.map((c) => [c.id, c])), [cardList])

  const refresh = () => { void utils.finance.invalidate() }
  const fail = (e: { message: string }) => toast.error(e.message)
  const archive = trpc.finance.accountsArchive.useMutation({ onSuccess: (_d, v) => { refresh(); toast.success(v.archived ? t("finance.view.accountArchived") : t("finance.view.accountRestored")) }, onError: fail })
  const reorder = trpc.finance.accountsReorder.useMutation({ onSuccess: refresh, onError: fail })
  const createTx = trpc.finance.transactionsCreate.useMutation({ onSuccess: () => { refresh(); toast.success(t("finance.view.duplicated")) }, onError: fail })

  const isLoading = accountsLoading || txLoading
  // The account (or card) of an operation is named only in the list of all accounts; inside one account it is the same on every row.
  const showSource = !filterAccountId

  const openNewTx = () => setTxDraft({ type: "expense", amount: null, category: "", note: "", accountId: filterAccountId || accounts[0]?.id || "", date: toYmd(new Date()) })
  const openEditTx = (tx: Transaction) => setTxDraft({
    id: tx.id, type: (tx.type as TxType) || "expense", amount: toMajor(tx.amount), category: tx.category ?? "", note: tx.note ?? "",
    accountId: tx.accountId ?? "", liabilityId: tx.liabilityId ?? "", date: toYmd(new Date(tx.date)),
  })

  const moveAccount = (id: string, delta: -1 | 1) => {
    const ids = accounts.map((a) => a.id)
    const i = ids.indexOf(id)
    const j = i + delta
    if (i < 0 || j < 0 || j >= ids.length) return
    ;[ids[i], ids[j]] = [ids[j]!, ids[i]!]
    reorder.mutate({ ids: [...ids, ...archived.map((a) => a.id)] })
  }

  const deleteAccount = (account: Account) => {
    if (filterAccountId === account.id) setFilterAccountId("")
    void deleteWithUndo({
      label: t("finance.view.accountLabel", { name: account.name }),
      description: t("finance.view.accountKeepsTx"),
      run: async () => { await trpcClient.finance.accountsDelete.mutate({ id: account.id }); refresh() },
      undo: async () => { await trpcClient.finance.accountsRestore.mutate({ id: account.id }) },
      onUndone: refresh,
    })
  }

  const deleteTx = (tx: Transaction) => {
    void deleteWithUndo({
      label: t("finance.view.txLabel", { amount: money(tx.amount, accountMap.get(tx.accountId ?? "")?.currency || "RUB") }),
      run: async () => { await trpcClient.finance.transactionsDelete.mutate({ id: tx.id }); refresh() },
      undo: async () => { await trpcClient.finance.transactionsRestore.mutate({ id: tx.id }) },
      onUndone: refresh,
    })
  }

  const accountActions = (account: Account, index: number): EntityAction[] => {
    const isArchived = Boolean(account.archivedAt)
    return [
      { id: "edit", label: t("finance.shared.edit"), icon: <Pencil className="size-4" />, onSelect: () => setAccountDraft({ id: account.id, name: account.name, currency: account.currency || "RUB", balance: toMajor(account.balance) }) },
      { id: "filter", label: filterAccountId === account.id ? t("finance.view.showAllTx") : t("finance.view.showAccountTx"), icon: <Eye className="size-4" />, onSelect: () => setFilterAccountId((id) => (id === account.id ? "" : account.id)) },
      { id: "tx", label: t("finance.view.addTransaction"), icon: <Plus className="size-4" />, hidden: isArchived, onSelect: () => setTxDraft({ type: "expense", amount: null, category: "", note: "", accountId: account.id, date: toYmd(new Date()) }) },
      { id: "left", label: t("finance.view.moveLeft"), icon: <ArrowUp className="size-4 -rotate-90" />, separator: true, hidden: isArchived, disabled: index === 0, onSelect: () => moveAccount(account.id, -1) },
      { id: "right", label: t("finance.view.moveRight"), icon: <ArrowDown className="size-4 -rotate-90" />, hidden: isArchived, disabled: index === accounts.length - 1, onSelect: () => moveAccount(account.id, 1) },
      isArchived
        ? { id: "unarchive", label: t("finance.view.unarchive"), icon: <RotateCcw className="size-4" />, separator: true, onSelect: () => archive.mutate({ id: account.id, archived: false }) }
        : { id: "archive", label: t("finance.view.archive"), icon: <Archive className="size-4" />, separator: true, onSelect: () => archive.mutate({ id: account.id, archived: true }) },
      { id: "delete", label: t("common.delete"), icon: <Trash2 className="size-4" />, destructive: true, onSelect: () => deleteAccount(account) },
    ]
  }

  const txActions = (tx: Transaction): EntityAction[] => [
    { id: "edit", label: t("finance.shared.edit"), icon: <Pencil className="size-4" />, onSelect: () => openEditTx(tx) },
    {
      id: "duplicate", label: t("finance.view.duplicateToday"), icon: <Copy className="size-4" />,
      onSelect: () => createTx.mutate({ type: tx.type, amount: tx.amount, accountId: tx.accountId && accountMap.get(tx.accountId) ? tx.accountId : null, liabilityId: tx.liabilityId && cardMap.get(tx.liabilityId) && !cardMap.get(tx.liabilityId)!.closed ? tx.liabilityId : null, category: tx.category, note: tx.note, date: Date.now() }),
    },
    { id: "delete", label: t("common.delete"), icon: <Trash2 className="size-4" />, destructive: true, separator: true, onSelect: () => deleteTx(tx) },
  ]

  const renderAccount = (account: Account, index: number) => {
    const active = filterAccountId === account.id
    const actions = accountActions(account, index)
    return (
      <EntityContextMenu key={account.id} actions={actions}>
        <div
          className={cn(
            "group min-w-56 shrink-0 p-4 transition-colors",
            financeTile,
            active ? "bg-fill-2" : "hover:bg-fill-2",
            account.archivedAt && "opacity-70",
          )}
        >
          <div className="flex items-start justify-between gap-2">
            <button type="button" onClick={() => setFilterAccountId((id) => (id === account.id ? "" : account.id))} className="min-w-0 text-left">
              <div className="truncate text-caption font-medium">{account.name}</div>
              <div className="mt-0.5 text-meta text-muted-foreground">{account.currency || "RUB"}{account.archivedAt ? t("finance.view.archivedBadge") : ""}</div>
            </button>
            <EntityMenuButton actions={actions} className="-mr-1 -mt-1" />
          </div>
          <div className="mt-3 whitespace-nowrap text-display font-medium tabular-nums">{money(account.balance ?? 0, account.currency || "RUB")}</div>
        </div>
      </EntityContextMenu>
    )
  }

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <DashboardHeader
        title={t("finance.view.title")}
        nav={FINANCE_TABS.map((id) => ({ id, label: id === "overview" ? t("finance.view.overview") : t("finance.view.liabilities"), active: tab === id, onClick: () => switchTab(id) }))}
        actions={tab !== "overview" ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button type="button" className="dash-header-btn is-primary"><Plus className="h-4 w-4" strokeWidth={2.25} />{t("common.add")}</button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {LIABILITY_KINDS.map((kind) => (
                <DropdownMenuItem key={kind} onSelect={() => { setOpenLiabilityId(null); setAddingKind(kind) }}>{t(`finance.liabilities.addKind.${kind}`)}</DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : (
          <>
            <IconAction label={t("finance.view.newAccount")} onClick={() => setAccountDraft({ name: "", currency: "RUB", balance: null })}><Wallet /></IconAction>
            <DashHeaderNewButton onClick={openNewTx}>{t("finance.view.transaction")}</DashHeaderNewButton>
          </>
        )}
      />

      {tab !== "overview" ? (
        <div className="flex-1 overflow-y-auto p-5">
          <LiabilitiesTab openId={openLiabilityId} onOpenId={setOpenLiabilityId} addingKind={addingKind} onAddingKindChange={setAddingKind} />
        </div>
      ) : (
        <div className="flex-1 space-y-5 overflow-y-auto p-5">
          <LiabilitiesOverview onOpen={(_kind, id) => { setTab("liabilities"); setAddingKind(null); setOpenLiabilityId(id) }} />

          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className={financeSectionTitle}>{t("finance.view.accounts")}</div>
              {allAccounts.length > 0 && (
                <Select value={filterAccountId || "all"} onValueChange={(v) => setFilterAccountId(v === "all" ? "" : v)}>
                  <SelectTrigger className="h-8 w-auto min-w-[10rem] rounded-full border-0 bg-fill-1 px-3 text-meta shadow-none hover:bg-fill-2" aria-label={t("finance.view.filterAria")}><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">{t("finance.view.allAccounts")}</SelectItem>
                    {allAccounts.map((a) => <SelectItem key={a.id} value={a.id}>{a.name}{a.archivedAt ? t("finance.view.archivedParen") : ""}</SelectItem>)}
                  </SelectContent>
                </Select>
              )}
            </div>

            {isLoading ? (
              <div className="py-2 text-caption text-muted-foreground">{t("common.loading")}</div>
            ) : accounts.length === 0 && archived.length === 0 ? (
              <div className={cn("flex items-center gap-3 px-4 py-4 text-caption text-muted-foreground", financeTile)}>
                <Wallet className="size-4 shrink-0" />
                <div className="flex-1">
                  <div className="font-medium text-foreground">{t("finance.view.noAccounts")}</div>
                  <div className="mt-0.5 text-meta">{t("finance.view.noAccountsHint")}</div>
                </div>
                <Button type="button" size="sm" variant="ghost" className="gap-1 rounded-full bg-fill-1 hover:bg-fill-2" onClick={() => setAccountDraft({ name: "", currency: "RUB", balance: null })}><Plus className="size-4" />{t("finance.view.account")}</Button>
              </div>
            ) : (
              <>
                {accounts.length > 0 && <div className="flex gap-3 overflow-x-auto pb-1">{accounts.map(renderAccount)}</div>}
                {archived.length > 0 && (
                  <div className="space-y-2">
                    <button type="button" className="text-meta text-muted-foreground hover:text-foreground" onClick={() => setShowArchived((v) => !v)}>
                      {showArchived ? t("finance.view.hideArchive") : t("finance.view.archiveCount", { count: archived.length })}
                    </button>
                    {showArchived && <div className="flex gap-3 overflow-x-auto pb-1">{archived.map(renderAccount)}</div>}
                  </div>
                )}
              </>
            )}
          </div>

          <div className="space-y-2">
            <div className={financeSectionTitle}>
              {t("finance.view.transactions")}{filterAccountId && accountMap.get(filterAccountId) ? ` · ${accountMap.get(filterAccountId)!.name}` : ""}
            </div>

            {isLoading ? (
              <div className="py-2 text-caption text-muted-foreground">{t("common.loading")}</div>
            ) : transactions.length === 0 ? (
              <div className="flex flex-col items-center justify-center px-4 py-14 text-center">
                <Receipt className="mb-3 size-6 text-muted-foreground" />
                <div className="text-caption font-medium">{t("finance.view.noTransactions")}</div>
                <div className="mt-1 max-w-sm text-meta text-muted-foreground">{t("finance.view.noTransactionsHint")}</div>
                <Button type="button" size="sm" variant="ghost" className="mt-4 gap-1 rounded-full bg-fill-1 hover:bg-fill-2" onClick={openNewTx}><Plus className="size-4" />{t("finance.view.newTransaction")}</Button>
              </div>
            ) : (
              <div>
                {transactions.map((tx, index) => {
                  const account = tx.accountId ? accountMap.get(tx.accountId) : undefined
                  const card = tx.liabilityId ? cardMap.get(tx.liabilityId) : undefined
                  const currency = account?.currency || card?.currency || "RUB"
                  const type = (tx.type as TxType) || "expense"
                  const label = tx.category?.trim() || tx.note?.trim() || (TX_TYPE_KEY[type] ? t(TX_TYPE_KEY[type]) : t("finance.view.transaction"))
                  const actions = txActions(tx)
                  const note = tx.note?.trim()
                  const day = toYmd(new Date(tx.date))
                  const newDay = index === 0 || day !== toYmd(new Date(transactions[index - 1]!.date))
                  const source = showSource ? (account?.name ?? (card ? t("finance.view.byCard", { name: card.name }) : "")) : ""
                  return (
                    <div key={tx.id}>
                      {newDay && <div className={cn(financeSectionTitle, "px-3 pb-1 text-meta", index > 0 ? "pt-4" : "pt-1")}>{dayLabel(tx.date)}</div>}
                      <EntityContextMenu actions={actions}>
                        <div className={cn(financeRow, "cursor-default")} onDoubleClick={() => openEditTx(tx)}>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2">
                              <div className="truncate text-caption font-medium">{label}</div>
                              {tx.category?.trim() && note && note !== tx.category?.trim() && <div className="truncate text-meta text-muted-foreground">{note}</div>}
                            </div>
                            {source && <div className="truncate text-meta text-muted-foreground">{source}</div>}
                          </div>
                          <div className="shrink-0 text-caption font-medium tabular-nums">
                            {type === "income" ? "+" : type === "expense" ? "−" : ""}{money(tx.amount, currency)}
                          </div>
                          <EntityMenuButton actions={actions} className="opacity-0 transition-opacity focus-visible:opacity-100 group-hover:opacity-100 data-[state=open]:opacity-100" />
                        </div>
                      </EntityContextMenu>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {accountDraft && <AccountDialog key={accountDraft.id ?? "new"} draft={accountDraft} onClose={() => setAccountDraft(null)} />}
      {txDraft && <TransactionDialog key={txDraft.id ?? "new"} draft={txDraft} accounts={allAccounts} onClose={() => setTxDraft(null)} />}
    </div>
  )
}
