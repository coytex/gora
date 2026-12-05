import { refreshClaudeModelCatalog } from "../../../features/agents/lib/claude-model-catalog-cache"
import { useClaudeModels } from "../../../features/agents/hooks/use-claude-models"
import { ClaudeModelCatalogStatus } from "../../../features/agents/components/claude-model-catalog-status"
import { useAtom, useSetAtom } from "jotai"
import { MoreHorizontal, Plus } from "../../../icons/gora"
import { useCallback, useEffect, useMemo, useState } from "react"
import { toast } from "sonner"
import { agentsLoginModalOpenAtom, claudeLoginModalConfigAtom, hiddenModelsAtom, openaiApiKeyAtom } from "../../../lib/atoms"
import { ClaudeCodeIcon, CodexIcon, SearchIcon } from "../../ui/icons"
import { useCodexModels } from "../../../features/agents/hooks/use-codex-models"
import { CodexModelCatalogStatus } from "../../../features/agents/components/codex-model-catalog-status"
import { isCodexModelHidden, toggleCodexModelVisibility } from "../../../features/agents/lib/codex-model-catalog"
import { trpc } from "../../../lib/trpc"
import { useProviderAvailability } from "../../../features/agents/hooks/use-provider-availability"
import { cn } from "../../../lib/utils"
import { Button } from "../../ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../../ui/dropdown-menu"
import { Input } from "../../ui/input"
import { Switch } from "../../ui/switch"
import { useSettingsFormDirty } from "../../../features/settings/settings-editing"
import { confirmDialog, promptDialog } from "../../ui/confirm-dialog"
import { translate, useT } from "../../../lib/i18n"

