import { useEffect, useRef, useState, useSyncExternalStore } from "react"
import { trpc } from "../lib/trpc"
import { useT } from "../lib/i18n"
import { useRuntimeTarget } from "../lib/runtime-target"
import { getServerDirectoryRequest, settleServerDirectoryRequest, subscribeServerDirectoryRequest, type ServerDirectoryRequest } from "../lib/project-folder-picker"
import { ChevronLeft, ChevronRight, Folder, FolderPlus } from "../icons/gora"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog"
import { Button } from "./ui/button"
import { IconAction } from "./ui/icon-action"
import { Input } from "./ui/input"
import { SkeletonRows } from "./ui/skeleton-list"
import { createServerFolder, LIST_QUERY_OPTIONS } from "../lib/list-cache"

/** The server answered an error, or did not answer in time (`TIMEOUT` from the facade's call limit). */
export function directoryErrorMessage(error: { message: string; data?: { code?: string } | null }, t: (key: string) => string): string {
  return error.data?.code === "TIMEOUT" ? t("core.serverDirectory.timedOut") : error.message
}

/** Warm the top level of the server's folders so «Папка на сервере» opens with its list already there. */
export function prefetchServerDirectories(utils: ReturnType<typeof trpc.useUtils>): void {
  void utils.projects.listServerDirectories.prefetch(undefined, LIST_QUERY_OPTIONS).catch(() => {})
}

/** True while this window talks to the connected server of `profileKey` (any server when omitted). */
export function useServerConnected(profileKey?: string): boolean {
  const { target, profileKey: current } = useRuntimeTarget()
  return target?.kind === "server" && target.status === "connected" && (profileKey === undefined || current === profileKey)
}

/**
 * Browser over the server's project places (`projects.listServerDirectories`):
 * «Проекты» and «Home ассистента» at the top, folders inside, «Новая папка»
 * where the file manager can create one, and «Выбрать эту папку», which is
 * disabled on a root itself (a whole root is never one project).
 */
