/**
 * The catalog view of the «Плагины» tab: a searchable list of cards with
 * category chips, the engines each plugin installs for, and one-click install.
 * The installed plugins themselves are the tab's existing list (the other view
 * of the same tab); this view only starts and stops installs.
 */
import { useEffect, useMemo, useRef, useState } from "react"
import { toast } from "sonner"
import { AlertCircle, Download, Key, Loader2, RefreshCw, Search, Trash2 } from "../../../icons/gora"
import { SettingsStatus, type SettingsStatusTone } from "../../../features/settings/settings-layout"
import { useLocale, useT } from "../../../lib/i18n"
import { intlLocale } from "../../../../shared/i18n"
import { trpc } from "../../../lib/trpc"
import { Button } from "../../ui/button"
import { IconAction } from "../../ui/icon-action"
import { confirmDialog } from "../../ui/confirm-dialog"
import { CATALOG_CATEGORIES, engineNotes, entryContents, entryDescription, installDisclosure, type CatalogEntry, type EntryContents } from "../../../../shared/plugin-catalog"

type CatalogState = "absent" | "installed" | "outdated" | "conflict" | "installing" | "removing" | "error"
interface StatusEntry { state: CatalogState; contents?: EntryContents; missingVariables?: string[]; error?: { code: string; detail: string } }

const PAGE = 48
const TONES: Record<CatalogState, SettingsStatusTone> = { absent: "neutral", installed: "ok", outdated: "warning", conflict: "warning", installing: "busy", removing: "busy", error: "error" }
const STATE_KEYS: Record<Exclude<CatalogState, "absent">, string> = {
  installed: "settingsAgents.plugins.catalog.state.installed",
  outdated: "settingsAgents.plugins.catalog.state.outdated",
  conflict: "settingsAgents.plugins.catalog.state.conflict",
  installing: "settingsAgents.plugins.catalog.state.installing",
  removing: "settingsAgents.plugins.catalog.state.removing",
  error: "settingsAgents.plugins.catalog.state.error",
}
const ERROR_KEYS: Record<string, string> = {
  "cli-missing": "settingsAgents.plugins.catalog.error.cliMissing",
  network: "settingsAgents.plugins.catalog.error.network",
  symlink: "settingsAgents.plugins.catalog.error.symlink",
  refused: "settingsAgents.plugins.catalog.error.refused",
  failed: "settingsAgents.plugins.catalog.error.failed",
}
const PART_KEYS: Array<[ "skills" | "commands" | "agents" | "mcp" | "hooks", string]> = [
  ["skills", "settingsAgents.plugins.catalog.parts.skills"],
  ["commands", "settingsAgents.plugins.catalog.parts.commands"],
  ["agents", "settingsAgents.plugins.catalog.parts.agents"],
  ["mcp", "settingsAgents.plugins.catalog.parts.mcp"],
  ["hooks", "settingsAgents.plugins.catalog.parts.hooks"],
]

/** The catalog card for the plugin of this settings `source` (`marketplace:plugin`), if the catalog has one. */
export function catalogItemForPlugin(items: ReadonlyArray<{ entry: CatalogEntry }>, source: string): CatalogEntry | undefined {
  const colon = source.indexOf(":")
  const plugin = source.slice(colon + 1)
  return items.find(({ entry }) => entry.recipes.some((recipe) => recipe.kind === "claude-plugin" && recipe.plugin === plugin && source.startsWith(`${recipe.marketplace}:`)))?.entry
}

export function useCatalogStatus(enabled: boolean) {
  const utils = trpc.useUtils()
  const previousBusy = useRef(false)
  const query = trpc.plugins.catalogStatus.useQuery(undefined, {
    enabled,
    refetchInterval: (query: { state: { data: unknown } }) =>
      Object.values((query.state.data ?? {}) as Record<string, StatusEntry>).some((item) => item.state === "installing" || item.state === "removing") ? 2000 : false,
  })
  const busy = Object.values(query.data ?? {}).some((item) => item.state === "installing" || item.state === "removing")
  useEffect(() => {
    // Something finished: the installed list of the same tab has changed too.
    if (previousBusy.current && !busy) void utils.plugins.list.invalidate()
    previousBusy.current = busy
  }, [busy, utils])
  return { status: (query.data ?? {}) as Record<string, StatusEntry>, refetch: query.refetch }
}