// Account row component
function AccountRow({
  account,
  isActive,
  activeStatus,
  onSetActive,
  onRename,
  onRemove,
  isLoading,
}: {
  account: {
    id: string
    displayName: string | null
    email: string | null
    connectedAt: string | null
  }
  isActive: boolean
  activeStatus: "current" | "cached" | "unknown"
  onSetActive: () => void
  onRename: () => void
  onRemove: () => void
  isLoading: boolean
}) {
  const t = useT()
  return (
    <div className="flex items-center justify-between p-3 hover:bg-muted/50">
      <div className="flex items-center gap-3">
        <div>
          <div className="text-caption font-medium">
            {account.displayName || t("settingsSystem.models.accountDefault")}
          </div>
          {account.email && (
            <div className="text-meta text-muted-foreground">{account.email}</div>
          )}
          {!account.email && account.connectedAt && (
            <div className="text-meta text-muted-foreground">
              {t("settingsSystem.models.connectedOn", { date: new Date(account.connectedAt).toLocaleDateString(undefined, { dateStyle: "short" }) })}
            </div>
          )}
        </div>
      </div>

      <div className="flex items-center gap-2">
        {activeStatus === "unknown" && <span className="text-meta text-muted-foreground">{t("settingsSystem.models.statusUnknown")}</span>}
        {activeStatus !== "unknown" && !isActive && (
          <Button
            size="sm"
            variant="ghost"
            onClick={onSetActive}
            disabled={isLoading}
          >
            {t("settingsSystem.models.switch")}
          </Button>
        )}
        {isActive && (
          <span className={cn("inline-flex items-center gap-2 text-meta", activeStatus === "cached" ? "text-muted-foreground" : "text-foreground")}>
            <span aria-hidden="true" className={cn("h-2 w-2 shrink-0 rounded-full", activeStatus === "cached" ? "bg-muted-foreground" : "bg-positive")} />
            {activeStatus === "cached" ? t("settingsSystem.models.wasActive") : t("settingsSystem.models.active")}
          </span>
        )}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="icon" variant="ghost" aria-label={t("settingsSystem.models.accountActions")} className="h-7 w-7">
              <MoreHorizontal className="h-4 w-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onClick={onRename}>{t("settingsSystem.models.rename")}</DropdownMenuItem>
            <DropdownMenuItem
              className="data-[highlighted]:bg-negative/10 data-[highlighted]:text-negative"
              onClick={onRemove}
            >
              {t("common.delete")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  )
}

// Anthropic accounts section component
function AnthropicAccountsSection() {
  const t = useT()
  const { data: accounts, isLoading: isAccountsLoading, error: listError, refetch: refetchList } =
    trpc.providerConnect.listClaudeAccounts.useQuery(undefined, {
      refetchOnMount: true,
      staleTime: 0,
    })
  const { data: activeAccount, error: activeError, refetch: refetchActive } =
    trpc.providerConnect.activeClaudeAccount.useQuery(undefined, {
      refetchOnMount: true,
      staleTime: 0,
    })
  const trpcUtils = trpc.useUtils()

  const setActiveMutation = trpc.providerConnect.setActiveClaudeAccount.useMutation({
    onSuccess: () => {
      trpcUtils.providerConnect.listClaudeAccounts.invalidate()
      trpcUtils.providerConnect.activeClaudeAccount.invalidate()
      void refreshClaudeModelCatalog(trpcUtils.claude.models)
      trpcUtils.providers.status.invalidate()
      toast.success(t("settingsSystem.models.switched"))
    },
    onError: (err) => {
      toast.error(t("settingsSystem.models.switchFailed", { message: err.message }))
    },
  })

  const renameMutation = trpc.providerConnect.renameClaudeAccount.useMutation({
    onSuccess: () => {
      trpcUtils.providerConnect.listClaudeAccounts.invalidate()
      trpcUtils.providerConnect.activeClaudeAccount.invalidate()
      void refreshClaudeModelCatalog(trpcUtils.claude.models)
      toast.success(t("settingsSystem.models.renamed"))
    },
    onError: (err) => {
      toast.error(t("settingsSystem.models.renameFailed", { message: err.message }))
    },
  })

  const removeMutation = trpc.providerConnect.removeClaudeAccount.useMutation({
    onSuccess: () => {
      trpcUtils.providerConnect.listClaudeAccounts.invalidate()
      trpcUtils.providerConnect.activeClaudeAccount.invalidate()
      void refreshClaudeModelCatalog(trpcUtils.claude.models)
      trpcUtils.providers.status.invalidate()
      toast.success(t("settingsSystem.models.removed"))
    },
    onError: (err) => {
      toast.error(t("settingsSystem.models.removeFailed", { message: err.message }))
    },
  })

  const handleRename = async (accountId: string, currentName: string | null) => {
    const newName = await promptDialog({
      title: t("settingsSystem.models.newName"),
      defaultValue: currentName || t("settingsSystem.models.accountDefault"),
      confirmText: t("settingsSystem.models.rename"),
    })
    if (newName && newName.trim()) {
      renameMutation.mutate({ accountId, displayName: newName.trim() })
    }
  }

  const handleRemove = async (accountId: string, displayName: string | null) => {
    const confirmed = await confirmDialog({
      title: t("settingsSystem.models.removeTitle", { name: displayName || t("settingsSystem.models.thisAccount") }),
      description: t("settingsSystem.models.removeDesc"),
      confirmText: t("common.delete"),
      destructive: true,
    })
    if (confirmed) {
      removeMutation.mutate({ accountId })
    }
  }

  const isLoading =
    setActiveMutation.isPending ||
    renameMutation.isPending ||
    removeMutation.isPending

  const activeStatus = activeAccount === undefined ? "unknown" : activeError ? "cached" : "current"
  const hasList = accounts !== undefined
  return <div className="space-y-3">
    {listError && <div role="alert" className="space-y-1 text-meta">
      <p className="break-words text-negative">{t("settingsSystem.models.listFailed", { message: listError.message })}</p>
      {hasList && <p className="text-muted-foreground">{t("settingsSystem.models.listStale")}</p>}
      <Button size="sm" variant="ghost" onClick={() => void refetchList()}>{t("settingsSystem.models.retryList")}</Button>
    </div>}
    {activeError && <div role="alert" className="space-y-1 text-meta">
      <p className="break-words text-negative">{t("settingsSystem.models.activeFailed", { message: activeError.message })}</p>
      {activeAccount !== undefined && <p className="text-muted-foreground">{t("settingsSystem.models.activeStale")}</p>}
      <Button size="sm" variant="ghost" onClick={() => void refetchActive()}>{t("settingsSystem.models.retryActive")}</Button>
    </div>}
    {!hasList && isAccountsLoading && <p role="status" className="text-meta text-muted-foreground">{t("settingsSystem.models.loading")}</p>}
    {!hasList && !isAccountsLoading && !listError && <p role="status" className="text-meta text-muted-foreground">{t("settingsSystem.models.unavailable")}</p>}
    {hasList && accounts.length === 0 && !listError && <div className="space-y-2 text-meta text-muted-foreground">
      <p>{t("settingsSystem.models.noExtra")}</p>
    </div>}
    {hasList && accounts.length > 0 && <div className="bg-background rounded-lg border border-border overflow-hidden divide-y divide-border">
      {accounts.map(account => <AccountRow
        key={account.id}
        account={account}
        isActive={activeAccount?.id === account.id}
        activeStatus={activeStatus}
        onSetActive={() => setActiveMutation.mutate({ accountId: account.id })}
        onRename={() => handleRename(account.id, account.displayName)}
        onRemove={() => handleRemove(account.id, account.displayName)}
        isLoading={isLoading}
      />)}
    </div>}
  </div>
}

type EndpointDraft = { model: string; baseUrl: string; token: string }

/** Omitted token keeps a saved credential only at its existing address. */
export function buildLegacyEndpointInput(draft: EndpointDraft, stored?: { model: string; baseUrl: string } | null) {
  const model = draft.model.trim()
  const baseUrl = draft.baseUrl.trim()
  const token = draft.token.trim()
  if (!model || !baseUrl) throw new Error(translate("settingsSystem.models.modelUrlRequired"))
  let url: URL
  try { url = new URL(baseUrl) } catch { throw new Error(translate("settingsSystem.models.invalidUrl")) }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error(translate("settingsSystem.models.badUrlParts"))
  }
  if (!token && (!stored || stored.baseUrl !== baseUrl)) {
    throw new Error(translate("settingsSystem.models.tokenRequired"))
  }
  return { model, baseUrl, ...(token ? { token } : {}) }
}