export function ServerDirectoryBrowser({ connected, busy, chooseLabel, onChoose, onCancel }: {
  connected: boolean
  busy?: boolean
  chooseLabel?: string
  onChoose: (path: string) => void
  onCancel?: () => void
}) {
  const t = useT()
  const [path, setPath] = useState<string | undefined>()
  const [newFolder, setNewFolder] = useState<string | null>(null)
  const newFolderRef = useRef<HTMLInputElement>(null)
  const utils = trpc.useUtils()
  const listing = trpc.projects.listServerDirectories.useQuery(path ? { path } : undefined, { enabled: connected, retry: false, ...LIST_QUERY_OPTIONS })
  const mkdir = trpc.fileManager.mkdir.useMutation()
  const data = listing.data
  useEffect(() => { setNewFolder(null) }, [path])
  useEffect(() => { if (newFolder !== null) newFolderRef.current?.focus() }, [newFolder])

  const createFolder = async () => {
    const name = newFolder?.trim()
    if (!name || !data?.fileManagerPath || !data.currentPath) return
    try {
      await createServerFolder({
        mkdir: () => mkdir.mutateAsync({ parent: data.fileManagerPath!, name }),
        invalidate: () => Promise.all([utils.projects.listServerDirectories.invalidate(), utils.fileManager.list.invalidate()]),
      })
      setNewFolder(null)
      setPath(`${data.currentPath.replace(/\/+$/, "")}/${name}`)
    } catch { /* shown below */ }
  }

  const goBack = () => setPath(data?.parentPath ?? undefined)
  const atTop = !data?.currentPath
  // `data` is the previous folder's list while the next one loads (keepPreviousData): show it, but do not act on it.
  const stale = listing.isPlaceholderData
  const firstLoad = connected && !data && !listing.error
  const canChoose = connected && !busy && !stale && !listing.error && Boolean(data?.currentPath) && Boolean(data?.canSelect)
  return (
    <div className="space-y-3">
      <div className="flex min-h-8 items-center gap-2">
        <IconAction label={t("common.back")} disabled={!connected || atTop || stale} onClick={goBack}>
          <ChevronLeft className="h-4 w-4" />
        </IconAction>
        <span className="min-w-0 flex-1 truncate text-caption font-medium text-foreground" title={data?.currentPath ?? undefined}>{data?.currentLabel ?? t("core.serverDirectory.whereToLook")}</span>
        {data?.fileManagerPath && newFolder === null && (
          <IconAction label={t("core.serverDirectory.newFolder")} disabled={!connected || busy} onClick={() => setNewFolder("")}>
            <FolderPlus className="h-4 w-4" />
          </IconAction>
        )}
      </div>
      {newFolder !== null && (
        <form className="flex items-center gap-2" onSubmit={(event) => { event.preventDefault(); void createFolder() }}>
          <Input ref={newFolderRef} value={newFolder} onChange={(event) => setNewFolder(event.target.value)} placeholder={t("core.serverDirectory.folderName")} aria-label={t("core.serverDirectory.newFolderName")} className="h-8" maxLength={255}
            onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); setNewFolder(null) } }} />
          <Button type="submit" size="sm" disabled={!newFolder.trim() || mkdir.isPending}>{mkdir.isPending ? t("core.serverDirectory.creating") : t("common.create")}</Button>
          <Button type="button" variant="ghost" size="sm" onClick={() => setNewFolder(null)}>{t("common.cancel")}</Button>
        </form>
      )}
      {mkdir.error && newFolder !== null && <p role="alert" className="text-meta text-muted-foreground">{mkdir.error.message}</p>}
      {!connected && <p role="status" className="text-body text-muted-foreground">{t("core.serverDirectory.waitForServer")}</p>}
      {firstLoad && (
        <div className="max-h-72 min-h-48 overflow-hidden rounded-lg border border-hairline p-1">
          <SkeletonRows rows={6} variant="folder" label={t("core.serverDirectory.loading")} />
        </div>
      )}
      {connected && listing.error && (
        <div role="alert" className="space-y-2 rounded-lg border border-hairline p-3 text-body">
          <p className="font-medium text-foreground">{t("core.serverDirectory.loadFailed")}</p>
          <p className="text-muted-foreground">{directoryErrorMessage(listing.error, t)}</p>
          <Button variant="outline" size="sm" disabled={listing.isFetching} onClick={() => void listing.refetch()}>{t("common.retry")}</Button>
        </div>
      )}
      {connected && data && (
        <div aria-busy={listing.isFetching} className={`max-h-72 min-h-48 overflow-y-auto rounded-lg border border-hairline p-1 transition-opacity duration-150 ${stale ? "pointer-events-none opacity-60" : ""}`}>
          {data.items.map((item) => (
            <button key={item.path} type="button" title={item.path}
              className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-body text-foreground transition-colors duration-150 hover:bg-foreground/5"
              onClick={() => setPath(item.path)}>
              <Folder className="h-4 w-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1">
                <span className="block truncate">{item.name}</span>
                {atTop && item.description && <span className="block truncate text-meta text-muted-foreground">{item.description}</span>}
              </span>
              <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
            </button>
          ))}
          {!atTop && !data.items.length && <p className="px-3 py-4 text-body text-muted-foreground">{t("core.serverDirectory.noSubfolders")}</p>}
          {atTop && !data.items.length && <p className="px-3 py-4 text-body text-muted-foreground">{t("core.serverDirectory.noProjectFolders")}</p>}
        </div>
      )}
      {connected && data?.currentPath && !data.canSelect && !stale && (
        <p className="text-meta text-muted-foreground">{t("core.serverDirectory.cannotAddWhole")}</p>
      )}
      <div className="flex justify-end gap-2">
        {onCancel && <Button variant="ghost" onClick={onCancel}>{t("common.cancel")}</Button>}
        <Button disabled={!canChoose} onClick={() => { if (data?.currentPath) onChoose(data.currentPath) }}>{busy ? t("core.serverDirectory.adding") : chooseLabel ?? t("core.serverDirectory.chooseThis")}</Button>
      </div>
    </div>
  )
}

/** The picker `openRuntimeProjectFolder` opens in server mode (composer, onboarding). */
function DirectoryRequestDialog({ request }: { request: ServerDirectoryRequest }) {
  const t = useT()
  const { profileKey } = useRuntimeTarget()
  const connected = useServerConnected(request.profileKey)
  useEffect(() => {
    if (profileKey !== request.profileKey) settleServerDirectoryRequest(request.id, null)
  }, [profileKey, request.id, request.profileKey])
  return (
    <Dialog open onOpenChange={(open) => { if (!open) settleServerDirectoryRequest(request.id, null) }}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("core.serverDirectory.title")}</DialogTitle>
          <DialogDescription>{t("core.serverDirectory.description")}</DialogDescription>
        </DialogHeader>
        <ServerDirectoryBrowser connected={connected} onChoose={(path) => settleServerDirectoryRequest(request.id, path)} onCancel={() => settleServerDirectoryRequest(request.id, null)} />
      </DialogContent>
    </Dialog>
  )
}

export function ServerProjectDirectoryDialog() {
  const request = useSyncExternalStore(subscribeServerDirectoryRequest, getServerDirectoryRequest, () => null)
  return request ? <DirectoryRequestDialog key={request.id} request={request} /> : null
}
