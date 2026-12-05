import { useMemo, useState } from "react"
import type { OpenAICompatibleTestResult } from "../../../shared/openai-compatible"
import { CUSTOM_PRESET_ID, PROVIDER_PRESETS, keyLooksUnusual, type ProviderPreset } from "../../../shared/provider-presets"
import type { ProviderRowKind } from "../../../shared/provider-rows"
import { ArrowLeft, ExternalLink, Loader2, Plus, Search } from "../../icons/gora"
import { Button } from "../../components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../../components/ui/dialog"
import { Input } from "../../components/ui/input"
import { Textarea } from "../../components/ui/textarea"
import { useT } from "../../lib/i18n"
import { trpc } from "../../lib/trpc"
import { cn } from "../../lib/utils"
import { buildOpenAICompatibleInput } from "./openai-compatible-providers"
import { ModelChecklist, TestResultLine } from "./provider-parts"
import { providerTile } from "./provider-visuals"

type BuiltinKind = Extract<ProviderRowKind, "claude" | "codex" | "kimi" | "cursor">
// Search keywords below are matched against what the owner types in either language.
const ACCOUNT_PROVIDERS: Array<{ kind: BuiltinKind; id: string; name: string; keywords: string }> = [
  { kind: "claude", id: "claude-code", name: "Claude", keywords: "anthropic claude code подписка" }, // i18n-ignore: search keywords
  { kind: "codex", id: "codex", name: "ChatGPT / Codex", keywords: "openai chatgpt codex подписка" }, // i18n-ignore: search keywords
  { kind: "kimi", id: "kimi", name: "Kimi", keywords: "moonshot kimi code" },
  { kind: "cursor", id: "cursor", name: "Cursor", keywords: "cursor agent" },
]
/** Past this many listed models nothing is ticked for the owner: «all of them» is rarely what they want. */
const TICK_ALL_UP_TO = 12

const uniqueLines = (text: string) => [...new Set(text.split(/\r?\n/).map(line => line.trim()).filter(Boolean))]

function PresetTile({ label, hint, row, onClick }: { label: string; hint?: string; row: Parameters<typeof providerTile>[0]; onClick: () => void }) {
  const tile = providerTile(row)
  return <button type="button" onClick={onClick} className="flex min-w-0 items-center gap-2.5 rounded-lg border border-hairline px-2.5 py-2 text-left transition-colors hover:border-hairline-strong hover:bg-muted/50">
    <span className={cn("flex size-7 shrink-0 items-center justify-center rounded-md", tile.className)}>{tile.icon}</span>
    <span className="flex min-w-0 flex-col"><span className="truncate text-caption font-medium">{label}</span>{hint && <span className="truncate text-meta text-muted-foreground">{hint}</span>}</span>
  </button>
}

/**
 * «+ Добавить провайдера»: pick a service, its address fills in, paste a key,
 * «Проверить» (nothing is saved), tick the models, «Добавить». Subscription
 * services hand over to their own drawer, which already holds their sign-in.
 */
export function AddProviderDialog({ open, onOpenChange, onCreated, onPickBuiltin }: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** A provider was saved; `preset` is the one it started from. */
  onCreated: (id: string, preset: ProviderPreset | null) => void
  onPickBuiltin: (providerId: string) => void
}) {
  const [preset, setPreset] = useState<ProviderPreset | typeof CUSTOM_PRESET_ID | null>(null)
  const close = (next: boolean) => { onOpenChange(next); if (!next) setTimeout(() => setPreset(null), 150) }
  return <Dialog open={open} onOpenChange={close}>
    <DialogContent className="w-[640px] gap-3 p-5" aria-describedby={undefined}>
      {preset === null
        ? <PickStep onPreset={setPreset} onBuiltin={id => { close(false); onPickBuiltin(id) }} />
        : <FormStep key={typeof preset === "string" ? preset : preset.id} preset={preset} onBack={() => setPreset(null)} onCancel={() => close(false)}
            onCreated={(id, used) => { close(false); onCreated(id, used) }} />}
    </DialogContent>
  </Dialog>
}

