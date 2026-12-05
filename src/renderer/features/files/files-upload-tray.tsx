"use client"

import { memo, useState } from "react"
import { Archive, Check, ChevronDown, Download, FileText, Folder, FolderOpen, RotateCcw, Unarchive, Upload, X } from "../../icons/gora"
import { translate, useT } from "../../lib/i18n"
import { cn } from "../../lib/utils"
import { filesLabel, formatEta, formatSize } from "./files-format"
import type { TransferRow, TransferSnapshot } from "./use-files-upload"

/** A background archive job of the server (`fileManager.jobs`). */
export interface ArchiveJob {
  id: string
  kind: "compress" | "extract"
  state: "running" | "done" | "failed" | "cancelled"
  title: string
  done: number
  total: number
  files: number
  skipped: number
  result: { path: string; name: string } | null
  error: string | null
}

const ACTIVE = new Set(["queued", "preparing", "uploading", "publishing"])

function rowStatus(row: TransferRow): string {
  const t = translate
  const counts = row.folder ? t("files.tray.countOf", { done: row.filesDone, files: filesLabel(row.files) }) : null
  const bytes = (done: number, total: number) => t("files.tray.bytesOf", { done: formatSize(done), total: formatSize(total) })
  switch (row.state) {
    case "queued": return row.folder ? t("files.tray.queuedFolder", { files: filesLabel(row.files), size: formatSize(row.size) }) : t("files.tray.queued")
    case "preparing": return row.folder ? t("files.tray.checking", { counts }) : t("files.tray.preparing")
    case "uploading": return row.kind === "download"
      ? (row.size ? bytes(row.received, row.size) : t("files.tray.received", { size: formatSize(row.received) }))
      : row.folder ? t("files.tray.folderBytes", { counts, bytes: bytes(row.received, row.size) }) : bytes(row.received, row.size)
    case "publishing": return row.folder ? t("files.tray.savingFolder", { counts }) : t("files.tray.saving")
    case "done": return row.kind === "download" ? t("files.tray.downloaded") : row.folder ? t("files.tray.uploaded", { files: filesLabel(row.files) }) : row.savedAs ? t("files.tray.savedAs", { name: row.savedAs }) : t("common.done")
    case "skipped": return t("files.tray.skipped")
    case "cancelled": return t("files.tray.cancelled")
    case "failed": return row.error ?? t("files.tray.failed")
  }
}

function jobStatus(job: ArchiveJob): string {
  const t = translate
  if (job.state === "running") return job.total ? t("files.tray.bytesOf", { done: formatSize(job.done), total: formatSize(job.total) }) : t("files.tray.preparing")
  if (job.state === "cancelled") return t("files.tray.cancelled")
  if (job.state === "failed") return job.error ?? t("files.tray.failed")
  const text = job.kind === "compress" ? t("files.tray.archiveReady", { name: job.result?.name ?? t("files.tray.archiveName") }) : t("files.tray.extracted", { files: filesLabel(job.files) })
  return job.skipped ? t("files.tray.withSkipped", { text, count: job.skipped }) : text
}

