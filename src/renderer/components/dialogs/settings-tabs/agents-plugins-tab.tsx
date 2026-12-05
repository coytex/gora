import { SettingsCollectionFrame, CollectionDetail, CollectionEmpty, CollectionListEmpty, CollectionGroup, CollectionItem, CollectionList, findCollectionItem, useCollectionGuard, useGuardedCollectionSelection, collectionRuntimeAccess, SettingsRuntimeBoundary, type CollectionSelection } from "../../../features/settings/settings-collection"
import { SettingsGroup, SettingsRow, SettingsSection, SettingsStatus } from "../../../features/settings/settings-layout"
import { useRuntimeTarget } from "../../../lib/runtime-target"
import { useEffect, useMemo, useRef, useState, useCallback, type ReactNode } from "react"
import { useSetAtom } from "jotai"
import { useListKeyboardNav } from "./use-list-keyboard-nav"
import { settingsPluginsSidebarWidthAtom } from "../../../features/agents/atoms"
import type { SettingsTab } from "../../../lib/atoms"
import { openSettingsRouteAtom } from "../../../features/settings/settings-state"
import { trpc } from "../../../lib/trpc"
import { Terminal, ChevronRight, Loader2 } from "../../../icons/gora"
import { SkillIconFilled, CustomAgentIconFilled, OriginalMCPIcon } from "../../ui/icons"
import { Button } from "../../ui/button"
import { Switch } from "../../ui/switch"
import { toast } from "sonner"
import { useT } from "../../../lib/i18n"
import { getStatusText } from "./mcp/mcp-server-row"
import { SegmentedControl } from "../../ui/segmented-control"
import { IconAction } from "../../ui/icon-action"
import { Trash2 } from "../../../icons/gora"
import { PluginCatalogView, catalogItemForPlugin, useCatalogStatus, useRemoveCatalogEntry } from "./plugin-catalog-view"
import type { CatalogEntry } from "../../../../shared/plugin-catalog"
import { ExtPluginsView } from "./plugin-ext/ext-plugins-view"

/** Format plugin name: "pyright-lsp" → "Pyright Lsp" */
function formatPluginName(name: string): string {
  return name
    .replace(/-/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase())
}

interface PluginComponent {
  name: string
  description?: string
}

interface PluginData {
  name: string
  version: string
  description?: string
  path: string
  source: string
  marketplace: string
  category?: string
  homepage?: string
  tags?: string[]
  isDisabled: boolean
  components: {
    commands: PluginComponent[]
    skills: PluginComponent[]
    agents: PluginComponent[]
    mcpServers: string[]
    hooks?: number
    hooksSkipped?: number
  }
  variables?: Array<{ name: string; set: boolean }>
}

interface McpServerStatus {
  status: string
  needsAuth: boolean
}

/** One setting of the plugin: a write-only field (the value is never shown again) and whether it is set. */
function VariableRow({ plugin, name, set, onChanged }: { plugin: string; name: string; set: boolean; onChanged: () => void }) {
  const t = useT()
  const [value, setValue] = useState("")
  const save = trpc.plugins.setVariable.useMutation({ onSuccess: () => { setValue(""); onChanged() }, onError: (error) => toast.error(t("settingsAgents.plugins.variableFailed"), { description: error.message }) })
  const clear = trpc.plugins.clearVariable.useMutation({ onSuccess: onChanged })
  return (
    <SettingsRow label={<span className="settings-collection-mono text-caption">{name}</span>} description={set ? t("settingsAgents.plugins.variableSet") : t("settingsAgents.plugins.variableMissing")} data-plugin-variable={name} data-plugin-variable-set={set}>
      <input type="password" autoComplete="off" spellCheck={false} aria-label={name} placeholder={t("settingsAgents.plugins.variablePlaceholder")} value={value} onChange={(event) => setValue(event.target.value)} />
      <Button size="sm" variant="outline" disabled={!value || save.isPending} onClick={() => save.mutate({ source: plugin, name, value })}>{t("settingsAgents.plugins.variableSave")}</Button>
      {set && <Button size="sm" variant="ghost" disabled={clear.isPending} onClick={() => clear.mutate({ source: plugin, name })}>{t("settingsAgents.plugins.variableClear")}</Button>}
    </SettingsRow>
  )
}