function ModelVisibilitySection({ showIntro = true }: { showIntro?: boolean }) {
  const t = useT()
  const claudeCatalog = useClaudeModels()
  const codexCatalog = useCodexModels()
  const [hiddenModels, setHiddenModels] = useAtom(hiddenModelsAtom)
  const [modelSearch, setModelSearch] = useState("")
  const allModels = useMemo(() => [
    ...claudeCatalog.models.map(m => ({ id: m.id, name: `${m.name} ${m.version}`, provider: "claude" })),
    ...codexCatalog.models.map(m => ({ id: m.id, name: m.name, provider: "codex" })),
  ], [claudeCatalog.models, codexCatalog.models])
  const filteredModels = useMemo(() => {
    const query = modelSearch.toLowerCase().trim()
    return allModels.filter(m => `${m.name} ${m.id}`.toLowerCase().includes(query))
  }, [allModels, modelSearch])
  const toggleModelVisibility = useCallback((id: string, provider: string) => {
    setHiddenModels(prev => provider === "codex" ? toggleCodexModelVisibility(prev, id, codexCatalog.models) : prev.includes(id) ? prev.filter(value => value !== id) : [...prev, id])
  }, [setHiddenModels, codexCatalog.models])

  return <section className="settings-model-visibility settings-section" aria-label={t("settingsSystem.models.visibility")}>
    {showIntro && <div className="settings-form-intro"><h3 className="text-caption font-medium">{t("settingsSystem.models.visibility")}</h3><p className="text-meta text-muted-foreground">{t("settingsSystem.models.visibilityHint")}</p></div>}
    <ClaudeModelCatalogStatus catalog={claudeCatalog} />
    <CodexModelCatalogStatus catalog={codexCatalog} />
    <div className="settings-group models-group settings-model-list">
      <div className="models-vis-row">
        <SearchIcon className="size-4 shrink-0 text-muted-foreground" />
        <Input aria-label={t("settingsSystem.models.findModel")} value={modelSearch} onChange={event => setModelSearch(event.target.value)} placeholder={t("settingsSystem.models.findPlaceholder")} className="h-7 flex-1 rounded-md border border-input bg-transparent px-2 shadow-none" />
      </div>
      {filteredModels.map(m => <div key={m.id} className="settings-model-row models-vis-row">
        <div className="models-vis-name" title={`${m.name} · ${m.id}`}>
          {m.provider === "claude" ? <ClaudeCodeIcon className="size-4 shrink-0 text-muted-foreground" /> : <CodexIcon className="size-4 shrink-0 text-muted-foreground" />}
          <div><span className="t">{m.name}</span><span className="i">{m.id}</span></div>
        </div>
        <Switch aria-label={t("settingsSystem.models.show", { name: m.name })} checked={m.provider === "codex" ? !isCodexModelHidden(m.id, hiddenModels) : !hiddenModels.includes(m.id)} onCheckedChange={() => toggleModelVisibility(m.id, m.provider)} />
      </div>)}
      {filteredModels.length === 0 && <p className="models-note" style={{ padding: "10px 16px" }}>{t("settingsSystem.models.noModels")}</p>}
    </div>
  </section>
}