export function PickStep({ onPreset, onBuiltin }: { onPreset: (preset: ProviderPreset | typeof CUSTOM_PRESET_ID) => void; onBuiltin: (providerId: string) => void }) {
  const t = useT()
  const [query, setQuery] = useState("")
  const needle = query.trim().toLowerCase()
  const match = (...parts: Array<string | undefined>) => !needle || parts.some(part => part?.toLowerCase().includes(needle))
  const accounts = ACCOUNT_PROVIDERS.filter(item => match(item.name, item.keywords))
  const keys = PROVIDER_PRESETS.filter(item => item.group === "key" && match(item.name, item.keywords, item.id))
  const servers = PROVIDER_PRESETS.filter(item => item.group === "own-server" && match(item.name, item.keywords, item.id))
  // i18n-ignore: search keywords
  const customShown = match(t("providersPage.addDialog.custom"), "custom url other другой адрес openai compatible")
  const nothing = !accounts.length && !keys.length && !servers.length && !customShown
  const group = (title: string, children: React.ReactNode) => <section className="space-y-1.5"><h3 className="text-meta font-medium text-muted-foreground">{title}</h3><div className="grid grid-cols-3 gap-1.5">{children}</div></section>
  return <>
    <DialogHeader className="space-y-1 text-left">
      <DialogTitle className="text-body font-semibold">{t("providersPage.addDialog.title")}</DialogTitle>
      <DialogDescription className="text-meta text-muted-foreground">{t("providersPage.addDialog.description")}</DialogDescription>
    </DialogHeader>
    <label className="relative block">
      <Search aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
      <Input autoFocus value={query} onChange={event => setQuery(event.target.value)} placeholder={t("providersPage.addDialog.search")} aria-label={t("providersPage.addDialog.search")} className="h-8 pl-8 text-meta" autoComplete="off" spellCheck={false} />
    </label>
    <div className="max-h-[520px] space-y-4 overflow-y-auto pr-1">
      {accounts.length > 0 && group(t("providersPage.addDialog.groupAccount"), accounts.map(item => <PresetTile key={item.id} label={item.name} hint={t(item.kind === "cursor" ? "providersPage.addDialog.hintKey" : "providersPage.addDialog.hintSubscription")} row={{ kind: item.kind, name: item.name }} onClick={() => onBuiltin(item.id)} />))}
      {(keys.length > 0 || customShown) && group(t("providersPage.addDialog.groupKey"), keys.map(item => <PresetTile key={item.id} label={item.name} hint={t("providersPage.addDialog.hintKey")} row={{ kind: "compatible", name: item.name, presetId: item.id, hasApiKey: true }} onClick={() => onPreset(item)} />))}
      {(servers.length > 0 || customShown) && group(t("providersPage.addDialog.groupServer"), <>
        {servers.map(item => <PresetTile key={item.id} label={item.name} row={{ kind: "compatible", name: item.name, presetId: item.id }} onClick={() => onPreset(item)} />)}
        {customShown && <PresetTile label={t("providersPage.addDialog.custom")} row={{ kind: "compatible", monogram: "+" }} onClick={() => onPreset(CUSTOM_PRESET_ID)} />}
      </>)}
      {nothing && <p className="py-6 text-center text-meta text-muted-foreground">{t("providersPage.addDialog.noMatches")}</p>}
    </div>
  </>
}

