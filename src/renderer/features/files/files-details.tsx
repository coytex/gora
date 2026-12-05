"use client"

import { memo, useEffect, useState } from "react"
import { toast } from "sonner"
import { Download, ExternalLink, History, MessageSquare, Pencil, RotateCcw, Star, Trash2 as Trash, Type, X } from "../../icons/gora"
import { Button } from "../../components/ui/button"
import { Checkbox } from "../../components/ui/checkbox"
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "../../components/ui/dialog"
import { Input } from "../../components/ui/input"
import { currentIntlLocale, useT } from "../../lib/i18n"
import { trpc } from "../../lib/trpc"
import { formatDate, formatSize, isEditable, itemsLabel, modeString, octal, parseOctal, permissionBit, typeLabel, type FileEntryLike } from "./files-format"
import { FilePreviewMedia } from "./files-preview"
import { IconAction, viewable } from "./files-viewer"

const fullDate = (ms: number | null | undefined) => (ms ? new Date(ms).toLocaleString(currentIntlLocale(), { day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "—")

/** The right panel: preview, details (dates, size, owner, rights), versions and actions for one item. */
export const FilesDetails = memo(function FilesDetails({ entry, preview = true, onClose, onOpen, onDownload, onOpenInApp, onRename, onTrash, onAttach, onStar }: {
  entry: FileEntryLike
  /** False beside the viewer: the file is already on the page. */
  preview?: boolean
  onClose: () => void
  onOpen: () => void
  onDownload: () => void
  onOpenInApp: (() => void) | null
  onRename: () => void
  onTrash: () => void
  onAttach: () => void
  onStar: () => void
}) {
  const t = useT()
  const stat = trpc.fileManager.stat.useQuery({ path: entry.path }, { staleTime: 5_000 })
  const details = stat.data
  // A content-search hit knows only its name: take size and date from the server.
  if (details && entry.partial) entry = { ...entry, size: details.size, mtimeMs: details.mtimeMs, mime: details.mime, mode: details.mode, partial: false }
  const editable = isEditable(entry)
  const readOnly = Boolean(entry.readOnly || entry.link)
  return (
    <aside className="files-preview" aria-label={t("files.details.title")}>
      <div className="files-preview-head">
        <span className="files-preview-name" title={entry.name}>{entry.name}</span>
        <IconAction label={entry.starred ? t("files.details.unstar") : t("files.details.star")} shortcut="⌘L" pressed={Boolean(entry.starred)} onClick={onStar}>
          <Star className={entry.starred ? "h-4 w-4 files-star is-on" : "h-4 w-4"} />
        </IconAction>
        <IconAction label={t("files.details.close")} shortcut="⌘I" onClick={onClose}><X className="h-4 w-4" /></IconAction>
      </div>
      <div className="files-preview-body">
        {preview && <div className="files-preview-stage"><FilePreviewMedia entry={entry} /></div>}

        <section className="files-details-section">
          <dl className="files-preview-meta">
            <dt>{t("files.details.kind")}</dt><dd>{typeLabel(entry)}</dd>
            <dt>{t("files.details.size")}</dt><dd className="tabular-nums">{entry.kind === "dir" ? <FolderSize path={entry.path} itemCount={details?.itemCount ?? null} /> : (entry.size >= 1024 ? t("files.details.sizeBytes", { size: formatSize(entry.size), bytes: entry.size }) : formatSize(entry.size))}</dd>
            <dt>{t("files.details.modified")}</dt><dd>{fullDate(entry.mtimeMs)}</dd>
            {details?.createdMs ? <><dt>{t("files.details.created")}</dt><dd>{fullDate(details.createdMs)}</dd></> : null}
            {entry.link && <><dt>{t("files.details.linkTo")}</dt><dd className="truncate" title={entry.link.target}>{entry.link.target}</dd></>}
            <dt>{t("files.details.where")}</dt><dd className="truncate" title={entry.path}>{entry.path}</dd>
            {details && <><dt>{t("files.details.owner")}</dt><dd className="truncate">{details.owner ?? details.uid} : {details.group ?? details.gid}</dd></>}
          </dl>
        </section>

        {details && typeof details.mode === "number" && (
          <section className="files-details-section">
            <h3 className="files-details-title">{t("files.details.permissions")}</h3>
            <PermissionsEditor key={`${entry.path}:${details.mode}`} path={entry.path} mode={details.mode} isDir={entry.kind === "dir"} disabled={readOnly} />
          </section>
        )}

        {editable && <Versions path={entry.path} />}
      </div>
      <div className="files-preview-actions">
        {preview && (
          <Button size="sm" onClick={entry.kind === "file" && !editable && !viewable(entry) && onOpenInApp ? onOpenInApp : onOpen}>
            {editable ? <><Pencil className="h-4 w-4" />{t("common.edit")}</> : entry.kind === "dir" || viewable(entry) || !onOpenInApp ? t("common.open") : <><ExternalLink className="h-4 w-4" />{t("files.details.openOnMac")}</>}
          </Button>
        )}
        <span className="flex-1" />
        {onOpenInApp && (editable || viewable(entry)) && <IconAction label={t("files.details.openInApp")} shortcut="⌥⌘O" onClick={onOpenInApp}><ExternalLink className="h-4 w-4" /></IconAction>}
        <IconAction label={entry.kind === "dir" ? t("files.details.downloadArchive") : t("files.details.download")} onClick={onDownload}><Download className="h-4 w-4" /></IconAction>
        <IconAction label={t("files.details.toChat")} onClick={onAttach}><MessageSquare className="h-4 w-4" /></IconAction>
        {!readOnly && <IconAction label={t("common.rename")} shortcut="↩" onClick={onRename}><Type className="h-4 w-4" /></IconAction>}
        <IconAction label={t("files.details.toTrash")} shortcut="⌘⌫" danger onClick={onTrash}><Trash className="h-4 w-4" /></IconAction>
      </div>
    </aside>
  )
})

/** «12 объектов · 1,2 ГБ» once counted in the background (`fileManager.du`). */
function FolderSize({ path, itemCount }: { path: string; itemCount: number | null }) {
  const t = useT()
  const [asked, setAsked] = useState(false)
  useEffect(() => setAsked(false), [path])
  const du = trpc.fileManager.du.useQuery({ path }, {
    enabled: asked,
    refetchInterval: (query) => (query.state.data?.state === "running" ? 1000 : false),
  })
  const counted = du.data?.state === "done" ? t("files.details.inside", { size: formatSize(du.data.size), items: itemsLabel(du.data.files + du.data.dirs) }) : null
  return (
    <span className="inline-flex flex-wrap items-center gap-x-2">
      {counted ?? (itemCount !== null ? `${itemsLabel(itemCount)}` : "—")}
      {!asked && <button type="button" className="files-link" onClick={() => setAsked(true)}>{t("files.details.calcSize")}</button>}
      {asked && du.data?.state === "running" && <span className="text-muted-foreground">{t("files.details.counting", { size: formatSize(du.data.size) })}</span>}
      {asked && du.data?.state === "failed" && <span className="text-negative">{du.data.error ?? t("files.details.countFailed")}</span>}
    </span>
  )
}

const WHO = ["owner", "group", "others"] as const
const WHAT = ["read", "write", "execute"] as const

/** rwx for owner, group and others; folders can pass the change down to everything inside. */
function PermissionsEditor({ path, mode, isDir, disabled }: { path: string; mode: number; isDir: boolean; disabled: boolean }) {
  const t = useT()
  const utils = trpc.useUtils()
  const [next, setNext] = useState(mode & 0o777)
  const [typed, setTyped] = useState(octal(mode))
  const [recursive, setRecursive] = useState(false)
  const chmod = trpc.fileManager.chmod.useMutation({
    onSuccess: (result) => {
      void utils.fileManager.stat.invalidate({ path })
      void utils.fileManager.list.invalidate()
      if (result.failed) toast.error(t("files.permissions.failed", { items: itemsLabel(result.failed) }))
      else toast.success(result.changed > 1 ? t("files.permissions.changedMany", { items: itemsLabel(result.changed) }) : t("files.permissions.changed"))
    },
    onError: (error) => toast.error(error.message),
  })
  const set = (value: number) => { setNext(value); setTyped(octal(value)) }
  const changed = next !== (mode & 0o777) || recursive
  return (
    <div className="space-y-2">
      <div className="files-perm-grid" role="group" aria-label={t("files.permissions.group")}>
        <span />
        {WHAT.map((what) => <span key={what} className="text-meta text-muted-foreground">{t(`files.permissions.what.${what}`)}</span>)}
        {WHO.map((who, w) => (
          <div key={who} className="contents">
            <span className="text-caption text-ink-secondary">{t(`files.permissions.who.${who}`)}</span>
            {WHAT.map((what, i) => {
              const bit = permissionBit(w, i)
              return <Checkbox key={what} tone="quiet" disabled={disabled} aria-label={t("files.permissions.cell", { who: t(`files.permissions.who.${who}`), what: t(`files.permissions.what.${what}`).toLowerCase() })} checked={Boolean(next & bit)} onCheckedChange={(v) => set(v ? next | bit : next & ~bit)} />
            })}
          </div>
        ))}
      </div>
      <div className="flex items-center gap-2">
        <Input value={typed} disabled={disabled} aria-label={t("files.permissions.numeric")} className="h-7 w-16 font-mono text-caption tabular-nums" maxLength={3}
          onChange={(e) => { setTyped(e.target.value); const parsed = parseOctal(e.target.value); if (parsed !== null) setNext(parsed) }} />
        <span className="font-mono text-meta text-muted-foreground">{modeString(next)}</span>
      </div>
      {isDir && (
        <label className="flex items-center gap-2 text-caption text-ink-secondary">
          <Checkbox tone="quiet" disabled={disabled} checked={recursive} onCheckedChange={(v) => setRecursive(Boolean(v))} />
          {t("files.permissions.recursive")}
        </label>
      )}
      {changed && !disabled && (
        <div className="flex gap-2">
          <Button size="sm" disabled={chmod.isPending} onClick={() => chmod.mutate({ paths: [path], mode: next, ...(recursive ? { recursive: true, filesMode: next & 0o666 } : {}) })}>{t("files.permissions.apply")}</Button>
          <Button size="sm" variant="ghost" onClick={() => { set(mode & 0o777); setRecursive(false) }}>{t("common.cancel")}</Button>
        </div>
      )}
    </div>
  )
}

/** Earlier versions kept by the editor (at most one every 10 minutes). */
function Versions({ path }: { path: string }) {
  const t = useT()
  const utils = trpc.useUtils()
  const versions = trpc.fileManager.versions.useQuery({ path }, { staleTime: 10_000 })
  const [viewing, setViewing] = useState<{ id: string; savedAt: number } | null>(null)
  const restore = trpc.fileManager.restoreVersion.useMutation({
    onSuccess: () => {
      void utils.fileManager.versions.invalidate({ path })
      void utils.fileManager.readText.invalidate({ path })
      void utils.fileManager.stat.invalidate({ path })
      void utils.fileManager.list.invalidate()
      setViewing(null)
      toast.success(t("files.versions.restored"))
    },
    onError: (error) => toast.error(error.message),
  })
  const list = versions.data ?? []
  return (
    <section className="files-details-section">
      <h3 className="files-details-title"><History className="h-4 w-4" />{t("files.versions.title")}</h3>
      {versions.isLoading ? <p className="files-muted">{t("common.loading")}</p>
        : !list.length ? <p className="text-caption text-muted-foreground">{t("files.versions.empty")}</p>
          : (
            <ul className="files-versions">
              {list.slice(0, 30).map((version) => (
                <li key={version.id} className="files-version-row">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{formatDate(version.savedAt)}</span>
                    <span className="block text-meta text-muted-foreground tabular-nums">{formatSize(version.size)}</span>
                  </span>
                  <button type="button" className="files-ghost-btn" onClick={() => setViewing(version)}>{t("common.open")}</button>
                  <IconAction label={t("files.versions.restore")} disabled={restore.isPending} onClick={() => restore.mutate({ path, id: version.id })}><RotateCcw className="h-4 w-4" /></IconAction>
                </li>
              ))}
            </ul>
          )}
      {viewing && <VersionDialog path={path} version={viewing} onClose={() => setViewing(null)} onRestore={() => restore.mutate({ path, id: viewing.id })} />}
    </section>
  )
}

function VersionDialog({ path, version, onClose, onRestore }: { path: string; version: { id: string; savedAt: number }; onClose: () => void; onRestore: () => void }) {
  const t = useT()
  const content = trpc.fileManager.readVersion.useQuery({ path, id: version.id })
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-3xl">
        <DialogHeader><DialogTitle>{t("files.versions.from", { date: fullDate(version.savedAt) })}</DialogTitle></DialogHeader>
        <div className="files-version-text">
          {content.isLoading ? <p className="files-muted">{t("common.loading")}</p>
            : content.error ? <p className="files-muted">{content.error.message}</p>
              : content.data?.binary ? <p className="files-muted">{t("files.versions.binary")}</p>
                : <pre className="files-preview-code">{content.data?.text}</pre>}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>{t("common.close")}</Button>
          <Button onClick={onRestore}><RotateCcw className="h-4 w-4" />{t("files.versions.restore")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