/** Asks before an install that runs code: what it brings, or that this is not known. */
export function useConfirmInstall() {
  const t = useT()
  return async (entry: CatalogEntry): Promise<boolean> => {
    const disclosure = installDisclosure(entry)
    if (!disclosure.runsCode) return true
    const lines = [disclosure.unknown
      ? t("settingsAgents.plugins.catalog.installUnknown")
      : t("settingsAgents.plugins.catalog.installKnown", { hooks: disclosure.hooks, mcp: disclosure.mcp, commands: disclosure.commands, skills: disclosure.skills, agents: disclosure.agents })]
    if (disclosure.servers.length) lines.push(t("settingsAgents.plugins.catalog.installServers", { servers: disclosure.servers.join(", ") }))
    return confirmDialog({
      title: t("settingsAgents.plugins.catalog.installTitle", { name: entry.name }),
      description: lines.join(" "),
      confirmText: t("settingsAgents.plugins.catalog.install"),
    })
  }
}

export function useRemoveCatalogEntry(refetch: () => unknown) {
  const t = useT()
  const remove = trpc.plugins.catalogRemove.useMutation({ onSettled: () => refetch(), onError: (error) => toast.error(t("settingsAgents.plugins.catalog.removeFailed"), { description: error.message }) })
  return async (entry: CatalogEntry) => {
    const ok = await confirmDialog({
      title: t("settingsAgents.plugins.catalog.removeTitle", { name: entry.name }),
      description: t("settingsAgents.plugins.catalog.removeDescription"),
      confirmText: t("settingsAgents.plugins.catalog.remove"),
      destructive: true,
    })
    if (ok) remove.mutate({ id: entry.id })
  }
}

/**
 * What the plugin brings, in one line, and one line on where it works: «Работает во всех агентах», with «· есть ограничения»
 * when there are any (hooks before an ACP agent's tools, hook rules that read the transcript, hooks or servers Gora cannot run).
 * The limits themselves are in the plugin's detail panel, not on the card.
 */
function ContentsLine({ contents, missing }: { contents: EntryContents | undefined; missing?: string[] }) {
  const t = useT()
  if (!contents) return <span className="plugin-card-engines" data-plugin-contents="unknown">{t("settingsAgents.plugins.catalog.contentsUnknown")}</span>
  const parts = PART_KEYS.filter(([key]) => contents[key] > 0).map(([key, label]) => t(label, { count: contents[key] }))
  // Hook files that Gora does not run (prompt, agent or background hooks, other events) are said so, never counted.
  if (contents.hooksUnsupported) parts.push(t("settingsAgents.plugins.catalog.parts.hooksUnsupported"))
  if (contents.hooksSkipped) parts.push(t("settingsAgents.plugins.catalog.parts.hooksSkipped", { count: contents.hooksSkipped }))
  if (contents.mcpSkipped) parts.push(t("settingsAgents.plugins.catalog.parts.mcpSkipped", { count: contents.mcpSkipped }))
  const limited = engineNotes(contents).length > 0 || Boolean(contents.hooksSkipped || contents.mcpSkipped)
  return (
    <span className="plugin-card-engines" data-plugin-contents={parts.length ? "known" : "empty"}>
      {parts.join(" · ")}
      <span className="plugin-card-universal" data-plugin-universal="true" data-plugin-limits={limited} title={limited ? t("settingsAgents.plugins.catalog.limitsHint") : undefined}>{t(limited ? "settingsAgents.plugins.catalog.allAgentsLimits" : "settingsAgents.plugins.catalog.allAgents")}</span>
      {missing && missing.length > 0
        ? <span className="plugin-card-setup" data-plugin-missing={missing.join(",")}>{t("settingsAgents.plugins.catalog.missingVariables", { names: missing.join(", ") })}</span>
        : contents.variables?.length ? <span className="plugin-card-setup" data-plugin-variables={contents.variables.join(",")}>{t("settingsAgents.plugins.catalog.willNeedVariables", { names: contents.variables.join(", ") })}</span> : null}
    </span>
  )
}