function ComponentLink({ icon, name, description, onClick }: { icon: ReactNode; name: string; description?: string; onClick: () => void }) {
  return (
    <button type="button" className="settings-row" onClick={onClick}>
      <span className="settings-row-copy">
        <span className="settings-row-label flex items-center gap-2"><span className="text-muted-foreground [&>svg]:h-4 [&>svg]:w-4">{icon}</span><span className="settings-collection-mono text-caption">{name}</span></span>
        {description && <span className="settings-row-description">{description}</span>}
      </span>
      <span className="settings-row-control"><ChevronRight aria-hidden="true" className="settings-row-chevron" /></span>
    </button>
  )
}

// --- Detail Panel ---
export function PluginDetail({
  plugin,
  onToggleEnabled,
  isTogglingEnabled,
  onNavigateToTab,
  mcpServerStatuses,
  onMcpAuth,
  isAuthenticating,
  onRemove,
  onVariablesChanged,
}: {
  plugin: PluginData
  onToggleEnabled: (enabled: boolean) => void
  isTogglingEnabled: boolean
  onNavigateToTab: (tab: SettingsTab, itemId: string) => void
  mcpServerStatuses: Record<string, McpServerStatus>
  onMcpAuth: (serverName: string) => void
  isAuthenticating: boolean
  /** Set when the plugin came from the catalog: removes it for the engines it was installed for. */
  onRemove?: () => void
  onVariablesChanged?: () => void
}) {
  const t = useT()
  const components = plugin.components
  const componentCount = components.commands.length + components.skills.length + components.agents.length + components.mcpServers.length + (components.hooks ?? 0)
  return (
    <CollectionDetail
      title={formatPluginName(plugin.name)}
      badge={plugin.category || undefined}
      description={plugin.description || t("settingsAgents.plugins.fromMarketplace", { marketplace: plugin.marketplace })}
      actions={<>
        {onRemove && <IconAction label={t("settingsAgents.plugins.catalog.remove")} danger onClick={onRemove}><Trash2 aria-hidden="true" className="h-4 w-4" /></IconAction>}
        <SettingsStatus tone={plugin.isDisabled ? "neutral" : "ok"}>{plugin.isDisabled ? t("settingsAgents.plugins.disabled") : t("settingsAgents.plugins.active")}</SettingsStatus>
        <Switch aria-label={t("settingsAgents.plugins.enabledLabel")} checked={!plugin.isDisabled} onCheckedChange={onToggleEnabled} disabled={isTogglingEnabled} />
      </>}
    >
      <SettingsSection title={t("settingsAgents.plugins.details")}>
        <SettingsGroup>
          <SettingsRow label={t("settingsAgents.plugins.version")}><span className="settings-collection-mono">{plugin.version}</span></SettingsRow>
          <SettingsRow label={t("settingsAgents.plugins.source")}><span className="settings-collection-mono">{plugin.source}</span></SettingsRow>
          <SettingsRow label={t("settingsAgents.plugins.marketplace")}><span className="settings-collection-mono">{plugin.marketplace}</span></SettingsRow>
          {plugin.homepage && <SettingsRow label={t("settingsAgents.plugins.website")}><a href={plugin.homepage} target="_blank" rel="noopener noreferrer" className="settings-collection-mono text-foreground underline underline-offset-4 decoration-muted-foreground/50 hover:decoration-foreground">{plugin.homepage}</a></SettingsRow>}
          {plugin.tags && plugin.tags.length > 0 && <SettingsRow label={t("settingsAgents.plugins.tags")}><span className="settings-collection-chips">{plugin.tags.map((tag) => <span key={tag}>{tag}</span>)}</span></SettingsRow>}
        </SettingsGroup>
      </SettingsSection>

      {(plugin.variables?.length ?? 0) > 0 && (
        <SettingsSection title={t("settingsAgents.plugins.variablesTitle")} description={t("settingsAgents.plugins.variablesHint")}>
          <SettingsGroup data-plugin-variables-group>
            {plugin.variables!.map((variable) => <VariableRow key={variable.name} plugin={plugin.source} name={variable.name} set={variable.set} onChanged={() => onVariablesChanged?.()} />)}
          </SettingsGroup>
        </SettingsSection>
      )}

      {componentCount > 0 && (
        <SettingsSection title={t("settingsAgents.plugins.components")} description={t("settingsAgents.plugins.componentsHint")}>
          {components.commands.length > 0 && <SettingsGroup aria-label={t("settingsAgents.plugins.commands")}>
            <p className="settings-group-note">{t("settingsAgents.plugins.groupCount", { label: t("settingsAgents.plugins.commands"), count: components.commands.length })}</p>
            {components.commands.map((cmd) => <ComponentLink key={cmd.name} icon={<Terminal />} name={`/${cmd.name}`} description={cmd.description} onClick={() => onNavigateToTab("skills", `cmd:plugin:${plugin.source}:${cmd.name}`)} />)}
          </SettingsGroup>}
          {components.skills.length > 0 && <SettingsGroup aria-label={t("settingsAgents.plugins.skills")}>
            <p className="settings-group-note">{t("settingsAgents.plugins.groupCount", { label: t("settingsAgents.plugins.skills"), count: components.skills.length })}</p>
            {components.skills.map((skill) => <ComponentLink key={skill.name} icon={<SkillIconFilled />} name={skill.name} description={skill.description} onClick={() => onNavigateToTab("skills", `skill:plugin:${plugin.source}:${skill.name}`)} />)}
          </SettingsGroup>}
          {components.agents.length > 0 && <SettingsGroup aria-label={t("settingsAgents.plugins.agents")}>
            <p className="settings-group-note">{t("settingsAgents.plugins.groupCount", { label: t("settingsAgents.plugins.agents"), count: components.agents.length })}</p>
            {components.agents.map((agent) => <ComponentLink key={agent.name} icon={<CustomAgentIconFilled />} name={agent.name} description={agent.description} onClick={() => onNavigateToTab("agents", `plugin:${plugin.source}:${agent.name}`)} />)}
          </SettingsGroup>}
          {(components.hooks ?? 0) > 0 && <SettingsGroup aria-label={t("settingsAgents.plugins.hooks")} data-plugin-hooks>
            <p className="settings-group-note">{t("settingsAgents.plugins.groupCount", { label: t("settingsAgents.plugins.hooks"), count: components.hooks ?? 0 })}</p>
            <SettingsRow label={t("settingsAgents.plugins.catalog.allAgentsHooks")} description={`${t("settingsAgents.plugins.catalog.hooksAcpNote")}. ${t("settingsAgents.plugins.catalog.hooksTranscriptNote")}`} />
            {(components.hooksSkipped ?? 0) > 0 && <SettingsRow label={t("settingsAgents.plugins.hooksSkipped", { count: components.hooksSkipped ?? 0 })} />}
          </SettingsGroup>}
          {components.mcpServers.length > 0 && <SettingsGroup aria-label={t("settingsAgents.plugins.mcpServers")}>
            <p className="settings-group-note">{t("settingsAgents.plugins.groupCount", { label: t("settingsAgents.plugins.mcpServers"), count: components.mcpServers.length })}</p>
            {components.mcpServers.map((serverName) => {
              const serverStatus = mcpServerStatuses[`Plugin: ${plugin.source}:${serverName}`]
              const needsAuth = serverStatus?.needsAuth
              const isConnected = serverStatus?.status === "connected"
              return (
                <SettingsRow key={serverName} label={<button type="button" className="flex items-center gap-2 text-left hover:underline underline-offset-4" onClick={() => onNavigateToTab("mcp", `claude-code:Plugin: ${plugin.source}:${serverName}`)}><OriginalMCPIcon className="h-4 w-4 text-muted-foreground" /><span className="settings-collection-mono text-caption">{serverName}</span></button>}>
                  {needsAuth ? (
                    <Button variant="outline" size="sm" disabled={isAuthenticating} onClick={() => onMcpAuth(serverName)}>{isAuthenticating ? <Loader2 className="h-4 w-4 animate-spin" /> : t("settingsAgents.plugins.signIn")}</Button>
                  ) : serverStatus ? (
                    <SettingsStatus tone={isConnected ? "ok" : "neutral"}>{getStatusText(serverStatus.status)}</SettingsStatus>
                  ) : null}
                </SettingsRow>
              )
            })}
          </SettingsGroup>}
        </SettingsSection>
      )}
    </CollectionDetail>
  )
}

