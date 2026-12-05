import { useMemo, useState } from "react"
import type { OpenAICompatibleTestResult } from "../../../shared/openai-compatible"
import { AlertCircle, CheckCircle2, Loader2, Search } from "../../icons/gora"
import { Button } from "../../components/ui/button"
import { Checkbox } from "../../components/ui/checkbox"
import { Input } from "../../components/ui/input"
import { currentIntlLocale, useT } from "../../lib/i18n"
import { cn } from "../../lib/utils"

const RENDER_LIMIT = 300

/** The model ids a provider lists, as a searchable checklist: which of them Gora offers. */
export function ModelChecklist({ models, selected, onChange, disabled }: {
  /** Everything the server lists. */
  models: readonly string[]
  selected: readonly string[]
  onChange: (ids: string[]) => void
  disabled?: boolean
}) {
  const t = useT()
  const [query, setQuery] = useState("")
  const [selectedOnly, setSelectedOnly] = useState(false)
  const chosen = useMemo(() => new Set(selected), [selected])
  // Chosen ids the server no longer lists (typed by hand, renamed upstream) stay visible so they can be unticked.
  const all = useMemo(() => [...new Set([...models, ...selected])], [models, selected])
  const needle = query.trim().toLowerCase()
  const visible = useMemo(() => all.filter(id => (!needle || id.toLowerCase().includes(needle)) && (!selectedOnly || chosen.has(id))), [all, needle, selectedOnly, chosen])
  const shown = visible.slice(0, RENDER_LIMIT)
  const toggle = (id: string) => onChange(chosen.has(id) ? selected.filter(value => value !== id) : [...selected, id])
  const selectVisible = () => onChange([...new Set([...selected, ...visible])])
  const clearVisible = () => { const drop = new Set(visible); onChange(selected.filter(id => !drop.has(id))) }
  if (!all.length) return <p className="text-meta text-muted-foreground">{t("providersPage.checklist.empty")}</p>
  return <div className="space-y-2 min-w-0">
    <div className="flex items-center gap-2">
      <label className="relative flex-1 min-w-0">
        <Search aria-hidden="true" className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <Input value={query} onChange={event => setQuery(event.target.value)} placeholder={t("providersPage.checklist.search")} aria-label={t("providersPage.checklist.search")} className="h-7 pl-7 text-meta" disabled={disabled} autoComplete="off" spellCheck={false} />
      </label>
      <div className="provider-method-tabs flex shrink-0 items-center rounded-md bg-muted p-0.5" role="group">
        {([false, true] as const).map(only => <button key={String(only)} type="button" aria-pressed={selectedOnly === only} onClick={() => setSelectedOnly(only)}
          className={cn("h-6 rounded-sm px-2 text-meta font-medium transition-colors", selectedOnly === only ? "bg-background text-foreground shadow-soft" : "text-muted-foreground hover:text-foreground")}>
          {t(only ? "providersPage.checklist.selectedOnly" : "providersPage.checklist.all")}
        </button>)}
      </div>
    </div>
    <div className="max-h-56 overflow-y-auto rounded-md border border-hairline" role="group" aria-label={t("providersPage.checklist.count", { selected: selected.length, total: all.length })}>
      {shown.length === 0 ? <p className="px-3 py-4 text-center text-meta text-muted-foreground">{t("providersPage.checklist.noMatches")}</p> : shown.map(id => <label key={id} className="flex cursor-pointer items-center gap-2 px-2.5 py-1.5 text-meta hover:bg-muted/50">
        <Checkbox checked={chosen.has(id)} onCheckedChange={() => toggle(id)} disabled={disabled} />
        <span className="min-w-0 flex-1 truncate font-mono" title={id}>{id}</span>
      </label>)}
      {visible.length > shown.length && <p className="border-t border-hairline px-3 py-1.5 text-meta text-muted-foreground">{t("providersPage.checklist.truncated", { count: shown.length })}</p>}
    </div>
    <div className="flex items-center justify-between gap-2 text-meta text-muted-foreground">
      <span>{t("providersPage.checklist.count", { selected: selected.length, total: all.length })}</span>
      <span className="flex gap-1">
        <Button type="button" size="sm" variant="ghost" className="h-6 px-2" onClick={selectVisible} disabled={disabled || !visible.length}>{t("providersPage.checklist.selectVisible")}</Button>
        <Button type="button" size="sm" variant="ghost" className="h-6 px-2" onClick={clearVisible} disabled={disabled || !visible.some(id => chosen.has(id))}>{t("providersPage.checklist.clearVisible")}</Button>
      </span>
    </div>
  </div>
}

function seconds(ms: number): string {
  return new Intl.NumberFormat(currentIntlLocale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(Math.max(0.1, ms / 1000))
}

/** The result of «Проверить»: one line, green or red, with the time. */
export function TestResultLine({ result, pending }: { result: OpenAICompatibleTestResult | null; pending?: boolean }) {
  const t = useT()
  if (pending) return <p role="status" className="flex items-center gap-2 text-meta text-muted-foreground"><Loader2 className="size-3.5 animate-spin" />{t("providersPage.addDialog.checking")}</p>
  if (!result) return null
  if (result.ok) {
    const text = result.models.length
      ? t("providersPage.test.ok", { models: t("providersPage.models", { count: result.models.length }), seconds: seconds(result.ms) })
      : t("providersPage.test.okEmpty", { seconds: seconds(result.ms) })
    return <p role="status" className="flex items-start gap-2 text-meta text-positive"><CheckCircle2 className="mt-px size-3.5 shrink-0" /><span>{text}{result.usedStoredKey ? ` · ${t("providersPage.test.usedStoredKey")}` : ""}</span></p>
  }
  const key = { unauthorized: "unauthorized", "not-found": "notFound", timeout: "timeout", unreachable: "unreachable", redirect: "redirect", "too-large": "tooLarge", "invalid-response": "invalidResponse", "http-error": "httpError" }[result.code]
  return <p role="alert" className="flex items-start gap-2 break-words text-meta text-negative"><AlertCircle className="mt-px size-3.5 shrink-0" /><span>{t(`providersPage.test.${key}`, { status: result.status ?? "" })}</span></p>
}