/** Bottom-right card while uploads, downloads or archive jobs exist; collapsible, with overall progress. */
export const FilesUploadTray = memo(function FilesUploadTray({ snapshot, speed, jobs, onCancel, onRetry, onClear, onReveal, onCancelJob, onOpenJob, onDismissJobs }: {
  snapshot: TransferSnapshot
  speed: number
  jobs: ArchiveJob[]
  onCancel: (ids: string[] | "all") => void
  onRetry: (ids: string[]) => void
  onClear: () => void
  onReveal: (id: string) => void
  onCancelJob: (id: string) => void
  onOpenJob: (job: ArchiveJob) => void
  onDismissJobs: () => void
}) {
  const t = useT()
  const [collapsed, setCollapsed] = useState(false)
  const rows = snapshot.rows
  if (!rows.length && !jobs.length) return null
  const active = rows.some((row) => ACTIVE.has(row.state))
  const jobsActive = jobs.some((job) => job.state === "running")
  const { totals } = snapshot
  const failed = rows.filter((row) => row.state === "failed").length
  const uploads = rows.filter((row) => row.kind === "upload")
  const percent = totals.size > 0 ? Math.min(100, Math.round((totals.received / totals.size) * 100)) : 0
  const eta = active ? formatEta(totals.size - totals.received, speed) : null
  const title = active
    ? `${t(uploads.length && rows.every((row) => row.kind === "upload") ? "files.tray.titleUpload" : "files.tray.titleTransfer", { done: formatSize(totals.received), total: formatSize(totals.size) })}${eta ? ` · ${eta}` : ""}`
    : jobsActive ? t("files.tray.archivesPreparing") : failed ? t("files.tray.failedCount", { count: failed }) : t("common.done")

  return (
    <div className="files-tray" role="status" aria-live="polite">
      <div className="files-tray-head">
        <span className="min-w-0 truncate tabular-nums">{title}</span>
        <span className="flex-1" />
        {active && <button type="button" className="files-ghost-btn" onClick={() => onCancel("all")}>{t("files.tray.cancelAll")}</button>}
        <button type="button" className="files-icon-btn" aria-label={collapsed ? t("files.tray.expand") : t("files.tray.collapse")} onClick={() => setCollapsed((v) => !v)}>
          <ChevronDown className={cn("h-4 w-4 files-rotate", collapsed && "is-flipped")} />
        </button>
        {!active && !jobsActive && <button type="button" className="files-icon-btn" aria-label={t("files.tray.hide")} onClick={() => { onClear(); onDismissJobs() }}><X className="h-4 w-4" /></button>}
      </div>
      {active && <span className="files-progress is-overall"><span style={{ width: `${percent}%` }} /></span>}
      {!collapsed && (
        <ul className="files-tray-list">
          {jobs.map((job) => (
            <li key={job.id} className="files-tray-row">
              {job.kind === "compress" ? <Archive className="h-4 w-4 shrink-0 text-muted-foreground" /> : <Unarchive className="h-4 w-4 shrink-0 text-muted-foreground" />}
              <span className="min-w-0 flex-1">
                <span className="block truncate">{job.title}</span>
                <span className={cn("block truncate text-meta", job.state === "failed" ? "text-negative" : "text-muted-foreground")}>{jobStatus(job)}</span>
                {job.state === "running" && <span className="files-progress"><span style={{ width: `${job.total ? Math.round((job.done / job.total) * 100) : 0}%` }} /></span>}
              </span>
              {job.state === "running" && <button type="button" className="files-icon-btn" aria-label={t("common.cancel")} onClick={() => onCancelJob(job.id)}><X className="h-4 w-4" /></button>}
              {job.state === "done" && job.result && <button type="button" className="files-ghost-btn" onClick={() => onOpenJob(job)}><FolderOpen className="h-4 w-4" />{t("files.tray.show")}</button>}
            </li>
          ))}
          {rows.map((row) => {
            const running = ACTIVE.has(row.state) && row.state !== "queued"
            const percent = row.size > 0 ? Math.min(100, Math.round((row.received / row.size) * 100)) : 0
            const Icon = row.kind === "download" ? Download : row.folder ? Folder : row.state === "queued" ? Upload : FileText
            return (
              <li key={row.id} className="files-tray-row">
                <Icon className="h-4 w-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate" title={row.name}>{row.name}</span>
                  <span className={cn("block truncate text-meta tabular-nums", row.state === "failed" ? "text-negative" : "text-muted-foreground")} title={rowStatus(row)}>{rowStatus(row)}</span>
                  {running && <span className="files-progress"><span style={{ width: `${row.state === "publishing" && !row.folder ? 100 : percent}%` }} /></span>}
                </span>
                {row.state === "done" && row.kind === "download" && <button type="button" className="files-ghost-btn" onClick={() => onReveal(row.id)}><FolderOpen className="h-4 w-4" />{t("files.tray.inFinder")}</button>}
                {row.state === "done" && row.kind === "upload" && <Check className="h-4 w-4 text-positive" />}
                {(row.state === "failed" || row.state === "cancelled") && row.kind === "upload" && (
                  <button type="button" className="files-ghost-btn" onClick={() => onRetry([row.id])}><RotateCcw className="h-4 w-4" />{t("common.retry")}</button>
                )}
                {ACTIVE.has(row.state) && <button type="button" className="files-icon-btn" aria-label={t("files.tray.cancelItem", { name: row.name })} onClick={() => onCancel([row.id])}><X className="h-4 w-4" /></button>}
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
})