function AccountsSection({ showIntro = true }: { showIntro?: boolean }) {
  const t = useT()
  const setConfig = useSetAtom(claudeLoginModalConfigAtom)
  const setOpen = useSetAtom(agentsLoginModalOpenAtom)
  const activeAccount = trpc.providerConnect.activeClaudeAccount.useQuery()
  return <section className="settings-model-accounts space-y-3" aria-label={t("settingsSystem.models.accountsTitle")}>
    <div className="settings-section-actions flex flex-wrap items-start justify-between gap-3">
      {showIntro && <div className="settings-form-intro"><h3 className="text-caption font-medium">{t("settingsSystem.models.accountsTitle")}</h3><p className="text-meta text-muted-foreground">{t("settingsSystem.models.accountsHint")}</p></div>}
      <Button size="sm" variant="outline" disabled={activeAccount.isLoading} onClick={() => { setConfig({ hideCustomModelSettingsLink: true, autoStartAuth: true }); setOpen(true) }}>
        <Plus className="size-4 mr-1" />{activeAccount.data ? t("settingsSystem.models.addAccount") : t("settingsSystem.models.connectAccount")}
      </Button>
    </div>
    <AnthropicAccountsSection />
  </section>
}

export function buildVoiceKeyInput(value: string, remove = false): { key: string } | null {
  if (remove) return { key: "" }
  const key = value.trim()
  if (!key) return null
  if (!key.startsWith("sk-")) throw new Error(translate("settingsSystem.models.keyPrefix"))
  return { key }
}