function PluginCard({ entry, status, onInstall, onRemove, onOpen }: {
  entry: CatalogEntry
  status: StatusEntry
  onInstall: () => void
  onRemove: () => void
  /** Opens the plugin's detail panel: a click anywhere on the card outside its own buttons, or Enter on the focused card. */
  onOpen: () => void
}) {
  const t = useT()
  const locale = useLocale()
  const state = status.state
  const busy = state === "installing" || state === "removing"
  const disclosure = installDisclosure(entry)
  const errorText = status.error ? t(ERROR_KEYS[status.error.code] ?? ERROR_KEYS.failed) : null
  return (
    <article
      className="settings-card plugin-card" data-plugin-id={entry.id} data-plugin-state={state} tabIndex={0} role="group" aria-label={entry.name}
      onClick={(event) => { if (!(event.target as HTMLElement).closest("button, a, input, [role=button]")) onOpen() }}
      onKeyDown={(event) => { if (event.key === "Enter" && event.target === event.currentTarget) onOpen() }}
    >
      <header className="plugin-card-head">
        <h3 className="plugin-card-name" title={entry.name}>{entry.name}</h3>
      </header>
      {(disclosure.runsCode || entry.needsKey || (status.missingVariables?.length ?? 0) > 0) && (
        <div className="plugin-card-badges">
          {disclosure.runsCode && <span className="plugin-card-key" data-plugin-runs-code title={t("settingsAgents.plugins.catalog.runsCodeHint")}>{t("settingsAgents.plugins.catalog.runsCode")}</span>}
          {entry.needsKey && <span className="plugin-card-key" title={t("settingsAgents.plugins.catalog.needsKeyHint")}><Key aria-hidden="true" className="h-3.5 w-3.5" />{t("settingsAgents.plugins.catalog.needsKey")}</span>}
          {(status.missingVariables?.length ?? 0) > 0 && <span className="plugin-card-key plugin-card-needs-setup" data-plugin-needs-setup>{t("settingsAgents.plugins.catalog.needsSetup")}</span>}
        </div>
      )}
      <p className="plugin-card-description">{entryDescription(entry, locale)}</p>
      <ContentsLine contents={status.contents ?? entryContents(entry)} missing={status.missingVariables} />
      <footer className="plugin-card-foot">
        {state !== "absent" && <SettingsStatus tone={TONES[state]} title={errorText ?? undefined}>{t(STATE_KEYS[state])}</SettingsStatus>}
        <span className="plugin-card-actions">
          {(state === "installed" || state === "outdated" || state === "error") && (
            <IconAction label={t("settingsAgents.plugins.catalog.remove")} danger disabled={busy} onClick={onRemove}><Trash2 aria-hidden="true" className="h-4 w-4" /></IconAction>
          )}
          {state === "installed" ? null : (
            <Button size="sm" className="gap-2" variant={state === "absent" ? "default" : "outline"} disabled={busy || state === "conflict"} onClick={onInstall}>
              {busy ? <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> : state === "error" ? <AlertCircle aria-hidden="true" className="h-4 w-4" /> : <Download aria-hidden="true" className="h-4 w-4" />}
              {state === "outdated" ? t("settingsAgents.plugins.catalog.update") : state === "error" ? t("settingsAgents.plugins.catalog.retry") : t("settingsAgents.plugins.catalog.install")}
            </Button>
          )}
        </span>
      </footer>
      {errorText && <p className="settings-group-note">{errorText}</p>}
      {state === "conflict" && <p className="settings-group-note">{t("settingsAgents.plugins.catalog.conflictHint")}</p>}
    </article>
  )
}

/** The plugin source (`marketplace:plugin`) an entry installs as, when it is a Claude plugin. */
export function pluginSourceOf(entry: CatalogEntry): string | null {
  const recipe = entry.recipes.find((item) => item.kind === "claude-plugin")
  return recipe && recipe.kind === "claude-plugin" ? `${recipe.marketplace}:${recipe.plugin}` : null
}

/**
 * The detail panel of a catalog entry, opened from its card: the description, where it comes from, what it brings, the limits
 * that apply (the card keeps one line), the settings it will need, and the same install, update and remove actions as the card.
 */