// --- Sidebar list item ---
function PluginListItem({ plugin, isSelected, onSelect }: { plugin: PluginData; isSelected: boolean; onSelect: (source: string) => void }) {
  return <CollectionItem id={plugin.source} selected={isSelected} onSelect={onSelect} muted={plugin.isDisabled} title={formatPluginName(plugin.name)} subtitle={plugin.description || plugin.marketplace} />
}

// --- Main Component ---
export function AgentsPluginsTab(props: { embedded?: boolean; initialSelection?: CollectionSelection } = {}) {
  const { target } = useRuntimeTarget()
  const access = collectionRuntimeAccess(target)
  return <SettingsRuntimeBoundary access={access}><AgentsPluginsTabContent {...props} /></SettingsRuntimeBoundary>
}

function AgentsPluginsTabContent({ initialSelection }: { embedded?: boolean; initialSelection?: CollectionSelection }) {
  const t = useT()
  const { target } = useRuntimeTarget()
  const runtimeReady = collectionRuntimeAccess(target) === "ready"
  // One tab, two views: the catalog (one-click install) and the plugins the agents have.
  const [view, setView] = useState<"catalog" | "installed" | "ext">(initialSelection?.itemId ? "installed" : "catalog")
  // A plugin opened from the catalog's detail panel: the installed view opens on it.
  const [openSource, setOpenSource] = useState<string | null>(null)
  const catalog = trpc.plugins.catalog.useQuery(undefined, { enabled: runtimeReady, staleTime: 10 * 60 * 1000 })
  const { status, refetch } = useCatalogStatus(runtimeReady)
  const askRemove = useRemoveCatalogEntry(refetch)
  return (
    <div className="plugin-tab">
      <div className="plugin-tab-views">
        <SegmentedControl size="sm" aria-label={t("settingsAgents.plugins.catalog.views")} value={view} onChange={setView}
          options={[{ value: "catalog", label: t("settingsAgents.plugins.catalog.viewCatalog") }, { value: "installed", label: t("settingsAgents.plugins.catalog.viewInstalled") }, { value: "ext", label: t("settingsAgents.plugins.ext.view") }]} />
      </div>
      <div className="plugin-tab-body">
        {view === "ext" ? <ExtPluginsView runtimeReady={runtimeReady} />
          : view === "catalog"
          ? <PluginCatalogView runtimeReady={runtimeReady} onOpenInstalled={(source) => { setOpenSource(source); setView("installed") }} />
          : <InstalledPluginsView initialSelection={openSource ? { itemId: openSource } as CollectionSelection : initialSelection} catalogItems={catalog.data?.items ?? []} catalogStatus={status} onRemove={askRemove} />}
      </div>
    </div>
  )
}

