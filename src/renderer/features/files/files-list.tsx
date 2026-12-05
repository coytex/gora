"use client"

import { forwardRef, memo, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type DragEvent, type MouseEvent, type PointerEvent, type ReactNode } from "react"
import { useVirtualizer } from "@tanstack/react-virtual"
import { Archive, ChevronDown, ChevronUp, FileAudio, FileCode, FileImage, FileText, FileVideo, Folder, Link2, Star } from "../../icons/gora"
import { Checkbox } from "../../components/ui/checkbox"
import { useT } from "../../lib/i18n"
import { cn } from "../../lib/utils"
import { fileCategory, formatDate, formatSize, hasThumbnail, parentPath, thumbUrl, typeLabel, type FileEntryLike, type Sort, type SortKey } from "./files-format"

export interface ContentMatch { line: number; text: string }

export interface FilesViewHandle {
  scrollToIndex(index: number): void
  /** Tiles per row (1 in the list): arrow keys move by it. */
  columns(): number
}

const ROW = 32
const TILE_MIN = 136
const GAP = 8

function EntryIcon({ entry, grid }: { entry: FileEntryLike; grid?: boolean }) {
  const t = useT()
  const [broken, setBroken] = useState(false)
  if (grid && !broken && hasThumbnail(entry) && !entry.link)
    return <img src={thumbUrl(entry.path)} alt="" loading="lazy" decoding="async" className="files-thumb" onError={() => setBroken(true)} draggable={false} />
  const category = fileCategory(entry)
  const Icon = entry.kind === "dir" ? Folder
    : category === "image" ? FileImage : category === "video" ? FileVideo : category === "audio" ? FileAudio
      : category === "archive" ? Archive : category === "code" ? FileCode : FileText
  return (
    <span className="files-entry-icon">
      <Icon className={cn(grid ? "h-10 w-10" : "h-4 w-4", "shrink-0 text-muted-foreground")} />
      {entry.link && <Link2 className="files-link-badge" aria-label={t("files.list.link")} />}
    </span>
  )
}

export interface FilesViewProps {
  entries: FileEntryLike[]
  view: "list" | "grid"
  selected: ReadonlySet<string>
  focused: string | null
  cut: ReadonlySet<string>
  sort: Sort | null
  /** Search results: show where each item is. */
  showLocation?: boolean
  /** «Недавние»: when it was opened instead of the modification date. */
  showOpened?: boolean
  matches?: Map<string, ContentMatch[]>
  dropTarget: string | null
  footer?: ReactNode
  onSort: (key: SortKey) => void
  onRowClick: (entry: FileEntryLike, event: MouseEvent) => void
  onCheck: (entry: FileEntryLike, event: { shiftKey: boolean }) => void
  onCheckAll: (all: boolean) => void
  onOpen: (entry: FileEntryLike) => void
  onRowPointerDown: (entry: FileEntryLike, event: PointerEvent) => void
  onRowDragStart: (entry: FileEntryLike, event: DragEvent) => void
  onRowDragOver: (entry: FileEntryLike, event: DragEvent) => void
  onRowDragLeave: (entry: FileEntryLike) => void
  onRowDrop: (entry: FileEntryLike, event: DragEvent) => void
  onBackgroundClick: () => void
  onEndReached?: () => void
}

/**
 * The folder's items as a list or a grid, virtualised (only what is on
 * screen is drawn, so folders with tens of thousands of items stay fast).
 * Rows and tiles carry `data-path`; the workspace's one context menu reads it.
 */
