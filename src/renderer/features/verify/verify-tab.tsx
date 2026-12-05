"use client"

import { memo, useEffect, useMemo, useRef, useState } from "react"
import { toast } from "sonner"
import { IconAction } from "../../components/ui/icon-action"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../components/ui/select"
import { ChevronDown, ChevronRight, Copy, Loader2, RotateCcw, Trash2, Zap } from "../../icons/gora"
import { useT } from "../../lib/i18n"
import { trpc } from "../../lib/trpc"
import { cn } from "../../lib/utils"
import { agoOf, branchShown, counts, durationOf, failedCount, filterRows, hasSavings, presentStatuses, splitRows, STATUS_DOT, tokensText, yamlSnippet, type Filters, type VerifyRowStatus, type VerifyRowView } from "./verify-model"

const STATUS_ORDER: VerifyRowStatus[] = ["fail", "timeout", "flaky", "stale", "pass", "running", "never"]
const ALL = "__all"

type Translate = ReturnType<typeof useT>

/** Ages as text: the full phrase for tooltips, the short one («14 мин») for rows. */
function useAgo() {
  const t = useT()
  const word = (at: number | null, short: boolean) => {
    const ago = agoOf(at, Date.now())
    if (!ago) return ""
    return t(`macDock.verify.${short ? "agoShort" : "ago"}.${ago.key}`, { n: ago.n })
  }
  return { full: (at: number | null) => word(at, false), short: (at: number | null) => word(at, true) }
}

function durationWord(t: Translate, ms: number | null): string {
  const d = durationOf(ms)
  return d ? t(`macDock.verify.dur.${d.key}`, { n: d.n }) : ""
}

function copy(text: string, done: string) {
  void navigator.clipboard?.writeText(text).then(() => toast.success(done)).catch(() => {})
}

/** A status as a small mark with its name on it (tooltip and accessible name): shape and tint, never tint alone. */
function Dot({ status }: { status: VerifyRowStatus }) {
  const t = useT()
  const label = t(`macDock.verify.status.${status}`)
  return <span role="img" aria-label={label} title={label} className={cn("h-2 w-2 flex-shrink-0 rounded-full", STATUS_DOT[status], status === "running" && "animate-pulse")} data-status={status} />
}

function CodeBox({ text, copyLabel, copied, scrollToEnd, testId, className }: { text: string; copyLabel: string; copied: string; scrollToEnd?: boolean; testId?: string; className?: string }) {
  const ref = useRef<HTMLPreElement>(null)
  // a failure sits at the end of a log: open it scrolled there
  useEffect(() => { const el = ref.current; if (scrollToEnd && el) el.scrollTop = el.scrollHeight }, [text, scrollToEnd])
  return (
    <div className="relative min-w-0">
      {/* 14 lines of 16px + padding + border: the last visible line is never cut in half */}
      <pre ref={ref} className={cn("max-h-[238px] overflow-auto whitespace-pre rounded-md border border-hairline bg-muted/40 py-1.5 pl-2 pr-8 font-mono text-[11px] leading-4 text-foreground", className)} data-testid={testId}>{text}</pre>
      <IconAction label={copyLabel} size="sm" side="left" className="absolute right-1 top-1" onClick={() => copy(text, copied)}><Copy /></IconAction>
    </div>
  )
}

function EvidenceTail({ chatId, runId }: { chatId: string; runId: string }) {
  const t = useT()
  const q = trpc.verify.evidenceTail.useQuery({ chatId, runId })
  if (q.isLoading) return <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />
  const text = q.data?.text
  return text
    ? <CodeBox text={text} scrollToEnd copyLabel={t("macDock.verify.copyLog")} copied={t("macDock.verify.copied")} testId="verify-log" />
    : <p className="text-meta text-muted-foreground">{t("macDock.verify.noLog")}</p>
}

