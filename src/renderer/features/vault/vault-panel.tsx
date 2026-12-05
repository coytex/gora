import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { flushSync } from "react-dom"
import {
  Archive,
  ChevronRight,
  File,
  Folder,
  FolderPlus,
  HardDrive,
  History,
  KeyRound,
  LockKeyhole,
  RefreshCw,
  Search,
  ShieldCheck,
  Trash2,
  Upload,
  X,
} from "lucide-react"
import type {
  VaultDisclosureRecipient,
  VaultOwnerApi,
  VaultOwnerCommand,
  VaultOwnerPreview,
  VaultOwnerState,
} from "../../../shared/vault-owner-api"
import type { CatalogNode } from "../../../shared/vault/types"
import { runVaultPrivateRequest } from "./private-request"
import { vaultBreadcrumbs, vaultBytes, visibleVaultNodes } from "./view-model"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../components/ui/select"
import { Button, buttonVariants } from "../../components/ui/button"
import { IconAction } from "../../components/ui/icon-action"
import { FolderInput, FolderOpen, Pencil, RotateCcw } from "../../icons/gora"
import { translate, useIntlLocale, useT } from "../../lib/i18n"
import { isLinux, isWindows } from "../../lib/utils/platform"
import { SettingsActions, SettingsCaption, SettingsGroup, SettingsSection, SettingsStatus, type SettingsStatusTone } from "../settings/settings-layout"

const VAULT_ROOT = "__vault_root__"

const button = buttonVariants({ variant: "ghost", size: "sm" }) + " text-muted-foreground"
const inputClass =
  "w-full rounded-sm border border-border bg-background px-2 py-2 text-body"
type Area = "files" | "trash" | "access" | "security"
export interface VaultPanelProps {
  api?: VaultOwnerApi
  initialState?: VaultOwnerState
  disclosureRequestId?: string
  /** Inside a settings page: the section owns the title, the panel brings no outer padding. */
  embedded?: boolean
}