export function CatalogDetail({ entry, status, onBack, onInstall, onRemove, onOpenInstalled }: {
  entry: CatalogEntry
  status: StatusEntry
  onBack: () => void
  onInstall: () => void
  onRemove: () => void
  onOpenInstalled?: (source: string) => void
}) {
  const t = useT()
  const locale = useLocale()
  const contents = status.contents ?? entryContents(entry)
  const notes = engineNotes(contents)
  const state = status.state
  const busy = state === "installing" || state === "removing"
  const source = pluginSourceOf(entry)
  const installed = state === "installed" || state === "outdated"
  return (
    <section className="plugin-detail" data-plugin-detail={entry.id}>
      <button type="button" className="settings-collection-back plugin-detail-back" onClick={onBack}>{t("settingsAgents.plugins.catalog.detail.back")}</button>
      <h2 className="plugin-detail-name">{entry.name}</h2>
      <p>{entryDescription(entry, locale)}</p>
      <ContentsLine contents={contents} missing={status.missingVariables} />
      {notes.includes("acp-pre-tool-hook") && <p className="settings-group-note" data-plugin-hook-note>{t("settingsAgents.plugins.catalog.hooksAcpNote")}</p>}
      {notes.includes("no-transcript") && <p className="settings-group-note" data-plugin-transcript-note>{t("settingsAgents.plugins.catalog.hooksTranscriptNote")}</p>}
      {(contents?.hooksSkipped ?? 0) > 0 && <p className="settings-group-note">{t("settingsAgents.plugins.hooksSkipped", { count: contents!.hooksSkipped! })}</p>}
      <dl className="settings-kv plugin-detail-facts">
        <dt>{t("settingsAgents.plugins.catalog.detail.source")}</dt><dd className="settings-collection-mono">{entry.repo}</dd>
        {entry.version && <><dt>{t("settingsAgents.plugins.catalog.detail.version")}</dt><dd className="settings-collection-mono">{entry.version}</dd></>}
        <dt>{t("settingsAgents.plugins.catalog.detail.commit")}</dt><dd className="settings-collection-mono">{entry.commit.slice(0, 12)}</dd>
        {entry.author && <><dt>{t("settingsAgents.plugins.catalog.detail.author")}</dt><dd>{entry.author}</dd></>}
        {entry.license && <><dt>{t("settingsAgents.plugins.catalog.detail.license")}</dt><dd>{entry.license}</dd></>}
        {entry.homepage && <><dt>{t("settingsAgents.plugins.catalog.detail.homepage")}</dt><dd><a href={entry.homepage} target="_blank" rel="noopener noreferrer" className="settings-collection-mono underline underline-offset-4">{entry.homepage}</a></dd></>}
      </dl>
      <div className="plugin-card-actions plugin-detail-actions">
        {(state === "installed" || state === "outdated" || state === "error") && <IconAction label={t("settingsAgents.plugins.catalog.remove")} danger disabled={busy} onClick={onRemove}><Trash2 aria-hidden="true" className="h-4 w-4" /></IconAction>}
        {installed && source && onOpenInstalled && <Button size="sm" variant="outline" className="gap-2" onClick={() => onOpenInstalled(source)}>{t("settingsAgents.plugins.catalog.detail.openInstalled")}</Button>}
        {state !== "installed" && <Button size="sm" className="gap-2" variant={state === "absent" ? "default" : "outline"} disabled={busy || state === "conflict"} onClick={onInstall}>
          {busy ? <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> : <Download aria-hidden="true" className="h-4 w-4" />}
          {state === "outdated" ? t("settingsAgents.plugins.catalog.update") : state === "error" ? t("settingsAgents.plugins.catalog.retry") : t("settingsAgents.plugins.catalog.install")}
        </Button>}
      </div>
    </section>
  )
}