function VoiceSection({ showIntro = true }: { showIntro?: boolean }) {
  const t = useT()
  // Preserve the existing profile-scoped saved setting, but never fill the input with it.
  const [storedKey, setStoredKey] = useAtom(openaiApiKeyAtom)
  const [key, setKey] = useState("")
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  const [saving, setSaving] = useState(false)
  const saveKey = trpc.voice.setOpenAIKey.useMutation()
  const utils = trpc.useUtils()
  useSettingsFormDirty("ai-voice-key", Boolean(key.trim()))
  const save = async (remove = false) => {
    if (saving || saveKey.isPending) return
    try {
      const input = buildVoiceKeyInput(key, remove)
      if (!input) return
      setSaving(true)
      setError(null); setSaved(false)
      await saveKey.mutateAsync(input)
      setStoredKey(input.key)
      await utils.voice.isAvailable.invalidate()
      setKey(""); setSaved(true)
    } catch (reason) { setError(reason instanceof Error ? reason.message.split(key.trim() || "\u0000").join(t("settingsSystem.models.hidden")) : remove ? t("settingsSystem.models.keyDeleteFailed") : t("settingsSystem.models.keySaveFailed")) }
    finally { setSaving(false) }
  }
  return <section className="settings-model-voice space-y-3" aria-label={t("settingsSystem.models.voiceTitle")}>
    {showIntro && <div className="settings-form-intro"><h3 className="text-caption font-medium">{t("settingsSystem.models.voiceTitle")}</h3><p className="text-meta text-muted-foreground">{t("settingsSystem.models.voiceHint")}</p></div>}
    <fieldset disabled={saving || saveKey.isPending} aria-busy={saving || saveKey.isPending} className="space-y-3 min-w-0">
    <label className="block space-y-2 text-caption">{t("settingsSystem.models.openaiKey")}
      <Input type="password" value={key} onChange={event => { setKey(event.target.value); setSaved(false) }} placeholder={storedKey ? t("settingsSystem.models.keyStoredPlaceholder") : "sk-…"} autoComplete="new-password" spellCheck={false} />
    </label>
    <p className="text-meta text-muted-foreground">{t("settingsSystem.models.keyEmptyHint")}</p>
    <div className="flex flex-wrap gap-2">
      <Button size="sm" disabled={!key.trim() || saveKey.isPending} onClick={() => void save()}>{t("settingsSystem.models.saveKey")}</Button>
      {storedKey && <Button size="sm" variant="ghost" disabled={saveKey.isPending} onClick={() => void save(true)}>{t("settingsSystem.models.deleteKey")}</Button>}
    </div>
    </fieldset>
    {error && <p role="alert" className="text-meta text-negative">{error}</p>}
    {saved && <p role="status" className="text-meta text-muted-foreground">{t("settingsSystem.models.saved")}</p>}
  </section>
}