function InstalledPluginsView({ initialSelection: requestedSelection, catalogItems, catalogStatus, onRemove }: {
  initialSelection?: CollectionSelection
  catalogItems: ReadonlyArray<{ entry: CatalogEntry }>
  catalogStatus: Record<string, { state: string }>
  onRemove: (entry: CatalogEntry) => void
}) {
  const t = useT()
  const { rootRef, confirmDiscard } = useCollectionGuard()
  const initialSelection = useGuardedCollectionSelection(requestedSelection, confirmDiscard)
  const { target } = useRuntimeTarget()
  const runtimeReady = collectionRuntimeAccess(target) === "ready"
  const [selectedPluginSource, setSelectedPluginSource] = useState<string | null>(null)
  const selectItem = useCallback(async (id: string) => {
    if (id === selectedPluginSource || await confirmDiscard()) { setSelectedPluginSource(id) }
  }, [selectedPluginSource, confirmDiscard])
  const [searchQuery, setSearchQuery] = useState("")
  const searchInputRef = useRef<HTMLInputElement>(null)
  const openRoute = useSetAtom(openSettingsRouteAtom)

  // Focus search on "/" hotkey
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === "/" && !e.metaKey && !e.ctrlKey && !e.altKey) {
        const tag = (e.target as HTMLElement)?.tagName
        if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return
        if (!searchInputRef.current?.getClientRects().length) return
        e.preventDefault()
        searchInputRef.current.focus()
      }
    }
    document.addEventListener("keydown", handler)
    return () => document.removeEventListener("keydown", handler)
  }, [])

  const { data: plugins = [], isLoading, refetch } = trpc.plugins.list.useQuery(undefined, {
    staleTime: 5 * 60 * 1000,
    enabled: runtimeReady,
  })

  // MCP server statuses for showing auth state in plugin detail
  const { data: allMcpConfig, refetch: refetchMcp } = trpc.claude.getAllMcpConfig.useQuery(undefined, {
    staleTime: 10 * 60 * 1000,
    enabled: runtimeReady,
  })
  const mcpServerStatuses = useMemo(() => {
    const map: Record<string, McpServerStatus> = {}
    if (!allMcpConfig?.groups) return map
    for (const group of allMcpConfig.groups) {
      for (const server of group.mcpServers) {
        map[`${group.groupName}:${server.name}`] = { status: server.status, needsAuth: server.needsAuth }
      }
    }
    return map
  }, [allMcpConfig])

  const startOAuthMutation = trpc.claude.startMcpOAuth.useMutation()
  const handleMcpAuth = useCallback(async (serverName: string) => {
    try {
      const result = await startOAuthMutation.mutateAsync({
        serverName,
        projectPath: "__global__",
      })
      if (result.success) {
        toast.success(t("settingsAgents.plugins.signedIn", { name: serverName }))
        await refetchMcp()
      } else {
        toast.error(result.error || t("settingsAgents.plugins.authFailed"))
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("settingsAgents.plugins.authFailed"))
    }
  }, [startOAuthMutation, refetchMcp, t])

  const setPluginEnabledMutation = trpc.claudeSettings.setPluginEnabled.useMutation()

  const filteredPlugins = useMemo(() => {
    if (!searchQuery.trim()) return plugins
    const q = searchQuery.toLowerCase()
    // Normalize query: match both "pyright lsp" and "pyright-lsp"
    const qNoDashes = q.replace(/-/g, " ")
    const qWithDashes = q.replace(/ /g, "-")
    return plugins.filter((p) => {
      const name = p.name.toLowerCase()
      if (name.includes(q) || name.includes(qNoDashes) || name.includes(qWithDashes)) return true
      if (p.source.toLowerCase().includes(q)) return true
      if (p.marketplace.toLowerCase().includes(q)) return true
      if (p.description?.toLowerCase().includes(q)) return true
      if (p.path.toLowerCase().includes(q)) return true
      if (p.components.commands.some((c) => c.name.toLowerCase().includes(q) || c.description?.toLowerCase().includes(q))) return true
      if (p.components.skills.some((c) => c.name.toLowerCase().includes(q) || c.description?.toLowerCase().includes(q))) return true
      if (p.components.agents.some((c) => c.name.toLowerCase().includes(q) || c.description?.toLowerCase().includes(q))) return true
      if (p.components.mcpServers.some((s) => s.toLowerCase().includes(q))) return true
      return false
    })
  }, [plugins, searchQuery])

  const enabledPlugins = filteredPlugins.filter((p) => !p.isDisabled)
  const disabledPlugins = filteredPlugins.filter((p) => p.isDisabled)

  // Group disabled plugins by marketplace
  const marketplaceGroups = useMemo(() => {
    const groups = new Map<string, PluginData[]>()
    for (const plugin of disabledPlugins) {
      const existing = groups.get(plugin.marketplace) || []
      existing.push(plugin)
      groups.set(plugin.marketplace, existing)
    }
    return Array.from(groups.entries()).sort(([a], [b]) => a.localeCompare(b))
  }, [disabledPlugins])

  const allPluginSources = useMemo(
    () => [
      ...enabledPlugins.map((p) => p.source),
      ...marketplaceGroups.flatMap(([, plugins]) => plugins.map((p) => p.source)),
    ],
    [enabledPlugins, marketplaceGroups]
  )

  const { containerRef: listRef, onKeyDown: listKeyDown } = useListKeyboardNav({
    items: allPluginSources,
    selectedItem: selectedPluginSource,
    onSelect: selectItem,
  })

  const selectedPlugin = plugins.find((p) => p.source === selectedPluginSource) || null

  const selectionRequest = JSON.stringify(initialSelection ?? {})
  const appliedSelection = useRef<string | null>(null)
  useEffect(() => {
    if (isLoading || appliedSelection.current === selectionRequest) return
    const target = findCollectionItem(plugins.map((plugin) => ({ ...plugin, id: plugin.source, provider: "claude-code", scope: "plugin" })), initialSelection)
    setSelectedPluginSource(initialSelection?.itemId ? target?.source ?? null : (enabledPlugins[0] || marketplaceGroups[0]?.[1]?.[0])?.source ?? null)
    appliedSelection.current = selectionRequest
  }, [plugins, isLoading, selectionRequest, initialSelection, enabledPlugins, marketplaceGroups])

  const approveAllMutation = trpc.claudeSettings.approveAllPluginMcpServers.useMutation()
  const revokeAllMutation = trpc.claudeSettings.revokeAllPluginMcpServers.useMutation()

  const handleToggleEnabled = useCallback(async (plugin: PluginData, enabled: boolean) => {
    try {
      await setPluginEnabledMutation.mutateAsync({
        pluginSource: plugin.source,
        enabled,
      })

      // Auto-approve/revoke MCP servers with the plugin
      if (plugin.components.mcpServers.length > 0) {
        if (enabled) {
          await approveAllMutation.mutateAsync({
            pluginSource: plugin.source,
            serverNames: plugin.components.mcpServers,
          })
        } else {
          await revokeAllMutation.mutateAsync({
            pluginSource: plugin.source,
          })
        }
      }

      toast.success(enabled ? t("settingsAgents.plugins.toast.enabled") : t("settingsAgents.plugins.toast.disabled"), {
        description: formatPluginName(plugin.name),
      })
      await refetch()
    } catch (error) {
      const message = error instanceof Error ? error.message : t("settingsAgents.plugins.toast.updateFailed")
      toast.error(message)
    }
  }, [setPluginEnabledMutation, approveAllMutation, revokeAllMutation, refetch, t])

  return (
    <SettingsCollectionFrame rootRef={rootRef} selectionKey={selectedPluginSource} selected={!!selectedPluginSource} list={
      <CollectionList
        widthAtom={settingsPluginsSidebarWidthAtom}
        search={{ inputRef: searchInputRef, value: searchQuery, onChange: setSearchQuery, placeholder: t("settingsAgents.plugins.searchPlaceholder"), label: t("settingsAgents.plugins.searchLabel"), onKeyDown: listKeyDown }}
        listRef={listRef}
        onKeyDown={listKeyDown}
      >
        {isLoading ? (
          <SettingsStatus tone="busy" className="px-2 py-1">{t("settingsAgents.shared.loading")}</SettingsStatus>
        ) : plugins.length === 0 ? (
          <CollectionListEmpty>{t("settingsAgents.shared.listEmpty")}</CollectionListEmpty>
        ) : filteredPlugins.length === 0 ? (
          <CollectionEmpty title={t("settingsAgents.shared.nothingFound")} description={t("settingsAgents.plugins.tryOther")} />
        ) : (<>
          {enabledPlugins.length > 0 && <CollectionGroup title={t("settingsAgents.plugins.enabledGroup")}>{enabledPlugins.map((plugin) => <PluginListItem key={plugin.source} plugin={plugin} isSelected={selectedPluginSource === plugin.source} onSelect={selectItem} />)}</CollectionGroup>}
          {marketplaceGroups.map(([marketplace, groupPlugins]) => (
            <CollectionGroup key={marketplace} title={marketplace}>{groupPlugins.map((plugin) => <PluginListItem key={plugin.source} plugin={plugin} isSelected={selectedPluginSource === plugin.source} onSelect={selectItem} />)}</CollectionGroup>
          ))}
        </>)}
      </CollectionList>
    }>
      {selectedPlugin ? (
        <PluginDetail
          plugin={selectedPlugin}
          onToggleEnabled={(enabled) => handleToggleEnabled(selectedPlugin, enabled)}
          isTogglingEnabled={setPluginEnabledMutation.isPending}
          onNavigateToTab={(tab, itemId) => openRoute({ group: "tools", section: tab === "agents" ? "agents" : tab === "mcp" ? "mcp" : "skills", itemId, provider: "claude-code", scope: "plugin" })}
          mcpServerStatuses={mcpServerStatuses}
          onMcpAuth={handleMcpAuth}
          isAuthenticating={startOAuthMutation.isPending}
          onVariablesChanged={() => { void refetch() }}
          onRemove={(() => {
            const entry = catalogItemForPlugin(catalogItems, selectedPlugin.source)
            return entry && ["installed", "outdated"].includes(catalogStatus[entry.id]?.state ?? "") ? () => onRemove(entry) : undefined
          })()}
        />
      ) : (
        <CollectionDetail>
          <CollectionEmpty title={plugins.length > 0 ? t("settingsAgents.plugins.selectTitle") : t("settingsAgents.plugins.noneTitle")} description={plugins.length > 0 ? t("settingsAgents.plugins.selectDescription") : t("settingsAgents.plugins.noneDescription")} />
        </CollectionDetail>
      )}
    </SettingsCollectionFrame>
  )
}
