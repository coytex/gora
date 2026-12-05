import { useEffect, useState } from "react"
import { toast } from "sonner"
import { Cloud, ExternalLink, Server } from "../../icons/gora"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "../../components/ui/dialog"
import { useConfirm } from "../../components/ui/confirm-dialog"
import { useT } from "../../lib/i18n"
import { cn } from "../../lib/utils"
import { trpc } from "../../lib/trpc"
import { STUDIO_PROVIDER_PRESETS, STUDIO_PROVIDERS, type StudioError, type StudioProviderId, type StudioProviderStatus } from "../../../shared/studio"
import { errorText, failureText, keyLooksOff, studioErrorFrom } from "./studio-model"
import { StudioErrorDetail } from "./studio-error-detail"
import { StudioEnginesPanel } from "./studio-engines-panel"
import { StudioCustomProviders } from "./studio-custom-providers"

const openLink = (url: string) => {
  const api = (window as { desktopApi?: { openExternal?: (url: string) => Promise<void> } }).desktopApi
  if (api?.openExternal) void api.openExternal(url)
  else window.open(url, "_blank", "noopener")
}

/** «картинки, видео, звук»: what a provider makes, from the kinds its preset lists. */
export const providerKindsText = (kinds: readonly string[], t: (key: string) => string): string => kinds.map((kind) => t(`studioEngines.kinds.${kind}`)).join(", ")

export interface ProviderRowProps {
  provider: StudioProviderId
  status: StudioProviderStatus | undefined
  /** Saves after the server tested the key; resolves to the failure to show, or null when saved. */
  onSave: (key: string) => Promise<StudioError | null>
  onClear: () => void
  busy?: boolean
  /** The key form is open. Given by the list, which keeps one form open at a time; a row alone keeps its own. */
  editing?: boolean
  onEditingChange?: (editing: boolean) => void
}

