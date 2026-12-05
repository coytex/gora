import { useState, useEffect } from "react"
import { isProfileFenced, useRuntimeTarget } from "../../../lib/runtime-target"
import { useAtom } from "jotai"
import { Button } from "../../ui/button"
import { Switch } from "../../ui/switch"
import { trpc } from "../../../lib/trpc"
import { toast } from "sonner"
import { Copy, FolderOpen, RefreshCw, Terminal, Check, Scan, FileJson } from "../../../icons/gora"
import { showMessageJsonAtom } from "../../../features/agents/atoms"
import { confirmDialog } from "../../ui/confirm-dialog"
import { translate, useT } from "../../../lib/i18n"

// Hook to detect narrow screen
function useIsNarrowScreen(): boolean {
  const [isNarrow, setIsNarrow] = useState(false)

  useEffect(() => {
    const checkWidth = () => {
      setIsNarrow(window.innerWidth <= 768)
    }

    checkWidth()
    window.addEventListener("resize", checkWidth)
    return () => window.removeEventListener("resize", checkWidth)
  }, [])

  return isNarrow
}

// React Scan state management (only available in dev mode)
const REACT_SCAN_SCRIPT_ID = "react-scan-script"
const REACT_SCAN_STORAGE_KEY = "react-scan-enabled"

function loadReactScan(): Promise<void> {
  return new Promise((resolve, reject) => {
    if (document.getElementById(REACT_SCAN_SCRIPT_ID)) {
      resolve()
      return
    }

    const script = document.createElement("script")
    script.id = REACT_SCAN_SCRIPT_ID
    script.src = "https://unpkg.com/react-scan/dist/auto.global.js"
    script.async = true
    script.onload = () => resolve()
    script.onerror = () => reject(new Error(translate("settingsSystem.debug.reactScanLoadFailed")))
    document.head.appendChild(script)
  })
}

function unloadReactScan(): void {
  const script = document.getElementById(REACT_SCAN_SCRIPT_ID)
  if (script) {
    script.remove()
  }
  // React Scan adds a toolbar element, try to remove it
  const toolbar = document.querySelector("[data-react-scan]")
  if (toolbar) {
    toolbar.remove()
  }
}