function LegacyEndpointSection({ showIntro = true }: { showIntro?: boolean }) {
  const t = translate // plain hooks only: the section is driven without a React renderer in tests; the tab remounts on open
  const availability = useProviderAvailability()
  const stored = availability.data?.customModel
  const [draft, setDraft] = useState<EndpointDraft>({ model: stored?.model ?? "", baseUrl: stored?.baseUrl ?? "", token: "" })
  const [dirty, setDirty] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  const [busy, setBusy] = useState(false)
  const update = trpc.providers.setCustomModel.useMutation()
  const clear = trpc.providers.clearCustomModel.useMutation()
  const utils = trpc.useUtils()
  useEffect(() => {
    if (!dirty) setDraft({ model: stored?.model ?? "", baseUrl: stored?.baseUrl ?? "", token: "" })
  }, [stored?.model, stored?.baseUrl, dirty])
  const edit = (field: keyof EndpointDraft, value: string) => { setDraft(prev => ({ ...prev, [field]: value })); setDirty(true); setSaved(false) }
  const invalidate = () => Promise.all([utils.providers.status.invalidate(), refreshClaudeModelCatalog(utils.claude.models)])
  const save = async () => {
    if (pending) return
    setBusy(true)
    try {
      setError(null)
      const input = buildLegacyEndpointInput(draft, stored)
      await update.mutateAsync(input)
      await invalidate()
      setDraft(prev => ({ ...prev, token: "" })); setDirty(false); setSaved(true)
    } catch (reason) { setError(reason instanceof Error ? reason.message.split(draft.token || "\u0000").join(t("settingsSystem.models.hidden")) : t("settingsSystem.models.saveConnFailed")) }
    finally { setBusy(false) }
  }
  const reset = async () => {
    if (pending) return
    setBusy(true)
    try {
      setError(null)
      await clear.mutateAsync(); await invalidate()
      setDraft({ model: "", baseUrl: "", token: "" }); setDirty(false); setSaved(true)
    } catch { setError(t("settingsSystem.models.resetFailed")) }
    finally { setBusy(false) }
  }
  const hasChanges = dirty && (draft.model !== (stored?.model ?? "") || draft.baseUrl !== (stored?.baseUrl ?? "") || Boolean(draft.token.trim()))
  useSettingsFormDirty("ai-legacy-endpoint", hasChanges)
  const pending = busy || update.isPending || clear.isPending
  return <section className="settings-model-endpoint space-y-3" aria-label={t("settingsSystem.models.endpointTitle")}>
    {showIntro && <div className="settings-form-intro"><h3 className="text-caption font-medium">{t("settingsSystem.models.endpointTitle")}</h3><p className="text-meta text-muted-foreground">{t("settingsSystem.models.endpointHint")} {t("settingsSystem.models.endpointSlot")}</p></div>}
    {!showIntro && <p className="text-meta text-muted-foreground">{t("settingsSystem.models.endpointSlot")}</p>}
    <fieldset disabled={pending} aria-busy={pending} className="space-y-3 min-w-0">
      <label className="block space-y-2 text-caption">{t("settingsSystem.models.modelId")}<Input value={draft.model} onChange={event => edit("model", event.target.value)} placeholder="claude-sonnet-4-6" spellCheck={false} /></label>
      <label className="block space-y-2 text-caption">{t("settingsSystem.models.baseUrl")}<Input value={draft.baseUrl} onChange={event => edit("baseUrl", event.target.value)} placeholder="https://api.anthropic.com" autoComplete="off" spellCheck={false} /></label>
      <label className="block space-y-2 text-caption">{t("settingsSystem.models.apiToken")}<Input type="password" value={draft.token} onChange={event => edit("token", event.target.value)} placeholder={stored ? t("settingsSystem.models.tokenKeepPlaceholder") : t("settingsSystem.models.tokenEnterPlaceholder")} autoComplete="new-password" spellCheck={false} /></label>
      <p className="text-meta text-muted-foreground">{t("settingsSystem.models.tokenEnvHint")}</p>
      <div className="flex flex-wrap gap-2"><Button size="sm" disabled={!hasChanges || pending} onClick={() => void save()}>{t("settingsSystem.models.saveConn")}</Button>{(stored || dirty) && <Button size="sm" variant="ghost" onClick={() => void reset()}>{t("settingsSystem.models.resetEndpoint")}</Button>}</div>
    </fieldset>
    {availability.error && <p role="alert" className="text-meta text-negative">{t("settingsSystem.models.loadConnFailed", { message: availability.error.message })}</p>}
    {error && <p role="alert" className="break-words text-meta text-negative">{error}</p>}
    {saved && <p role="status" className="text-meta text-muted-foreground">{t("settingsSystem.models.saved")}</p>}
  </section>
}

export type AgentsModelsSection = "all" | "models" | "accounts" | "voice" | "endpoint"

/** Each addressable section mounts only its own data hooks and draft state. */
export function AgentsModelsTab({ section = "all", embedded = false }: { section?: AgentsModelsSection; embedded?: boolean } = {}) {
  const showIntro = !embedded || section === "all"
  return <div className={embedded ? "settings-models space-y-6 min-w-0" : "settings-models space-y-6 min-w-0 p-6"}>
    {(section === "all" || section === "models") && <ModelVisibilitySection showIntro={showIntro} />}
    {(section === "all" || section === "accounts") && <AccountsSection showIntro={showIntro} />}
    {(section === "all" || section === "voice") && <VoiceSection showIntro={showIntro} />}
    {(section === "all" || section === "endpoint") && <LegacyEndpointSection showIntro={showIntro} />}
  </div>
}