export const FilesView = memo(forwardRef<FilesViewHandle, FilesViewProps>(function FilesView(props, ref) {
  const t = useT()
  const { entries, view } = props
  const scroller = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    const element = scroller.current
    if (!element) return
    const observer = new ResizeObserver(([entry]) => setWidth(entry!.contentRect.width))
    observer.observe(element)
    setWidth(element.clientWidth)
    return () => observer.disconnect()
  }, [])
  const columns = view === "grid" ? Math.max(1, Math.floor((Math.max(0, width - 24) + GAP) / (TILE_MIN + GAP))) : 1
  const tileWidth = view === "grid" ? (Math.max(0, width - 24) - GAP * (columns - 1)) / columns : 0
  const tileHeight = Math.round(tileWidth * 0.75) + 44
  const rowCount = view === "grid" ? Math.ceil(entries.length / columns) : entries.length
  const matches = props.matches

  // The list's column header sits above the rows inside the same scroller.
  const margin = view === "list" ? ROW : 0
  const virtualizer = useVirtualizer({
    count: rowCount,
    scrollMargin: margin,
    getScrollElement: () => scroller.current,
    estimateSize: (index) => view === "grid" ? tileHeight + GAP : ROW + (matches ? Math.min(3, matches.get(entries[index]!.path)?.length ?? 0) * 18 : 0) + (props.showLocation ? 6 : 0),
    overscan: 8,
  })
  useEffect(() => { virtualizer.measure() }, [view, columns, tileHeight, matches, props.showLocation])

  useImperativeHandle(ref, () => ({
    scrollToIndex: (index) => virtualizer.scrollToIndex(view === "grid" ? Math.floor(index / columns) : index, { align: "auto" }),
    columns: () => columns,
  }), [virtualizer, view, columns])

  const items = virtualizer.getVirtualItems()
  const last = items[items.length - 1]
  useEffect(() => { if (last && last.index >= rowCount - 20) props.onEndReached?.() }, [last?.index, rowCount])

  const anySelected = props.selected.size > 0
  const allSelected = entries.length > 0 && entries.every((entry) => props.selected.has(entry.path))
  const rowProps = (entry: FileEntryLike) => ({
    "data-path": entry.path,
    "aria-selected": props.selected.has(entry.path),
    draggable: true,
    onClick: (e: MouseEvent) => props.onRowClick(entry, e),
    onDoubleClick: () => props.onOpen(entry),
    onPointerDown: (e: PointerEvent) => props.onRowPointerDown(entry, e),
    onDragStart: (e: DragEvent) => props.onRowDragStart(entry, e),
    onDragOver: (e: DragEvent) => props.onRowDragOver(entry, e),
    onDragLeave: () => props.onRowDragLeave(entry),
    onDrop: (e: DragEvent) => props.onRowDrop(entry, e),
  })
  const stateClass = (entry: FileEntryLike) => cn(
    props.selected.has(entry.path) && "is-selected",
    props.focused === entry.path && "is-focused",
    props.cut.has(entry.path) && "is-cut",
    entry.name.startsWith(".") && "is-hidden",
    props.dropTarget === entry.path && "is-drop",
  )
  const check = (entry: FileEntryLike) => (
    <span className="files-check" onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
      <Checkbox tone="quiet" aria-label={t("files.list.select", { name: entry.name })} checked={props.selected.has(entry.path)}
        onClick={(e) => { e.preventDefault(); props.onCheck(entry, { shiftKey: e.shiftKey }) }} />
    </span>
  )

  return (
    <div ref={scroller} className={cn("files-scroll", anySelected && "has-selection")} onClick={(e) => { if (e.target === e.currentTarget) props.onBackgroundClick() }}>
      {view === "list" && (
        <div className="files-row is-head" role="row">
          <span className="files-check">
            <Checkbox tone="quiet" aria-label={t("files.list.selectAll")} checked={allSelected ? true : anySelected ? "indeterminate" : false} onCheckedChange={(v) => props.onCheckAll(Boolean(v))} />
          </span>
          {([["name", t("files.list.name"), ""], ["mtime", props.showOpened ? t("files.list.opened") : t("files.list.modified"), ""], ["kind", t("files.list.kind"), ""], ["size", t("files.list.size"), "justify-end text-right"]] as const).map(([key, label, align]) => (
            props.sort ? (
              <button key={key} type="button" className={cn("files-sort", align, props.sort.key === key && "is-active")} onClick={() => props.onSort(key)}>
                {label}{props.sort.key === key && (props.sort.dir === "asc" ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />)}
              </button>
            ) : <span key={key} className={cn("files-sort", align)}>{label}</span>
          ))}
        </div>
      )}
      <div className="files-virtual" style={{ height: virtualizer.getTotalSize() }} onClick={(e) => { if (e.target === e.currentTarget) props.onBackgroundClick() }}>
        {items.map((item) => {
          if (view === "grid") {
            const row = entries.slice(item.index * columns, item.index * columns + columns)
            return (
              <div key={item.key} className="files-grid-row" style={{ transform: `translateY(${item.start - margin}px)`, height: tileHeight, gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
                {row.map((entry) => (
                  <div key={entry.path} role="gridcell" {...rowProps(entry)} className={cn("files-tile", stateClass(entry))} title={entry.name}>
                    {check(entry)}
                    <span className="files-tile-media"><EntryIcon entry={entry} grid /></span>
                    <span className="files-tile-name">{entry.starred && <Star className="files-star is-on h-3 w-3" />}{entry.name}</span>
                  </div>
                ))}
              </div>
            )
          }
          const entry = entries[item.index]!
          const found = matches?.get(entry.path)
          return (
            <div key={item.key} role="row" {...rowProps(entry)} className={cn("files-row", stateClass(entry))}
              style={{ transform: `translateY(${item.start - margin}px)`, height: item.size }}>
              {check(entry)}
              <span className="files-row-name">
                <EntryIcon entry={entry} />
                <span className="min-w-0">
                  <span className="flex items-center gap-1 min-w-0"><span className="truncate">{entry.name}</span>{entry.starred && <Star className="files-star is-on h-3 w-3 shrink-0" aria-label={t("files.list.starred")} />}</span>
                  {props.showLocation && <span className="block truncate text-meta text-muted-foreground">{parentPath(entry.path) ?? ""}</span>}
                  {found?.slice(0, 3).map((match) => (
                    <span key={match.line} className="block truncate text-meta text-muted-foreground font-mono"><span className="tabular-nums">{match.line}:</span> {match.text.trim()}</span>
                  ))}
                </span>
              </span>
              <span className="files-muted tabular-nums">{entry.partial ? "—" : formatDate(props.showOpened && entry.openedAt ? entry.openedAt : entry.mtimeMs)}</span>
              <span className="files-muted truncate">{typeLabel(entry)}</span>
              <span className="files-muted tabular-nums text-right">{entry.kind === "dir" || entry.partial ? "—" : formatSize(entry.size)}</span>
            </div>
          )
        })}
      </div>
      {props.footer}
    </div>
  )
}))