export function AgentsDebugTab({ embedded = false }: { embedded?: boolean } = {}) {
  const t = useT()
  const [copiedPath, setCopiedPath] = useState(false)
  const [copiedInfo, setCopiedInfo] = useState(false)
  const [reactScanEnabled, setReactScanEnabled] = useState(false)
  const [reactScanLoading, setReactScanLoading] = useState(false)
  const [showMessageJson, setShowMessageJson] = useAtom(showMessageJsonAtom)
  const isNarrowScreen = useIsNarrowScreen()
  const { target } = useRuntimeTarget()
  const canOpenLocalUserData = target?.kind === "local" && !isProfileFenced(target)

  // Check if we're in dev mode (only show React Scan in dev)
  const isDev = import.meta.env.DEV

  // Fetch system info
  const { data: systemInfo, isLoading: isLoadingSystem } =
    trpc.debug.getSystemInfo.useQuery()


  // Fetch DB stats
  const { data: dbStats, isLoading: isLoadingDb, refetch: refetchDb } =
    trpc.debug.getDbStats.useQuery()

  // Mutations
  const clearChatsMutation = trpc.debug.clearChats.useMutation({
    onSuccess: () => {
      toast.success(t("settingsSystem.debug.chatsDeleted"))
      refetchDb()
    },
    onError: (error) => toast.error(error.message),
  })

  const clearAllDataMutation = trpc.debug.clearAllData.useMutation({
    onSuccess: () => {
      toast.success(t("settingsSystem.debug.dataDeleted"))
      setTimeout(() => window.location.reload(), 500)
    },
    onError: (error) => toast.error(error.message),
  })

  const openFolderMutation = trpc.debug.openUserDataFolder.useMutation({
    onError: (error) => toast.error(error.message),
  })

  const handleCopyPath = async () => {
    if (systemInfo?.userDataPath) {
      await navigator.clipboard.writeText(systemInfo.userDataPath)
      setCopiedPath(true)
      setTimeout(() => setCopiedPath(false), 2000)
    }
  }

  const handleCopyDebugInfo = async () => {
    const info = {
      ...systemInfo,
      dbStats,
      timestamp: new Date().toISOString(),
    }
    await navigator.clipboard.writeText(JSON.stringify(info, null, 2))
    setCopiedInfo(true)
    toast.success(t("settingsSystem.debug.infoCopied"))
    setTimeout(() => setCopiedInfo(false), 2000)
  }

  const handleOpenDevTools = () => {
    window.desktopApi?.toggleDevTools()
  }

  const handleReactScanToggle = async (enabled: boolean) => {
    if (!isDev) return

    setReactScanLoading(true)
    try {
      if (enabled) {
        await loadReactScan()
        localStorage.setItem(REACT_SCAN_STORAGE_KEY, "true")
        setReactScanEnabled(true)
        toast.success(t("settingsSystem.debug.reactScanOn"), {
          description: t("settingsSystem.debug.reactScanOnHint"),
        })
      } else {
        unloadReactScan()
        localStorage.removeItem(REACT_SCAN_STORAGE_KEY)
        setReactScanEnabled(false)
        toast.success(t("settingsSystem.debug.reactScanOff"), {
          description: t("settingsSystem.debug.reactScanOffHint"),
        })
      }
    } catch (error) {
      toast.error(t("settingsSystem.debug.reactScanToggleFailed"))
      console.error(error)
    } finally {
      setReactScanLoading(false)
    }
  }

  // Initialize React Scan state from localStorage (dev only)
  useEffect(() => {
    if (isDev && localStorage.getItem(REACT_SCAN_STORAGE_KEY) === "true") {
      loadReactScan()
        .then(() => setReactScanEnabled(true))
        .catch(console.error)
    }
  }, [isDev])

  const isLoading = isLoadingSystem || isLoadingDb

  return (
    <div className={embedded ? "settings-form space-y-6" : "settings-form mx-auto w-full max-w-[848px] p-6 space-y-6"}>
      {/* Header - hidden on narrow screens since it's in the navigation bar */}
      {!embedded && !isNarrowScreen && (
        <div>
          <h3 className="text-caption font-semibold mb-1">{t("settingsSystem.debug.title")}</h3>
          <p className="text-caption text-muted-foreground">
            {t("settingsSystem.debug.subtitle")}
          </p>
        </div>
      )}

      {/* System Info */}
      <div className="space-y-3">
        <h4 className="text-caption font-medium text-foreground">
          {t("settingsSystem.debug.system")}
        </h4>
        <div className="settings-form-section divide-y divide-border">
          <InfoRow label={t("settingsSystem.debug.version")} value={systemInfo?.version} isLoading={isLoading} />
          <InfoRow
            label={t("settingsSystem.debug.platform")}
            value={systemInfo ? `${systemInfo.platform} (${systemInfo.arch})` : undefined}
            isLoading={isLoading}
          />
          <InfoRow
            label={t("settingsSystem.debug.devMode")}
            value={systemInfo?.isDev ? t("common.yes") : t("common.no")}
            isLoading={isLoading}
          />
          <InfoRow
            label={t("settingsSystem.debug.protocol")}
            value={systemInfo?.protocolRegistered ? t("settingsSystem.debug.registered") : t("settingsSystem.debug.notRegistered")}
            isLoading={isLoading}
            status={systemInfo?.protocolRegistered ? "success" : "warning"}
          />
          <div className="settings-row flex flex-col items-start justify-between gap-3 py-3 sm:flex-row sm:items-center">
            <span className="text-caption text-muted-foreground">userData</span>
            <div className="flex items-center gap-2">
              <span className="text-caption font-mono truncate max-w-[200px]">
                {isLoading ? "..." : systemInfo?.userDataPath}
              </span>
              <Button
                variant="ghost"
                size="icon"
                className="h-6 w-6"
                aria-label={t("settingsSystem.debug.copyUserDataPath")}
                onClick={handleCopyPath}
                disabled={!systemInfo?.userDataPath}
              >
                {copiedPath ? (
                  <Check className="h-3 w-3 text-positive" />
                ) : (
                  <Copy className="h-3 w-3" />
                )}
              </Button>
            </div>
          </div>
        </div>
      </div>

      {/* DB Stats */}
      <div className="space-y-3">
        <h4 className="text-caption font-medium text-foreground">
          {t("settingsSystem.debug.database")}
        </h4>
        <div className="settings-form-section divide-y divide-border">
          <InfoRow label={t("settingsSystem.debug.projects")} value={dbStats?.projects?.toString()} isLoading={isLoading} />
          <InfoRow label={t("settingsSystem.debug.chats")} value={dbStats?.chats?.toString()} isLoading={isLoading} />
          <InfoRow label={t("settingsSystem.debug.subChats")} value={dbStats?.subChats?.toString()} isLoading={isLoading} />
        </div>
      </div>

      {/* Developer Tools (dev mode only) */}
      {isDev && (
        <div className="space-y-3">
          <h4 className="text-caption font-medium text-foreground">
            {t("settingsSystem.debug.devTools")}
          </h4>
          <div className="settings-form-section divide-y divide-border">
            <div className="settings-row flex flex-col items-start justify-between gap-3 py-3 sm:flex-row sm:items-center">
              <div className="flex items-center gap-2">
                <Scan className="h-4 w-4 text-muted-foreground" />
                <div>
                  <span className="text-caption">React Scan</span>
                  <p className="text-meta text-muted-foreground">
                    {t("settingsSystem.debug.reactScanHint")}
                  </p>
                </div>
              </div>
              <Switch
                aria-label="React Scan" checked={reactScanEnabled}
                onCheckedChange={handleReactScanToggle}
                disabled={reactScanLoading}
              />
            </div>
            <div className="settings-row flex flex-col items-start justify-between gap-3 py-3 sm:flex-row sm:items-center">
              <div className="flex items-center gap-2">
                <FileJson className="h-4 w-4 text-muted-foreground" />
                <div>
                  <span className="text-caption">{t("settingsSystem.debug.messageJson")}</span>
                  <p className="text-meta text-muted-foreground">
                    {t("settingsSystem.debug.messageJsonHint")}
                  </p>
                </div>
              </div>
              <Switch
                aria-label={t("settingsSystem.debug.messageJson")} checked={showMessageJson}
                onCheckedChange={setShowMessageJson}
              />
            </div>
          </div>
        </div>
      )}

      {/* Quick Actions */}
      <div className="space-y-3">
        <h4 className="text-caption font-medium text-foreground">
          {t("settingsSystem.debug.quickActions")}
        </h4>
        <div className="settings-actions">
          <Button
            variant="outline"
            size="sm"
            onClick={() => openFolderMutation.mutate()}
            disabled={!canOpenLocalUserData || openFolderMutation.isPending}
            title={!canOpenLocalUserData ? t("settingsSystem.debug.userDataRemote") : undefined}
          >
            <FolderOpen className="h-4 w-4 mr-2" />
            {t("settingsSystem.debug.openUserData")}
          </Button>
          <Button variant="outline" size="sm" onClick={handleOpenDevTools}>
            <Terminal className="h-4 w-4 mr-2" />
            DevTools
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => window.location.reload()}
          >
            <RefreshCw className="h-4 w-4 mr-2" />
            {t("settingsSystem.debug.reloadWindow")}
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={handleCopyDebugInfo}
            disabled={isLoading}
          >
            {copiedInfo ? (
              <Check className="h-4 w-4 mr-2 text-positive" />
            ) : (
              <Copy className="h-4 w-4 mr-2" />
            )}
            {t("settingsSystem.debug.copyInfo")}
          </Button>
        </div>
      </div>

      {/* Проверка уведомлений */}
      <div className="space-y-3">
        <h4 className="text-caption font-medium text-foreground">
          {t("settingsSystem.debug.notifTest")}
        </h4>
        <div className="settings-actions">
          <Button
            variant="outline"
            size="sm"
            onClick={() =>
              toast.info(t("settingsSystem.debug.toastCancelSent"), {
                description: t("settingsSystem.debug.toastTest"),
                action: {
                  label: t("settingsSystem.debug.toastUndo"),
                  onClick: () => toast(t("settingsSystem.debug.toastUndone")),
                },
              })
            }
          >
            {t("settingsSystem.debug.toastInfoBtn")}
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => toast.success(t("settingsSystem.debug.toastSuccess"), { description: t("settingsSystem.debug.toastSuccessDesc") })}
          >
            {t("settingsSystem.debug.toastSuccessBtn")}
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => toast.error(t("common.error"), { description: t("settingsSystem.debug.toastErrorDesc") })}
          >
            {t("common.error")}
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => toast(t("settingsSystem.debug.toastPlain"), { description: t("settingsSystem.debug.toastPlainDesc") })}
          >
            {t("settingsSystem.debug.toastPlainBtn")}
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              const id = toast.loading(t("common.loading"), { description: t("settingsSystem.debug.toastWait") })
              setTimeout(() => toast.dismiss(id), 3000)
            }}
          >
            {t("settingsSystem.debug.toastLoadingBtn")}
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              const id = toast.loading(t("settingsSystem.debug.toastProcessing"))
              setTimeout(() => {
                toast.success(t("settingsSystem.debug.toastDone"), { id })
              }, 2000)
            }}
          >
            {t("settingsSystem.debug.toastFinishBtn")}
          </Button>
        </div>
      </div>

      {/* Управление данными */}
      <div className="space-y-3">
        <h4 className="text-caption font-medium text-foreground">
          {t("settingsSystem.debug.dataManagement")}
        </h4>
        <div className="settings-actions">
          <Button
            variant="outline"
            size="sm"
            onClick={async () => {
              if (await confirmDialog({ title: t("settingsSystem.debug.deleteChatsTitle"), description: t("settingsSystem.debug.deleteChatsDesc"), confirmText: t("settingsSystem.debug.deleteChats"), destructive: true })) {
                clearChatsMutation.mutate()
              }
            }}
            disabled={clearChatsMutation.isPending}
          >
            {clearChatsMutation.isPending ? "..." : t("settingsSystem.debug.deleteChats")}
          </Button>
          <Button
            variant="destructive"
            size="sm"
            onClick={async () => {
              if (
                await confirmDialog({
                  title: t("settingsSystem.debug.resetTitle"),
                  description: t("settingsSystem.debug.resetDesc"),
                  confirmText: t("settingsSystem.debug.resetConfirm"),
                  destructive: true,
                })
              ) {
                clearAllDataMutation.mutate()
              }
            }}
            disabled={clearAllDataMutation.isPending}
          >
            {clearAllDataMutation.isPending ? "..." : t("settingsSystem.debug.resetAll")}
          </Button>
        </div>
      </div>
    </div>
  )
}

// Helper component for info rows
function InfoRow({
  label,
  value,
  isLoading,
  status,
}: {
  label: string
  value?: string
  isLoading?: boolean
  status?: "success" | "warning" | "error"
}) {
  return (
    <div className="settings-row flex flex-col items-start justify-between gap-3 py-3 sm:flex-row sm:items-center">
      <span className="text-caption text-muted-foreground">{label}</span>
      <span
        className={`text-caption font-medium ${
          status === "success"
            ? "text-positive"
            : status === "warning"
              ? "text-warning"
              : status === "error"
                ? "text-negative"
                : ""
        }`}
      >
        {isLoading ? "..." : value ?? "-"}
      </span>
    </div>
  )
}