export function FormStep({ preset, onBack, onCancel, onCreated }: {
  preset: ProviderPreset | typeof CUSTOM_PRESET_ID
  onBack: () => void
  onCancel: () => void
  onCreated: (id: string, preset: ProviderPreset | null) => void
}) {
  const t = useT()
  const utils = trpc.useUtils()
  const test = trpc.openaiCompatible.test.useMutation()
  const save = trpc.openaiCompatible.save.useMutation()
  const real = typeof preset === "string" ? null : preset
  const [name, setName] = useState(real?.name ?? "")
  const [baseUrl, setBaseUrl] = useState(real?.baseUrl ?? "")
  const [apiKey, setApiKey] = useState("")
  const [needsKey, setNeedsKey] = useState(!real?.keyOptional)
  const [result, setResult] = useState<OpenAICompatibleTestResult | null>(null)
  const [selected, setSelected] = useState<string[]>([])
  const [manual, setManual] = useState("")
  const [manualOpen, setManualOpen] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const listed = useMemo(() => result?.ok ? result.models.map(model => model.id) : [], [result])
  const manualIds = uniqueLines(manual)
  const chosen = [...new Set([...selected, ...manualIds])]
  const redact = (text: string) => apiKey ? text.split(apiKey.trim()).join(t("settingsGeneral.compatible.hidden")) : text
  const unusual = keyLooksUnusual(real ?? undefined, apiKey)
  const busy = test.isPending || save.isPending

  const check = async () => {
    setError(null); setResult(null)
    try {
      const outcome = await test.mutateAsync({ baseUrl: baseUrl.trim(), ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}) })
      setResult(outcome)
      if (outcome.ok) setSelected(outcome.models.length <= TICK_ALL_UP_TO ? outcome.models.map(model => model.id) : [])
      else if (outcome.code === "not-found") setManualOpen(true)
    } catch {
      setError(t("providersPage.addDialog.errors.urlInvalid"))
    }
  }
  const submit = async () => {
    setError(null)
    try {
      if (!name.trim()) throw new Error(t("providersPage.addDialog.errors.nameRequired"))
      if (result?.ok && result.models.length && !chosen.length) throw new Error(t("providersPage.addDialog.errors.noModel"))
      const filter = result?.ok && result.models.length ? (chosen.length < listed.length || chosen.some(id => !listed.includes(id)) ? { mode: "only" as const, ids: chosen } : { mode: "all" as const, ids: [] }) : undefined
      const input = buildOpenAICompatibleInput(undefined, {
        name, baseUrl, apiKey, clearKey: false, modelsText: chosen.join("\n"), defaultModel: "", enabled: true,
        ...(filter ? { modelFilter: filter } : {}), presetId: real?.id ?? null,
      })
      const saved = await save.mutateAsync(input)
      await Promise.all([utils.openaiCompatible.list.invalidate(), utils.openaiCompatible.models.invalidate(), utils.providers.list.invalidate(), utils.providers.status.invalidate(), utils.models.catalog.invalidate()])
      onCreated(saved.id, real)
    } catch (reason) {
      setError(redact(reason instanceof Error ? reason.message : t("settingsGeneral.compatible.errors.requestFailed")))
    }
  }

  return <>
    <DialogHeader className="space-y-1 text-left">
      <div className="flex items-center gap-2">
        <button type="button" onClick={onBack} aria-label={t("providersPage.addDialog.back")} className="-ml-1 flex size-6 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"><ArrowLeft className="size-4" /></button>
        <DialogTitle className="text-body font-semibold">{real?.name ?? t("providersPage.addDialog.custom")}</DialogTitle>
      </div>
      <DialogDescription className="sr-only">{t("providersPage.addDialog.description")}</DialogDescription>
    </DialogHeader>
    <fieldset disabled={save.isPending} className="min-w-0 space-y-3">
      <div className="grid grid-cols-[1fr_1.6fr] gap-2">
        <label className="block space-y-1 text-meta">{t("providersPage.addDialog.name")}<Input value={name} onChange={event => setName(event.target.value)} autoComplete="off" /></label>
        <label className="block space-y-1 text-meta">{t("providersPage.addDialog.baseUrl")}<Input value={baseUrl} onChange={event => { setBaseUrl(event.target.value); setResult(null) }} placeholder={t("providersPage.addDialog.baseUrlPlaceholder")} className="font-mono" autoComplete="off" spellCheck={false} /></label>
      </div>
      {needsKey ? <div className="space-y-1">
        <div className="flex items-center justify-between text-meta"><label htmlFor="add-provider-key">{t("providersPage.addDialog.key")}</label>
          {real?.docsUrl && <a href={real.docsUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-muted-foreground hover:text-foreground">{t("providersPage.addDialog.getKey")}<ExternalLink className="size-3" /></a>}
        </div>
        <Input id="add-provider-key" type="password" value={apiKey} onChange={event => { setApiKey(event.target.value); setResult(null) }} placeholder={real?.keyHint ?? t("providersPage.addDialog.keyPlaceholder")} className="font-mono" autoComplete="new-password" spellCheck={false} />
        {unusual && real?.keyPrefix && <p className="text-meta text-warning">{t("providersPage.addDialog.keyUnusual", { prefix: real.keyPrefix })}</p>}
      </div> : <button type="button" onClick={() => setNeedsKey(true)} className="text-meta text-muted-foreground hover:text-foreground">{t("providersPage.addDialog.keyOptionalToggle")}</button>}
      <div className="flex items-start gap-3">
        <Button type="button" size="sm" variant="secondary" onClick={() => void check()} disabled={busy || !baseUrl.trim()} className="shrink-0">
          {test.isPending ? <><Loader2 className="mr-2 size-3.5 animate-spin" />{t("providersPage.addDialog.checking")}</> : t("providersPage.addDialog.check")}
        </Button>
        <div className="min-w-0 flex-1 pt-1"><TestResultLine result={result} /></div>
      </div>
      {result?.ok && result.models.length > 0 && <div className="space-y-1.5">
        {selected.length === 0 && listed.length > TICK_ALL_UP_TO && <p className="text-meta text-muted-foreground">{t("providersPage.addDialog.pickModels")}</p>}
        <ModelChecklist models={listed} selected={selected} onChange={setSelected} />
      </div>}
      <div className="space-y-1.5">
        <button type="button" aria-expanded={manualOpen} onClick={() => setManualOpen(value => !value)} className="text-meta text-muted-foreground hover:text-foreground">{t("providersPage.addDialog.manualToggle")}</button>
        {manualOpen && <label className="block space-y-1 text-meta text-muted-foreground">{t("providersPage.addDialog.manualLabel")}<Textarea value={manual} onChange={event => setManual(event.target.value)} rows={3} placeholder="model-id" className="font-mono" spellCheck={false} /></label>}
      </div>
      {error && <p role="alert" className="break-words text-meta text-negative">{error}</p>}
    </fieldset>
    <div className="flex justify-end gap-2 pt-1">
      <Button type="button" variant="ghost" size="sm" onClick={onCancel}>{t("providersPage.addDialog.cancel")}</Button>
      <Button type="button" size="sm" onClick={() => void submit()} disabled={busy || !baseUrl.trim() || !name.trim()}>
        {save.isPending ? t("providersPage.addDialog.submitting") : <><Plus className="mr-1.5 size-3.5" />{t("providersPage.addDialog.submit")}</>}
      </Button>
    </div>
  </>
}