/** Files workspace for the owner. Passwords and recovery keys have no renderer form. */
export function VaultPanel({
  api: suppliedApi,
  initialState,
  disclosureRequestId,
  embedded = false,
}: VaultPanelProps) {
  const t = useT()
  const locale = useIntlLocale()
  const api =
    suppliedApi ??
    (typeof window !== "undefined"
      ? (window as Window & { vaultOwner?: VaultOwnerApi }).vaultOwner
      : undefined)
  const [state, setState] = useState<VaultOwnerState | null>(
      initialState ?? null,
    ),
    [area, setArea] = useState<Area>("files"),
    [parent, setParent] = useState<string | null>(null),
    [selectedId, setSelectedId] = useState<string | null>(null),
    [versionId, setVersionId] = useState<string | null>(null),
    [query, setQuery] = useState(""),
    [matches, setMatches] = useState<Set<string>>(),
    [busy, setBusy] = useState(false),
    [failure, setFailure] = useState<string | null>(null),
    [preview, setPreview] = useState<VaultOwnerPreview | null>(null),
    [form, setForm] = useState<"folder" | "rename" | "move" | null>(null),
    [name, setName] = useState(""),
    [destination, setDestination] = useState<string>(""),
    [requestId, setRequestId] = useState(disclosureRequestId ?? ""),
    [recipient, setRecipient] = useState<VaultDisclosureRecipient | null>(null),
    [duration, setDuration] = useState("5")
  const epoch = useRef(0)
  const clearPrivate = useCallback(() => {
    epoch.current++
    setBusy(false)
    setPreview(null)
    setSelectedId(null)
    setVersionId(null)
    setQuery("")
    setMatches(undefined)
    setRecipient(null)
    setName("")
    setForm(null)
    setState((current) =>
      current
        ? {
            ...current,
            state: "locked",
            files: [],
            quota: null,
            disclosures: [],
            needsHeadTrust: false,
          }
        : current,
    )
  }, [])
  useEffect(
    () =>
      api?.onPurge(() => {
        flushSync(clearPrivate)
      }),
    [api, clearPrivate],
  )
  const acceptState = useCallback((next: VaultOwnerState) => {
    if (
      next.state === "locked" ||
      next.needsHeadTrust ||
      next.privateViewBlocked ||
      next.broadControlBlocked
    ) {
      epoch.current++
      setPreview(null)
      setSelectedId(null)
      setVersionId(null)
      setQuery("")
      setMatches(undefined)
      setRecipient(null)
    }
    setState(next)
  }, [])
  useEffect(() => {
    if (!api) return
    let cancelled = false
    const refresh = () => {
      if (!busy)
        void runVaultPrivateRequest({
          epoch,
          request: () => api.getState(),
          active: () => !cancelled,
          onValue: acceptState,
          onError: () => setFailure(translate("life.vault.unavailableNow")),
        })
    }
    refresh()
    const timer = setInterval(refresh, 5000)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [api, busy, acceptState])
  useEffect(() => {
    if (!api || state?.state !== "unlocked" || !query.trim()) {
      setMatches(undefined)
      return
    }
    let cancelled = false
    const timer = setTimeout(() => {
      void runVaultPrivateRequest({
        epoch,
        request: () => api.search(query),
        active: () => !cancelled,
        onValue: (results) => setMatches(new Set(results.map((r) => r.fileId))),
      })
    }, 200)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [api, query, state?.state])
  const run = async (operation: () => Promise<VaultOwnerState>) => {
    if (!api || busy) return
    setBusy(true)
    setFailure(null)
    await runVaultPrivateRequest({
      epoch,
      request: operation,
      onValue: acceptState,
      onError: (failure) =>
        setFailure(
          failure instanceof Error
            ? failure.message
            : translate("life.vault.actionFailed"),
        ),
      onSettled: () => setBusy(false),
    })
  }
  const command = (value: VaultOwnerCommand) => {
    if (value.action === "lock" || value.action === "backup-restore")
      clearPrivate()
    return run(() => api!.command(value))
  }
  const writeDisabled = busy || !api || state?.readOnly === true
  const nodes = state?.files ?? [],
    selected = nodes.find((n) => n.id === selectedId),
    selectedVersion = selected?.versions?.find(
      (v) => v.id === (versionId ?? selected.current_version),
    ),
    rows = useMemo(
      () =>
        visibleVaultNodes(nodes, {
          parent,
          trash: area === "trash",
          query,
          matches,
        }),
      [nodes, parent, area, query, matches],
    )
  const choose = (node: CatalogNode) => {
    epoch.current++
    setBusy(false)
    setPreview(null)
    setSelectedId(node.id)
    setVersionId(node.current_version ?? null)
    setForm(null)
  }
  const openPreview = async () => {
    if (!api || !selected || !selectedVersion || busy) return
    epoch.current++
    setBusy(true)
    setFailure(null)
    await runVaultPrivateRequest({
      epoch,
      request: () =>
        api.preview({ id: selected.id, versionId: selectedVersion.id }),
      onValue: setPreview,
      onError: (failure) =>
        setFailure(
          failure instanceof Error
            ? failure.message
            : translate("life.vault.previewFailed"),
        ),
      onSettled: () => setBusy(false),
    })
  }
  const reviewRecipient = () => {
    if (!api || busy || !requestId.trim()) return
    setBusy(true)
    setFailure(null)
    void runVaultPrivateRequest({
      epoch,
      request: () => api.disclosureRequest(requestId.trim()),
      onValue: setRecipient,
      onError: (failure) =>
        setFailure(
          failure instanceof Error ? failure.message : translate("life.vault.requestUnavailable"),
        ),
      onSettled: () => setBusy(false),
    })
  }
  const openForm = (value: "folder" | "rename" | "move") => {
    setForm(value)
    setName(value === "folder" ? "" : (selected?.name ?? ""))
    setDestination(selected?.parent ?? "")
  }
  const submitForm = () => {
    if (!name.trim()) return
    if (form === "folder")
      void command({ action: "folder", name: name.trim(), parent })
    if (form === "rename" && selected)
      void command({ action: "rename", id: selected.id, name: name.trim() })
    if (form === "move" && selected)
      void command({
        action: "move",
        id: selected.id,
        parent: destination || null,
        name: name.trim(),
      })
    setForm(null)
  }
  const nav = (value: Area) => {
    epoch.current++
    setBusy(false)
    setArea(value)
    setSelectedId(null)
    setPreview(null)
    setForm(null)
    setQuery("")
    setMatches(undefined)
  }
  if (!state) {
    const line = failure ?? t("life.vault.opening")
    if (embedded)
      return (
        <SettingsSection id="vault" title={t("life.vault.title")} description={t("life.vault.description")}>
          <SettingsGroup>
            <SettingsStatus tone={failure ? "error" : "busy"}>{line}</SettingsStatus>
          </SettingsGroup>
        </SettingsSection>
      )
    return (
      <div className="flex h-full items-center justify-center text-body text-muted-foreground">
        {line}
      </div>
    )
  }
  const ready =
    state.state === "unlocked" &&
    !state.needsHeadTrust &&
    !state.privateViewBlocked &&
    !state.broadControlBlocked
  const subtitle = ready
    ? state.readOnly
      ? t("life.vault.subtitle.backupReadOnly")
      : t("life.vault.subtitle.openHere")
    : state.needsHeadTrust
      ? t("life.vault.subtitle.confirmCatalog")
      : state.state === "unlocked"
        ? t("life.vault.subtitle.paused")
        : t("life.vault.subtitle.locked")
  const tone: SettingsStatusTone = ready ? "ok" : state.needsHeadTrust || state.state === "unlocked" ? "warning" : "neutral"
  const headerActions = (
    <>
      {state.state === "unlocked" && (
        <IconAction
          label={state.readOnly ? t("life.vault.closeCopy") : t("life.vault.lock")}
          disabled={busy}
          onClick={() => void command({ action: "lock" })}
        >
          <LockKeyhole />
        </IconAction>
      )}
      <IconAction
        label={t("life.vault.refreshState")}
        disabled={busy || !api}
        onClick={() => void command({ action: "refresh" })}
      >
        <RefreshCw />
      </IconAction>
    </>
  )
  const notices = (
    <>
      {state.readOnly && (
        <SettingsCaption>
          {t("life.vault.readOnlyNotice")}
        </SettingsCaption>
      )}
      {failure && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-md border border-destructive/25 bg-destructive/5 px-3 py-2 text-meta text-destructive"
        >
          {failure}
          <Button
            variant="ghost"
            size="icon"
            className="h-6 w-6 text-destructive"
            aria-label={t("life.vault.dismissError")}
            onClick={() => setFailure(null)}
          >
            <X className="size-4" />
          </Button>
        </div>
      )}
      {busy && (
        <SettingsStatus tone="busy">
          {t("life.vault.working")}
        </SettingsStatus>
      )}
    </>
  )
  // Finder disk and Keychain quick access are macOS features: not drawn on Windows and Linux
  const macOnlyHidden = isWindows() || isLinux()
  const locked = (
    <SettingsGroup aria-label={t("life.vault.stateAria")}>
      <SettingsStatus tone={tone}>
        <span className="text-muted-foreground">{t("life.vault.stateLabel")}</span> {subtitle}
      </SettingsStatus>
      {!api && (
        <SettingsCaption data-testid="vault-unavailable-hint">
          {t("life.vault.macOnly")}
        </SettingsCaption>
      )}
      {state.broadControlBlocked && (
        <SettingsCaption className="text-amber-700 dark:text-amber-400">
          {t("life.vault.broadControlBlocked")}
        </SettingsCaption>
      )}
      {state.state === "unlocked" && state.privateViewBlocked && (
        <div className="settings-stack settings-stack-tight">
          <SettingsCaption className="text-foreground">
            {state.privateVolume?.message ??
              t("life.vault.privateViewBlocked")}
          </SettingsCaption>
          {!state.broadControlBlocked &&
            state.privateVolume?.state === "busy" && (
              <SettingsActions>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={writeDisabled}
                  onClick={() => void command({ action: "resume-mount" })}
                >
                  {t("life.vault.backToFiles")}
                </Button>
              </SettingsActions>
            )}
        </div>
      )}
      <SettingsActions>
        {state.needsHeadTrust ? (
          <Button
            size="sm"
            disabled={busy || state.broadControlBlocked || !api}
            onClick={() => void command({ action: "accept-head" })}
          >
            {t("life.vault.verifyCatalog")}
          </Button>
        ) : state.vaultId ? (
          <>
            <Button
              size="sm"
              disabled={
                busy ||
                state.state === "unlocked" ||
                state.broadControlBlocked ||
                !api
              }
              onClick={() => void command({ action: "unlock" })}
            >
              <KeyRound className="mr-2 size-4" />
              {t("life.vault.unlockPassword")}
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={
                busy ||
                state.state === "unlocked" ||
                state.broadControlBlocked ||
                !api
              }
              onClick={() => void command({ action: "recover" })}
            >
              {t("life.vault.useRecoveryKey")}
            </Button>
          </>
        ) : (
          <Button
            size="sm"
            disabled={busy || state.broadControlBlocked || !api}
            onClick={() => void command({ action: "create" })}
          >
            {t("life.vault.create")}
          </Button>
        )}
        <Button
          variant="outline"
          size="sm"
          disabled={busy || state.broadControlBlocked || !api}
          onClick={() => void command({ action: "backup-restore" })}
        >
          {t("life.vault.openBackup")}
        </Button>
      </SettingsActions>
      <SettingsCaption>
        {t("life.vault.encryptionNotice")}
      </SettingsCaption>
    </SettingsGroup>
  )
  const content = (
    <>
      {notices}
      {!ready ? (
        locked
      ) : (
        <div className={embedded ? "settings-group flex min-h-0 flex-col overflow-hidden" : "flex min-h-0 flex-1 flex-col"} style={embedded ? { maxHeight: 640 } : undefined}>
          <div className="shrink-0 px-5">
            <nav
              className="flex flex-wrap gap-x-5 border-b border-border/55"
              aria-label={t("life.vault.sectionsAria")}
            >
              {(
                [
                  { id: "files", label: t("life.vault.area.files"), icon: Folder },
                  { id: "trash", label: t("life.vault.area.trash"), icon: Trash2 },
                  { id: "access", label: t("life.vault.area.access"), icon: History },
                  {
                    id: "security",
                    label: t("life.vault.area.security"),
                    icon: ShieldCheck,
                  },
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  onClick={() => nav(item.id)}
                  aria-current={area === item.id ? "page" : undefined}
                  className={`relative -mb-px flex items-center gap-2 border-b-2 px-0 py-3 text-left text-meta font-medium transition-colors ${area === item.id ? "border-foreground text-foreground" : "border-transparent text-muted-foreground hover:text-foreground"}`}
                >
                  <item.icon className="h-4 w-4" />
                  {item.label}
                </button>
              ))}
            </nav>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 py-3 text-meta text-muted-foreground">
              <div className="flex items-center gap-2">
                <HardDrive className="h-4 w-4" />
                {t("life.vault.storage")}
              </div>
              {state.quota && (
                <>
                  <p>
                    {vaultBytes(state.quota.used_bytes)}
                    {state.quota.limit_bytes !== null
                      ? ` ${t("life.vault.quotaOf", { limit: vaultBytes(state.quota.limit_bytes) })}`
                      : ` ${t("life.vault.quotaUsed")}`}
                  </p>
                  <p>{vaultBytes(state.quota.staged_bytes)} {t("life.vault.quotaUploading")}</p>
                </>
              )}
              <p>
                {t("life.vault.recoveryKeyColon")}{" "}
                {state.recoveryVerified ? t("life.vault.verified") : t("life.vault.notVerified")}
              </p>
            </div>
          </div>
          {area === "security" ? (
            <div className="flex-1 divide-y divide-border/40 overflow-y-auto px-5">
              <div className="py-5">
                <h2 className="text-lead font-semibold">
                  {t("life.vault.passwordTitle")}
                </h2>
                <p className="mt-1 text-meta text-muted-foreground">
                  {t("life.vault.recoveryKey")}{" "}
                  {state.recoveryVerified ? t("life.vault.verified") : t("life.vault.notVerified")}.{" "}
                  {state.head
                    ? t("life.vault.confirmedRevision", { revision: state.head.revision })
                    : ""}
                </p>
                <div className="mt-3 flex flex-wrap gap-2">
                  {(
                    [
                      {
                        action: "verify-recovery",
                        label: t("life.vault.verifyRecovery"),
                      },
                      { action: "change-password", label: t("life.vault.changePassword") },
                      {
                        action: "rotate-recovery",
                        label: t("life.vault.rotateRecovery"),
                      },
                      {
                        action: "backup-export",
                        label: t("life.vault.exportBackup"),
                      },
                      {
                        action: "backup-restore",
                        label: t("life.vault.openBackup"),
                      },
                    ] as const
                  ).map((item) => (
                    <button
                      key={item.action}
                      className={button}
                      disabled={writeDisabled}
                      onClick={() => void command({ action: item.action })}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              </div>
              {!macOnlyHidden && <div className="py-5">
                <h3 className="text-body font-medium">{t("life.vault.finderTitle")}</h3>
                <p className="mt-1 text-meta text-muted-foreground">
                  {state.privateVolume
                    ? ((
                        {
                          unmounted: t("life.vault.volume.unmounted"),
                          mounted: t("life.vault.volume.mounted"),
                          quiescing: t("life.vault.volume.quiescing"),
                          busy: t("life.vault.volume.busy"),
                          error: t("life.vault.volume.error"),
                        } as Record<string, string>
                      )[state.privateVolume.state] ?? state.privateVolume.state)
                    : t("life.vault.volume.unavailable")}
                </p>
                <p className="mt-2 max-w-2xl text-meta leading-relaxed text-muted-foreground">
                  {state.privateVolume?.cacheNotice ??
                    t("life.vault.cacheNotice")}
                </p>
                {state.privateVolume?.message && (
                  <p className="mt-2 text-meta text-amber-600">
                    {state.privateVolume.message}
                  </p>
                )}
                <div className="mt-3 flex flex-wrap gap-2">
                  <button
                    className={button}
                    disabled={
                      busy ||
                      !api ||
                      !state.privateVolume ||
                      state.privateVolume.state !== "unmounted"
                    }
                    onClick={() => void command({ action: "mount" })}
                  >
                    {t("life.vault.openInFinder")}
                  </button>
                  <button
                    className={button}
                    disabled={
                      busy ||
                      !api ||
                      !state.privateVolume ||
                      state.privateVolume.state === "unmounted"
                    }
                    onClick={() => void command({ action: "unmount" })}
                  >
                    {t("life.vault.unmount")}
                  </button>
                  {state.privateVolume?.state === "busy" && (
                    <button
                      className={button}
                      disabled={writeDisabled}
                      onClick={() => void command({ action: "resume-mount" })}
                    >
                      {t("life.vault.resumeMount")}
                    </button>
                  )}
                </div>
              </div>}
              {!macOnlyHidden && <div className="py-5">
                <h3 className="text-body font-medium">
                  {t("life.vault.convenienceTitle")}
                </h3>
                <p className="mt-1 max-w-2xl text-meta leading-relaxed text-muted-foreground">
                  {t("life.vault.convenienceBody")}
                </p>
                <div className="mt-3 flex gap-2">
                  <button
                    className={button}
                    disabled={writeDisabled}
                    onClick={() =>
                      void command({ action: "convenience", enabled: true })
                    }
                  >
                    {t("life.vault.saveKeychain")}
                  </button>
                  <button
                    className={button}
                    disabled={writeDisabled}
                    onClick={() =>
                      void command({ action: "convenience", enabled: false })
                    }
                  >
                    {t("life.vault.removeKeychain")}
                  </button>
                </div>
              </div>}
              {state.notices.map((notice, index) => (
                <p
                  key={index}
                  className="py-3 text-meta leading-relaxed text-muted-foreground"
                >
                  {notice}
                </p>
              ))}
            </div>
          ) : area === "access" ? (
            <div className="flex-1 space-y-5 overflow-y-auto p-6">
              <div>
                <h2 className="text-lead font-semibold">
                  {t("life.vault.disclosedTitle")}
                </h2>
                <p className="mt-1 max-w-2xl text-meta leading-relaxed text-muted-foreground">
                  {t("life.vault.disclosedBody")}
                </p>
              </div>
              {state.disclosures.length === 0 && (
                <p className="text-body text-muted-foreground">
                  {t("life.vault.noDisclosures")}
                </p>
              )}
              {state.disclosures.map((receipt) => (
                <div
                  key={receipt.id}
                  className="border-b border-border/40 py-4"
                >
                  <div className="flex justify-between gap-3">
                    <div>
                      <p className="text-body font-medium">{receipt.recipient}</p>
                      <p className="mt-1 text-meta text-muted-foreground">
                        {receipt.providerId} · {t("life.vault.run", { id: receipt.runId })}
                      </p>
                    </div>
                    <span className="text-meta text-muted-foreground">
                      {
                        {
                          active: t("life.vault.receipt.active"),
                          expired: t("life.vault.receipt.expired"),
                          revoked: t("life.vault.receipt.revoked"),
                        }[receipt.state]
                      }
                      {receipt.cleanupPending
                        ? ` · ${t("life.vault.receipt.cleanupPending")}`
                        : ""}
                    </span>
                  </div>
                  <p className="mt-3 text-meta">
                    {receipt.files
                      .map((f) => `${f.name} (${f.versionId.slice(0, 12)})`)
                      .join(", ")}
                  </p>
                  <p className="mt-1 text-meta text-muted-foreground">
                    {t("life.vault.until", { date: new Date(receipt.expiresAt).toLocaleString(locale) })}
                  </p>
                  {(receipt.state === "active" || receipt.cleanupPending) && (
                    <button
                      className={`${button} mt-3`}
                      disabled={writeDisabled}
                      onClick={() =>
                        void command({
                          action: "revoke-disclosure",
                          id: receipt.id,
                        })
                      }
                    >
                      {t("life.vault.revoke")}
                    </button>
                  )}
                </div>
              ))}
            </div>
          ) : (
            <div className="flex min-w-0 flex-1 flex-col">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-5 py-3">
                <div className="flex items-center gap-1 text-meta">
                  <button
                    onClick={() => {
                      setParent(null)
                      setSelectedId(null)
                    }}
                    className="hover:underline"
                  >
                    {area === "trash" ? t("life.vault.area.trash") : t("life.vault.allFiles")}
                  </button>
                  {area !== "trash" &&
                    vaultBreadcrumbs(nodes, parent).map((folder) => (
                      <span key={folder.id} className="flex items-center gap-1">
                        <ChevronRight className="h-3 w-3" />
                        <button
                          className="max-w-32 truncate hover:underline"
                          onClick={() => {
                            setParent(folder.id)
                            setSelectedId(null)
                          }}
                        >
                          {folder.name}
                        </button>
                      </span>
                    ))}
                </div>
                <div className="flex items-center gap-2">
                  {area !== "trash" && (
                    <>
                      <IconAction
                        label={t("life.vault.newFolder")}
                        disabled={writeDisabled}
                        onClick={() => openForm("folder")}
                      >
                        <FolderPlus />
                      </IconAction>
                      <button
                        className={button}
                        disabled={writeDisabled}
                        onClick={() =>
                          void command({ action: "import", parent })
                        }
                      >
                        <Upload className="h-4 w-4" />
                        {t("life.vault.addFiles")}
                      </button>
                    </>
                  )}
                </div>
              </div>
              <div className="flex items-center gap-2 border-b border-border px-5 py-2">
                <Search className="h-4 w-4 text-muted-foreground" />
                <input
                  className="min-w-0 flex-1 bg-transparent py-1 text-meta outline-none"
                  aria-label={t("life.vault.searchAria")}
                  placeholder={t("life.vault.searchPlaceholder")}
                  value={query}
                  onChange={(e) => {
                    epoch.current++
                    setBusy(false)
                    setQuery(e.target.value)
                    setMatches(undefined)
                  }}
                />
                <IconAction
                  label={t("life.vault.reindex")}
                  size="sm"
                  disabled={writeDisabled}
                  onClick={() => void command({ action: "reindex" })}
                >
                  <RefreshCw />
                </IconAction>
              </div>
              {form && (
                <form
                  className="flex flex-wrap items-center gap-2 border-b border-border bg-muted/20 px-5 py-3"
                  onSubmit={(event) => {
                    event.preventDefault()
                    submitForm()
                  }}
                >
                  <input
                    autoFocus
                    className={`${inputClass} max-w-56`}
                    aria-label={
                      form === "folder" ? t("life.vault.folderName") : t("life.vault.fileName")
                    }
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder={t("life.vault.namePlaceholder")}
                  />
                  {form === "move" && (
                    <Select
                      value={destination || VAULT_ROOT}
                      onValueChange={(v) => setDestination(v === VAULT_ROOT ? "" : v)}
                    >
                      <SelectTrigger aria-label={t("life.vault.moveTo")} className="h-8 max-w-56 text-meta">
                        <SelectValue placeholder={t("life.vault.allFiles")} />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value={VAULT_ROOT}>{t("life.vault.allFiles")}</SelectItem>
                        {nodes
                          .filter(
                            (n) =>
                              n.kind === "folder" &&
                              n.trashed_at === null &&
                              n.id !== selectedId &&
                              !vaultBreadcrumbs(nodes, n.parent).some(
                                (p) =>
                                  p.id === selectedId || p.trashed_at !== null,
                              ),
                          )
                          .map((n) => (
                            <SelectItem key={n.id} value={n.id}>
                              {[
                                ...vaultBreadcrumbs(nodes, n.parent).map(
                                  (p) => p.name,
                                ),
                                n.name,
                              ].join(" / ")}
                            </SelectItem>
                          ))}
                      </SelectContent>
                    </Select>
                  )}
                  <button
                    className={button}
                    disabled={!name.trim() || busy || !api}
                    type="submit"
                  >
                    {form === "folder" ? t("life.vault.createFolder") : t("common.save")}
                  </button>
                  <button
                    className={button}
                    type="button"
                    onClick={() => setForm(null)}
                  >
                    {t("common.cancel")}
                  </button>
                </form>
              )}
              <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
                <div
                  className="min-w-0 flex-1 overflow-y-auto p-2"
                  role="list"
                  aria-label={t("life.vault.personalFiles")}
                >
                  {rows.length === 0 && (
                    <p className="p-8 text-center text-body text-muted-foreground">
                      {query
                        ? t("life.vault.nothingFound")
                        : area === "trash"
                          ? t("life.vault.trashEmpty")
                          : t("life.vault.filesEmpty")}
                    </p>
                  )}
                  {rows.map((item) => (
                    <button
                      key={item.id}
                      role="listitem"
                      onClick={() => choose(item)}
                      onDoubleClick={() => {
                        if (item.kind === "folder" && area !== "trash") {
                          setParent(item.id)
                          setSelectedId(null)
                          setQuery("")
                        }
                      }}
                      className={`flex w-full items-center gap-3 rounded-md px-3 py-3 text-left hover:bg-muted/50 ${selectedId === item.id ? "bg-muted" : ""}`}
                    >
                      {item.kind === "folder" ? (
                        <Folder className="h-5 w-5 shrink-0 text-muted-foreground" />
                      ) : (
                        <File className="h-5 w-5 shrink-0 text-muted-foreground" />
                      )}
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-body">
                          {item.name}
                        </span>
                        <span className="mt-1 block text-meta text-muted-foreground">
                          {item.kind === "folder"
                            ? t("life.vault.folder")
                            : `${vaultBytes(item.size ?? 0)} · ${t("life.vault.versionCount", { count: item.versions?.length ?? 0 })}`}
                          {query && item.parent
                            ? ` · ${vaultBreadcrumbs(nodes, item.parent)
                                .map((p) => p.name)
                                .join(" / ")}`
                            : ""}
                        </span>
                      </span>
                      <span className="hidden text-meta text-muted-foreground xl:block">
                        {new Date(item.modified_at).toLocaleDateString(locale)}
                      </span>
                    </button>
                  ))}
                </div>
                {selected && (
                  <aside className="w-full shrink-0 space-y-4 overflow-y-auto border-t border-border p-4 lg:w-80 lg:border-l lg:border-t-0">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <h2 className="break-words text-body font-semibold">
                          {selected.name}
                        </h2>
                        <p className="mt-1 text-meta text-muted-foreground">
                          {selected.kind === "folder"
                            ? t("life.vault.folder")
                            : (selected.mime ?? t("life.vault.file"))}
                        </p>
                      </div>
                      <button
                        aria-label={t("life.vault.closeDetails")}
                        onClick={() => {
                          epoch.current++
                          setBusy(false)
                          setSelectedId(null)
                          setPreview(null)
                          setRecipient(null)
                        }}
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </div>
                    {area === "trash" ? (
                      <div className="flex flex-wrap items-center gap-1">
                        <IconAction
                          label={t("life.vault.restore")}
                          disabled={writeDisabled}
                          onClick={() =>
                            void command({ action: "restore", id: selected.id })
                          }
                        >
                          <RotateCcw />
                        </IconAction>
                        <button
                          className={button}
                          disabled={writeDisabled}
                          onClick={() =>
                            void command({ action: "purge", id: selected.id })
                          }
                        >
                          {t("life.vault.deleteForever")}
                        </button>
                      </div>
                    ) : (
                      <>
                        <div className="flex flex-wrap gap-1">
                          {selected.kind === "folder" && (
                            <IconAction
                              label={t("life.vault.openFolder")}
                              onClick={() => {
                                setParent(selected.id)
                                setSelectedId(null)
                                setQuery("")
                              }}
                            >
                              <FolderOpen />
                            </IconAction>
                          )}
                          <IconAction
                            label={t("common.rename")}
                            disabled={writeDisabled}
                            onClick={() => openForm("rename")}
                          >
                            <Pencil />
                          </IconAction>
                          <IconAction
                            label={t("life.vault.move")}
                            disabled={writeDisabled}
                            onClick={() => openForm("move")}
                          >
                            <FolderInput />
                          </IconAction>
                          <IconAction
                            label={t("life.vault.toTrash")}
                            danger
                            disabled={writeDisabled}
                            onClick={() =>
                              void command({ action: "trash", id: selected.id })
                            }
                          >
                            <Trash2 />
                          </IconAction>
                        </div>
                        {selected.kind === "file" && selectedVersion && (
                          <>
                            <div>
                              <label
                                htmlFor="vault-version"
                                className="text-meta font-medium"
                              >
                                {t("life.vault.versions")}
                              </label>
                              <Select
                                value={selectedVersion.id}
                                onValueChange={(v) => {
                                  epoch.current++
                                  setVersionId(v)
                                  setPreview(null)
                                  setRecipient(null)
                                }}
                              >
                                <SelectTrigger id="vault-version" className="mt-2 h-8 text-meta">
                                  <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                  {selected.versions?.map((v) => (
                                    <SelectItem key={v.id} value={v.id}>
                                      {new Date(v.created_at).toLocaleString(locale)} ·{" "}
                                      {vaultBytes(v.size)}
                                      {v.id === selected.current_version
                                        ? ` · ${t("life.vault.currentVersion")}`
                                        : ""}
                                      {v.conflict_of ? ` · ${t("life.vault.conflict")}` : ""}
                                    </SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                              <p className="mt-1 break-all font-mono text-meta text-muted-foreground">
                                {selectedVersion.id}
                              </p>
                              {selectedVersion.source_changed && (
                                <p className="mt-2 text-meta text-amber-600">
                                  {t("life.vault.sourceChanged")}
                                </p>
                              )}
                              <div className="mt-2 flex flex-wrap gap-2">
                                <button
                                  className={button}
                                  disabled={busy || !api}
                                  onClick={() => void openPreview()}
                                >
                                  {t("life.vault.preview")}
                                </button>
                                <button
                                  className={button}
                                  disabled={busy || !api}
                                  onClick={() =>
                                    void command({
                                      action: "export",
                                      id: selected.id,
                                      versionId: selectedVersion.id,
                                    })
                                  }
                                >
                                  {t("life.vault.exportPlain")}
                                </button>
                                <button
                                  className={button}
                                  disabled={writeDisabled}
                                  onClick={() =>
                                    void command({
                                      action: "import",
                                      parent: selected.parent,
                                      fileId: selected.id,
                                      expectedVersion:
                                        selected.current_version!,
                                    })
                                  }
                                >
                                  {t("life.vault.addVersion")}
                                </button>
                                {selectedVersion.id !==
                                  selected.current_version && (
                                  <>
                                    <button
                                      className={button}
                                      disabled={writeDisabled}
                                      onClick={() =>
                                        void command({
                                          action: "version-current",
                                          id: selected.id,
                                          versionId: selectedVersion.id,
                                          expectedVersion:
                                            selected.current_version!,
                                        })
                                      }
                                    >
                                      {t("life.vault.makeCurrent")}
                                    </button>
                                    <button
                                      className={button}
                                      disabled={writeDisabled}
                                      onClick={() =>
                                        void command({
                                          action: "version-purge",
                                          id: selected.id,
                                          versionId: selectedVersion.id,
                                          expectedVersion:
                                            selected.current_version!,
                                        })
                                      }
                                    >
                                      {t("life.vault.deleteVersion")}
                                    </button>
                                  </>
                                )}
                              </div>
                            </div>
                            {preview && (
                              <div className="space-y-2 rounded-lg border border-border p-3">
                                {preview.kind === "text" && (
                                  <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words text-meta">
                                    {preview.text}
                                  </pre>
                                )}
                                {preview.kind === "image" && (
                                  <img
                                    src={preview.dataUrl}
                                    alt={t("life.vault.previewAlt", { name: selected.name })}
                                    className="max-h-72 w-full object-contain"
                                  />
                                )}
                                {preview.truncated && (
                                  <p className="text-meta text-muted-foreground">
                                    {t("life.vault.truncated")}
                                  </p>
                                )}
                                <p className="text-meta leading-relaxed text-muted-foreground">
                                  {preview.notice}
                                </p>
                              </div>
                            )}
                            <div className="space-y-2 border-t border-border pt-4">
                              <h3 className="text-meta font-semibold">
                                {t("life.vault.discloseTitle")}
                              </h3>
                              <p className="text-meta leading-relaxed text-muted-foreground">
                                {t("life.vault.discloseBody")}
                              </p>
                              <input
                                aria-label={t("life.vault.requestIdAria")}
                                className={inputClass}
                                placeholder={t("life.vault.requestIdPlaceholder")}
                                value={requestId}
                                onChange={(e) => {
                                  epoch.current++
                                  setBusy(false)
                                  setRequestId(e.target.value)
                                  setRecipient(null)
                                }}
                              />
                              <button
                                className={button}
                                disabled={busy || !api || !requestId.trim()}
                                onClick={reviewRecipient}
                              >
                                {t("life.vault.reviewRecipient")}
                              </button>
                              {recipient && (
                                <>
                                  <div className="space-y-1 rounded-md bg-muted p-2 text-meta">
                                    <p className="font-medium">
                                      {recipient.recipient}
                                    </p>
                                    <p>{t("life.vault.provider", { id: recipient.providerId })}</p>
                                    <p className="break-all">
                                      {t("life.vault.task", { id: recipient.taskId })}
                                    </p>
                                    <p className="break-all">
                                      {t("life.vault.run", { id: recipient.runId })}
                                    </p>
                                    <p>
                                      {t("life.vault.validUntil", { date: new Date(
                                        recipient.expiresAt,
                                      ).toLocaleString(locale) })}
                                    </p>
                                  </div>
                                  <label className="block text-meta">
                                    {t("life.vault.accessPeriod")}
                                    <Select value={duration} onValueChange={setDuration}>
                                      <SelectTrigger aria-label={t("life.vault.accessPeriod")} className="mt-1 h-8 text-meta">
                                        <SelectValue />
                                      </SelectTrigger>
                                      <SelectContent>
                                        <SelectItem value="1">{t("life.vault.duration.m1")}</SelectItem>
                                        <SelectItem value="5">{t("life.vault.duration.m5")}</SelectItem>
                                        <SelectItem value="15">{t("life.vault.duration.m15")}</SelectItem>
                                        <SelectItem value="60">{t("life.vault.duration.h1")}</SelectItem>
                                      </SelectContent>
                                    </Select>
                                  </label>
                                  <button
                                    className={button}
                                    disabled={writeDisabled}
                                    onClick={() =>
                                      void run(() =>
                                        api!.disclose({
                                          requestId: recipient.requestId,
                                          files: [
                                            {
                                              fileId: selected.id,
                                              versionId: selectedVersion.id,
                                            },
                                          ],
                                          durationMs: Number(duration) * 60_000,
                                        }),
                                      )
                                    }
                                  >
                                    {t("life.vault.confirmDisclose")}
                                  </button>
                                </>
                              )}
                            </div>
                          </>
                        )}
                      </>
                    )}
                  </aside>
                )}
              </div>
            </div>
          )}
        </div>
      )}
      {ready && (
        <footer className={`flex items-center gap-2 text-meta leading-relaxed text-muted-foreground ${embedded ? "" : "border-t border-border px-5 py-2"}`}>
          <Archive className="h-3 w-3 shrink-0" />
          {state.privateVolume?.cacheNotice ??
            t("life.vault.footerNotice")}
        </footer>
      )}
    </>
  )
  if (embedded)
    return (
      <SettingsSection id="vault" title={t("life.vault.title")} description={t("life.vault.description")} actions={headerActions}>
        {content}
      </SettingsSection>
    )
  return (
    <section
      className="flex h-full min-h-0 flex-col text-foreground"
      aria-label={t("life.vault.title")}
    >
      <header className="flex flex-wrap items-start justify-between gap-4 px-5 pb-4 pt-5">
        <div className="min-w-0">
          <h1 className="text-title font-medium tracking-tight">{t("life.vault.title")}</h1>
          <p className="mt-1 text-meta text-muted-foreground" title={t("life.vault.serverTitle", { id: state.runtime.serverId })}>
            {subtitle}
          </p>
        </div>
        <div className="flex gap-2">{headerActions}</div>
      </header>
      {content}
    </section>
  )
}