function CheckRow({ row, chatId, open, onToggle, onChanged }: { row: VerifyRowView; chatId: string; open: boolean; onToggle: () => void; onChanged: () => void }) {
  const t = useT()
  const ago = useAgo()
  const [picked, setPicked] = useState<string | null>(null)
  const rerun = trpc.verify.rerun.useMutation({
    onSuccess: (out) => { toast[out.passed ? "success" : "error"](t(out.passed ? "macDock.verify.rerunDone" : "macDock.verify.rerunFailed")); onChanged() },
  })
  const reset = trpc.verify.invalidate.useMutation({ onSuccess: onChanged })
  const shownRun = picked && row.history.some((h) => h.runId === picked) ? picked : row.runId
  const shownAt = row.history.find((h) => h.runId === shownRun)?.at ?? row.lastRunAt
  const saved = Math.round(row.savedMs / 60_000)
  return (
    <li className="@container relative min-w-0 border-b border-hairline last:border-b-0" data-testid="verify-row" data-status={row.status}>
      <div className="group flex h-7 min-w-0 items-center hover:bg-accent/50 focus-within:bg-accent/50">
        <button type="button" onClick={onToggle} aria-expanded={open} className="flex h-full min-w-0 flex-1 items-center gap-2 px-2 text-left focus-visible:outline-none">
          {open ? <ChevronDown className="h-3 w-3 flex-shrink-0 text-muted-foreground" /> : <ChevronRight className="h-3 w-3 flex-shrink-0 text-muted-foreground" />}
          <Dot status={row.status} />
          {row.adhoc ? (
            <span className="min-w-0 flex-1 truncate font-mono text-meta text-foreground" title={row.command}>{row.command}</span>
          ) : (
            <>
              <span className="min-w-0 max-w-[40%] flex-shrink-0 truncate text-body font-medium text-foreground">{row.id}</span>
              <span className="hidden min-w-[6ch] flex-1 truncate font-mono text-meta text-muted-foreground @[340px]:block" title={row.command}>{row.command}</span>
              <span className="flex-1 @[340px]:hidden" />
            </>
          )}
          {row.hits > 0 ? (
            <span className="flex flex-shrink-0 items-center gap-0.5 text-meta text-muted-foreground" title={t("macDock.verify.hitsTitle", { n: row.hits, minutes: saved })}>
              <Zap className="h-3 w-3" />{row.hits}
            </span>
          ) : null}
          <span className="flex-shrink-0 text-meta text-muted-foreground" title={row.lastRunAt ? ago.full(row.lastRunAt) : undefined}>{row.lastRunAt ? ago.short(row.lastRunAt) : t(`macDock.verify.status.${row.status}`)}</span>
          {row.durationMs !== null ? <span className="hidden flex-shrink-0 text-meta text-muted-foreground @[420px]:inline">{durationWord(t, row.durationMs)}</span> : null}
        </button>
        {/* open: part of the row; closed: floats over its right edge on hover or focus, so the line never shifts */}
        <div className={cn("flex flex-shrink-0 items-center gap-0.5 pr-1", open ? "" : "absolute right-1 top-0.5 hidden rounded-md bg-background group-focus-within:flex group-hover:flex")}>
          {row.defined ? (
            <IconAction label={rerun.isPending ? t("macDock.verify.rerunning") : t("macDock.verify.rerun")} size="sm" disabled={rerun.isPending} onClick={() => rerun.mutate({ chatId, checkId: row.id })} data-testid="verify-rerun">
              {rerun.isPending ? <Loader2 className="animate-spin" /> : <RotateCcw />}
            </IconAction>
          ) : null}
          <IconAction label={t("macDock.verify.resetCache")} size="sm" disabled={reset.isPending} onClick={() => reset.mutate({ chatId, checkIds: [row.id] })} data-testid="verify-reset"><Trash2 /></IconAction>
          {row.adhoc ? <IconAction label={t("macDock.verify.addToYaml")} size="sm" onClick={() => copy(yamlSnippet(row), t("macDock.verify.copied"))}><Copy /></IconAction> : null}
        </div>
      </div>
      {open ? (
        <div className="flex min-w-0 flex-col gap-1.5 px-3 pb-2 pl-8">
          <p className="text-meta text-muted-foreground">
            {[
              row.inputCount ? t("macDock.verify.inputs", { n: row.inputCount }) : "",
              row.branch,
              row.flaky7d > 0 ? t("macDock.verify.flakyCount", { n: row.flaky7d }) : "",
            ].filter(Boolean).join(" · ") || t(`macDock.verify.status.${row.status}`)}
          </p>
          {row.adhoc ? <p className="break-all font-mono text-meta text-muted-foreground">{row.command}</p> : null}
          {row.history.length > 1 ? (
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="text-[11px] text-muted-foreground">{t("macDock.verify.history")}</span>
              {row.history.map((h) => {
                const branch = branchShown(h.branch, row.branch)
                return (
                  <button key={h.runId} type="button" title={h.runId} onClick={() => setPicked(h.runId)} aria-pressed={h.runId === shownRun}
                    className={cn("flex min-w-0 items-center gap-2 rounded-sm px-1 py-0.5 text-left text-meta text-muted-foreground hover:bg-accent/50", h.runId === shownRun && "bg-accent/50 text-foreground")}>
                    <Dot status={(h.status === "timeout" ? "timeout" : h.status) as VerifyRowStatus} />
                    <span title={ago.full(h.at)}>{ago.short(h.at)}</span>
                    <span>{durationWord(t, h.durationMs)}</span>
                    {branch ? <span className="min-w-0 truncate font-mono">{branch}</span> : null}
                  </button>
                )
              })}
            </div>
          ) : null}
          {shownRun ? (
            <div className="flex min-w-0 flex-col gap-1">
              <span className="text-[11px] text-muted-foreground">{t("macDock.verify.logAt", { ago: ago.full(shownAt) })}</span>
              <EvidenceTail chatId={chatId} runId={shownRun} />
            </div>
          ) : null}
        </div>
      ) : null}
    </li>
  )
}