export function PluginCatalogView({ runtimeReady, onOpenInstalled }: { runtimeReady: boolean; onOpenInstalled?: (source: string) => void }) {
  const t = useT()
  const locale = useLocale()
  const catalog = trpc.plugins.catalog.useQuery(undefined, { enabled: runtimeReady, staleTime: 10 * 60 * 1000 })
  const { status, refetch } = useCatalogStatus(runtimeReady)
  const utils = trpc.useUtils()
  const [query, setQuery] = useState("")
  const [category, setCategory] = useState<string>("all")
  const [shown, setShown] = useState(PAGE)
  const [openId, setOpenId] = useState<string | null>(null)
  const install = trpc.plugins.catalogInstall.useMutation({ onSettled: () => refetch(), onError: (error) => toast.error(t("settingsAgents.plugins.catalog.installFailed"), { description: error.message }) })
  const refresh = trpc.plugins.catalogRefresh.useMutation({
    onSuccess: async (result) => { toast.success(t("settingsAgents.plugins.catalog.refreshed", { count: result.count })); await utils.plugins.catalog.invalidate(); await refetch() },
    onError: (error) => toast.error(t("settingsAgents.plugins.catalog.refreshFailed"), { description: error.message }),
  })
  const askRemove = useRemoveCatalogEntry(refetch)
  const confirmInstall = useConfirmInstall()
  useEffect(() => setShown(PAGE), [query, category])

  const items = catalog.data?.items ?? []
  const categories = useMemo(() => {
    const counts = new Map<string, number>()
    for (const { entry } of items) counts.set(entry.category, (counts.get(entry.category) ?? 0) + 1)
    return CATALOG_CATEGORIES.filter((name) => counts.has(name)).map((name) => ({ name, count: counts.get(name)! }))
  }, [items])
  const installedCount = items.filter(({ entry }) => ["installed", "outdated"].includes(status[entry.id]?.state ?? "")).length

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    const qDash = q.replace(/ /g, "-")
    return items.filter(({ entry }) => {
      const state = status[entry.id]?.state
      if (category === "installed" ? !(state === "installed" || state === "outdated") : category !== "all" && entry.category !== category) return false
      if (!q) return true
      return [entry.name, entry.descriptionEn, entry.descriptionRu ?? "", entry.author ?? ""].some((text) => text.toLowerCase().includes(q) || text.toLowerCase().includes(qDash))
    })
  }, [items, status, query, category])

  if (catalog.isLoading) return <SettingsStatus tone="busy" className="px-2 py-1">{t("settingsAgents.shared.loading")}</SettingsStatus>
  const open = openId ? items.find(({ entry }) => entry.id === openId)?.entry : undefined
  if (open) {
    return <CatalogDetail entry={open} status={status[open.id] ?? { state: "absent" }} onBack={() => setOpenId(null)} onOpenInstalled={onOpenInstalled}
      onInstall={() => void confirmInstall(open).then((ok) => { if (ok) install.mutate({ id: open.id }) })} onRemove={() => void askRemove(open)} />
  }
  return (
    <div className="plugin-catalog" data-plugin-catalog>
      <div className="plugin-catalog-toolbar">
        <label className="plugin-catalog-search">
          <Search aria-hidden="true" className="h-4 w-4" />
          <input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t("settingsAgents.plugins.catalog.searchPlaceholder")} aria-label={t("settingsAgents.plugins.catalog.searchLabel")} />
        </label>
        <span className="plugin-catalog-meta">{t("settingsAgents.plugins.catalog.updatedAt", { date: new Date(catalog.data?.generatedAt ?? Date.now()).toLocaleDateString(intlLocale(locale)) })}</span>
        <Button size="sm" className="gap-2" variant="outline" disabled={refresh.isPending} onClick={() => refresh.mutate()}>
          {refresh.isPending ? <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> : <RefreshCw aria-hidden="true" className="h-4 w-4" />}
          {t("settingsAgents.plugins.catalog.refresh")}
        </Button>
      </div>
      <div className="plugin-catalog-chips" role="group" aria-label={t("settingsAgents.plugins.catalog.categories")}>
        <button type="button" className="plugin-chip" aria-pressed={category === "all"} onClick={() => setCategory("all")}>{t("settingsAgents.plugins.catalog.all")} <span>{items.length}</span></button>
        <button type="button" className="plugin-chip" aria-pressed={category === "installed"} onClick={() => setCategory("installed")}>{t("settingsAgents.plugins.catalog.installedChip")} <span>{installedCount}</span></button>
        {categories.map(({ name, count }) => (
          <button key={name} type="button" className="plugin-chip" aria-pressed={category === name} onClick={() => setCategory(name)}>{t(`settingsAgents.plugins.catalog.categoryNames.${name === "other" ? "misc" : name}`)} <span>{count}</span></button>
        ))}
      </div>
      {filtered.length === 0 ? (
        <p className="settings-group-note">{t("settingsAgents.shared.nothingFound")}</p>
      ) : (
        <div className="plugin-catalog-grid">
          {filtered.slice(0, shown).map(({ entry }) => (
            <PluginCard key={entry.id} entry={entry} status={status[entry.id] ?? { state: "absent" }}
              onInstall={() => void confirmInstall(entry).then((ok) => { if (ok) install.mutate({ id: entry.id }) })} onRemove={() => void askRemove(entry)} onOpen={() => setOpenId(entry.id)} />
          ))}
        </div>
      )}
      {filtered.length > shown && <div className="plugin-catalog-more"><Button variant="outline" size="sm" onClick={() => setShown((count) => count + PAGE)}>{t("settingsAgents.plugins.catalog.showMore", { count: filtered.length - shown })}</Button></div>}
    </div>
  )
}