/** One provider: its state in a line, and the key form when the owner connects it or replaces the key. */
export function StudioProviderRow({ provider, status, onSave, onClear, busy, editing: editingProp, onEditingChange }: ProviderRowProps) {
  const t = useT()
  const preset = STUDIO_PROVIDER_PRESETS[provider]
  const [ownEditing, setOwnEditing] = useState(false)
  const editing = editingProp ?? ownEditing
  const setEditing = (next: boolean) => { setOwnEditing(next); onEditingChange?.(next) }
  const [key, setKey] = useState("")
  const [saving, setSaving] = useState(false)
  const [failure, setFailure] = useState<StudioError | null>(null)
  // Another row took the form: what was typed here is a key, so it does not stay around.
  useEffect(() => { if (!editing) { setKey(""); setFailure(null) } }, [editing])
  const connected = status?.connected === true
  const own = status?.keySource === "studio"
  const tail = status?.keyTail ? `…${status.keyTail.slice(-4)}` : null

  const close = () => { setEditing(false); setKey(""); setFailure(null) }
  const submit = async () => {
    const value = key.trim()
    if (!value || saving) return
    setSaving(true)
    setFailure(null)
    try {
      const error = await onSave(value)
      if (error) setFailure(error)
      else close()
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="studio-provider" data-studio-provider-row={provider} data-connected={connected ? "" : undefined}>
      <div className="studio-provider-head">
        <div className="min-w-0">
          <div className="studio-provider-name">
            {preset.name}
            <span className="studio-provider-kinds" data-studio-provider-kinds>{providerKindsText(preset.kinds, t)}</span>
          </div>
          <div className="studio-provider-status" data-studio-provider-status>
            {!preset.needsKey ? (
              // A keyless provider has an engine instead of a key: its state is the line, and the engines panel below manages it.
              <span>{t(`studioEngines.state.${status?.engine?.state ?? "unavailable"}`)}</span>
            ) : connected && status?.keySource === "reused" ? (
              <span>{t("studio.connections.reused", { place: status.reusedFrom ?? preset.name })}{tail ? ` · ${tail}` : ""}</span>
            ) : connected ? (
              <span><span className="text-positive">{t("studio.connections.connected")}</span>{tail ? ` · ${tail}` : ""}</span>
            ) : (
              <span>{t("studio.connections.notConnected")}</span>
            )}
          </div>
        </div>
        {!editing && preset.needsKey && (
          <div className="studio-provider-actions">
            {own && <button type="button" className="studio-secondary" onClick={onClear} disabled={busy} data-studio-clear>{t("studio.connections.disconnect")}</button>}
            <button type="button" className="studio-secondary" onClick={() => setEditing(true)} data-studio-edit>
              {t(own ? "studio.connections.replaceKey" : connected ? "studio.connections.ownKey" : "studio.connections.connect")}
            </button>
          </div>
        )}
      </div>

      {status?.lastError && !editing && (
        <div className="studio-provider-error" role="alert">
          {errorText(status.lastError, t)}
          <StudioErrorDetail message={status.lastError.message} />
        </div>
      )}

      {editing && preset.needsKey && (
        <form className="studio-provider-form" onSubmit={(event) => { event.preventDefault(); void submit() }}>
          <input
            type="password"
            className="studio-input"
            value={key}
            onChange={(event) => { setKey(event.target.value); if (failure) setFailure(null) }}
            placeholder={preset.keyHint}
            aria-label={t("studio.connections.keyLabel", { provider: preset.name })}
            autoComplete="off"
            spellCheck={false}
            autoFocus
            data-studio-key-input
          />
          {keyLooksOff(provider, key) && (
            <p className="studio-provider-note" data-studio-key-warning>{t("studio.connections.prefixWarning", { provider: preset.name, prefix: preset.keyPrefix ?? "" })}</p>
          )}
          {failure && (
            <p className="studio-provider-error" role="alert">
              {errorText(failure, t)}
              <StudioErrorDetail message={failure.message} />
            </p>
          )}
          <div className="studio-provider-form-row">
            <button type="button" className="studio-link" onClick={() => openLink(preset.keyUrl)}>
              {t("studio.connections.whereKey")}
              <ExternalLink className="size-3.5" />
            </button>
            <span className="flex-1" />
            <button type="button" className="studio-secondary" onClick={close} disabled={saving}>{t("common.cancel")}</button>
            <button type="submit" className="studio-primary is-compact" disabled={!key.trim() || saving} data-studio-save-key>
              {saving ? t("studio.connections.testing") : t("studio.connections.testAndSave")}
            </button>
          </div>
        </form>
      )}
    </div>
  )
}

/** The cloud providers with their keys, and below them the local engines. Lives in the «Подключения» dialog and on the empty page. */
export type StudioConnectionsTab = "services" | "local"

/** `tab` shows one half of the list (the dialog's two tabs); without it everything shows (the empty page). */
export function StudioConnections({ tab }: { tab?: StudioConnectionsTab } = {}) {
  const t = useT()
  const utils = trpc.useUtils()
  const confirm = useConfirm()
  const providers = trpc.studio.providers.useQuery()
  const setKey = trpc.studio.setKey.useMutation()
  const clearKey = trpc.studio.clearKey.useMutation()
  const [editingProvider, setEditingProvider] = useState<StudioProviderId | null>(null)
  const refresh = () => { void utils.studio.providers.invalidate(); void utils.studio.catalog.invalidate() }

  const save = async (provider: StudioProviderId, key: string): Promise<StudioError | null> => {
    try {
      const status = await setKey.mutateAsync({ provider, key })
      refresh()
      // The server saves only a key that works and throws otherwise; a status that is still not Студия's own key is the same refusal.
      if (status.keySource !== "studio") return status.lastError ?? { code: "unauthorized", message: null }
      toast.success(t("studio.connections.saved", { provider: STUDIO_PROVIDER_PRESETS[provider].name }))
      return null
    } catch (error) {
      // A key the provider refused: the server's reason (unauthorized, no credits, no connection…) is in the error.
      return studioErrorFrom(error)
    }
  }

  const clear = async (provider: StudioProviderId) => {
    const name = STUDIO_PROVIDER_PRESETS[provider].name
    if (!(await confirm({ title: t("studio.connections.disconnectTitle", { provider: name }), description: t("studio.connections.disconnectText"), confirmText: t("studio.connections.disconnect") }))) return
    try {
      await clearKey.mutateAsync({ provider })
      refresh()
    } catch (error) {
      toast.error(t("studio.connections.disconnectFailed", { provider: name }), { description: failureText(error, t) })
    }
  }

  return (
    <div className="studio-providers">
      {tab !== "local" && STUDIO_PROVIDERS.filter((provider) => STUDIO_PROVIDER_PRESETS[provider].needsKey).map((provider) => (
        <StudioProviderRow
          key={provider}
          provider={provider}
          status={providers.data?.find((status) => status.id === provider)}
          onSave={(key) => save(provider, key)}
          onClear={() => void clear(provider)}
          busy={clearKey.isPending}
          editing={editingProvider === provider}
          onEditingChange={(editing) => setEditingProvider((current) => (editing ? provider : current === provider ? null : current))}
        />
      ))}
      {tab !== "local" && <p className="studio-providers-note">{t("studio.connections.keyNote")}</p>}
      {tab !== "local" && <StudioCustomProviders />}
      {tab !== "services" && <StudioEnginesPanel />}
    </div>
  )
}

const TAB_ICONS = { services: Cloud, local: Server } as const

export function StudioConnectionsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const t = useT()
  const [tab, setTab] = useState<StudioConnectionsTab>("services")
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="studio-connections-dialog">
        {/* The head stays while the body scrolls: the title and the close button never leave. */}
        <div className="studio-dialog-head">
          <div>
            <DialogTitle className="studio-dialog-title">{t("studio.connections.title")}</DialogTitle>
            <DialogDescription className="studio-dialog-text">{t("studio.connections.text")}</DialogDescription>
          </div>
          <div role="tablist" aria-label={t("studio.connections.title")} className="studio-conn-tabs">
            {(["services", "local"] as const).map((id) => {
              const Icon = TAB_ICONS[id]
              return (
                <button key={id} type="button" role="tab" aria-selected={tab === id} aria-label={t(`studio.connections.tabs.${id}`)} title={t(`studio.connections.tabs.${id}`)}
                  className={cn("studio-conn-tab", tab === id && "is-active")} onClick={() => setTab(id)} data-studio-conn-tab={id}>
                  <Icon className="size-3.5" aria-hidden="true" />
                  {tab === id && <span>{t(`studio.connections.tabs.${id}`)}</span>}
                </button>
              )
            })}
          </div>
        </div>
        <div className="studio-dialog-body" role="tabpanel">
          <StudioConnections tab={tab} />
        </div>
      </DialogContent>
    </Dialog>
  )
}