function NoFile({ chatId, warnings }: { chatId: string; warnings: string[] }) {
  const t = useT()
  const suggest = trpc.verify.suggest.useQuery({ chatId })
  return (
    <div className="flex min-w-0 flex-col gap-1.5 rounded-md border border-hairline px-3 py-2" data-testid="verify-nofile">
      <p className="text-body font-medium text-foreground">{t("macDock.verify.noFile")}</p>
      <p className="text-meta text-muted-foreground">{t("macDock.verify.noFileHint")}</p>
      {warnings.length ? <p className="whitespace-pre-wrap break-words text-meta text-muted-foreground">{t("macDock.verify.warnings")}: {warnings.join("; ")}</p> : null}
      {suggest.isLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" /> : null}
      {suggest.data?.yaml ? <CodeBox text={suggest.data.yaml} copyLabel={t("macDock.verify.copy")} copied={t("macDock.verify.copied")} /> : null}
    </div>
  )
}

const triggerClass = "h-6 w-auto min-w-0 max-w-[45%] gap-1 rounded-md px-1.5 py-0 text-meta shadow-none"

/** «Проверки»: what the verification ledger holds for the project, and the time and tokens it saved. */
export const VerifyTab = memo(function VerifyTab({ chatId }: { chatId: string }) {
  const t = useT()
  const utils = trpc.useUtils()
  const q = trpc.verify.overview.useQuery({ chatId }, { refetchInterval: 8_000 })
  const [filters, setFilters] = useState<Filters>({ status: "all", branch: "", owner: null })
  const [openId, setOpenId] = useState<string | null>(null)
  const [adhocOpen, setAdhocOpen] = useState(false)
  const data = q.data
  const rows = useMemo(() => (data ? filterRows(data.rows as VerifyRowView[], filters) : []), [data, filters])
  const { checks, adhoc } = useMemo(() => splitRows(rows), [rows])
  const changed = () => void utils.verify.overview.invalidate({ chatId })

  if (q.isError) return <p className="p-3 text-meta text-muted-foreground">{t("macDock.verify.loadError")}</p>
  if (!data) return <div className="flex justify-center p-4"><Loader2 className="h-4 w-4 animate-spin text-muted-foreground" /></div>
  const all = data.rows as VerifyRowView[]
  const { ok, total } = counts(all)
  const failed = failedCount(all)
  const savedLine = t("macDock.verify.saved", { minutes: Math.max(data.stats.savedMs > 0 ? 1 : 0, Math.round(data.stats.savedMs / 60_000)), tokens: tokensText(data.stats.tokensEst), rate: data.stats.hitRatePct })
  const statuses = STATUS_ORDER.filter((s) => presentStatuses(all).includes(s))
  const showStatus = statuses.length > 1
  const showBranch = data.branches.length > 1
  const showTask = data.owners.includes(chatId)
  const showFilters = all.length > 0 && (showStatus || showBranch || showTask)
  const rowProps = (row: VerifyRowView) => ({ row, chatId, open: openId === row.id, onToggle: () => setOpenId(openId === row.id ? null : row.id), onChanged: changed })

  return (
    <div className="flex h-full min-h-0 flex-col gap-2 overflow-y-auto p-2" data-testid="verify-tab">
      {hasSavings(data.stats) || total > 0 ? (
        <div className="flex min-w-0 flex-nowrap items-center justify-between gap-2">
          {hasSavings(data.stats)
            ? <p className="min-w-0 truncate text-meta text-muted-foreground" title={`${savedLine}. ${t("macDock.verify.savedTitle")}`} data-testid="verify-saved">{savedLine}</p>
            : <span />}
          {total > 0 ? (
            <span className="flex flex-shrink-0 items-center gap-1 text-meta text-muted-foreground" title={failed > 0 ? `${t("macDock.verify.failedTitle", { n: failed })}. ${t("macDock.verify.countTitle", { ok, total })}` : t("macDock.verify.countTitle", { ok, total })}>
              <Dot status={failed > 0 ? "fail" : "pass"} />
              {failed > 0 ? `${failed} · ` : ""}{ok}/{total}
            </span>
          ) : null}
        </div>
      ) : null}
      {showFilters ? (
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          {showStatus ? (
            <Select value={filters.status} onValueChange={(v) => setFilters({ ...filters, status: v as Filters["status"] })}>
              <SelectTrigger aria-label={t("macDock.verify.filterAll")} className={triggerClass}><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{t("macDock.verify.filterAll")}</SelectItem>
                {statuses.map((s) => <SelectItem key={s} value={s}><span className="flex items-center gap-1.5"><Dot status={s} />{t(`macDock.verify.status.${s}`)}</span></SelectItem>)}
              </SelectContent>
            </Select>
          ) : null}
          {showBranch ? (
            <Select value={filters.branch || ALL} onValueChange={(v) => setFilters({ ...filters, branch: v === ALL ? "" : v })}>
              <SelectTrigger aria-label={t("macDock.verify.filterBranch")} className={triggerClass}><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>{t("macDock.verify.filterBranch")}</SelectItem>
                {data.branches.map((b) => <SelectItem key={b} value={b}>{b}</SelectItem>)}
              </SelectContent>
            </Select>
          ) : null}
          {showTask ? (
            <button type="button" aria-pressed={filters.owner === chatId} title={t("macDock.verify.thisTaskTitle")} onClick={() => setFilters({ ...filters, owner: filters.owner ? null : chatId })}
              className={cn("h-6 rounded-md border px-2 text-meta", filters.owner ? "border-primary bg-primary/10 text-primary" : "border-input text-foreground hover:bg-accent/50")}>
              {t("macDock.verify.thisTask")}
            </button>
          ) : null}
        </div>
      ) : null}
      {!data.hasChecksFile ? <NoFile chatId={chatId} warnings={data.warnings} /> : null}
      {data.hasChecksFile && checks.length === 0 && adhoc.length === 0 ? <p className="p-2 text-meta text-muted-foreground">{t("macDock.verify.empty")}</p> : null}
      {checks.length > 0 ? <ul className="min-w-0 rounded-md border border-hairline">{checks.map((row) => <CheckRow key={row.id} {...rowProps(row)} />)}</ul> : null}
      {adhoc.length > 0 ? (
        <div className="flex min-w-0 flex-col gap-1">
          <button type="button" onClick={() => setAdhocOpen(!adhocOpen)} aria-expanded={adhocOpen} title={t("macDock.verify.adhocHint")} className="flex h-6 items-center gap-1 text-left text-meta text-muted-foreground hover:text-foreground">
            {adhocOpen ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
            {t("macDock.verify.adhoc")} · {adhoc.length}
          </button>
          {adhocOpen ? <ul className="min-w-0 rounded-md border border-hairline">{adhoc.map((row) => <CheckRow key={row.id} {...rowProps(row)} />)}</ul> : null}
        </div>
      ) : null}
    </div>
  )
})
