"use client"

import { memo, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react"
import { useVirtualizer } from "@tanstack/react-virtual"
import { Archive, Check, FileAudio, FileCode, FileImage, FileText, FileVideo, Folder, Link2, MoreHorizontal, Star, Table } from "../../../../../icons/gora"
import { useT } from "../../../../../lib/i18n"
import { cn } from "../../../../../lib/utils"
import { fileCategory, formatDate, formatSize, hasThumbnail, parentPath, thumbUrl, typeLabel, type FileEntryLike } from "../../../../files/files-format"

export interface PhoneContentMatch { line: number; text: string }

/** Long-press time that starts a selection; moving further than MOVE_SLOP px first means a scroll, not a press. */
export const LONG_PRESS_MS = 420
const MOVE_SLOP = 10
const ROW = 60
const TILE_MIN = 104
const GAP = 8

function Glyph({ entry }: { entry: FileEntryLike }) {
  const category = fileCategory(entry)
  const Icon = entry.kind === "dir" ? Folder
    : category === "image" ? FileImage : category === "video" ? FileVideo : category === "audio" ? FileAudio
      : category === "archive" ? Archive : category === "code" ? FileCode : category === "spreadsheet" ? Table : FileText
  return <Icon size={20} />
}

/** The small picture of a row or tile: a thumbnail when the server makes one, else the kind's icon. */
function Media({ entry, size }: { entry: FileEntryLike; size: "row" | "tile" }) {
  const [broken, setBroken] = useState(false)
  if (!broken && hasThumbnail(entry) && !entry.link) return <img src={thumbUrl(entry.path)} alt="" loading="lazy" decoding="async" className="gora-pf-thumb" draggable={false} onError={() => setBroken(true)} />
  return size === "tile" ? <span className="gora-pf-bigicon"><Glyph entry={entry} /></span> : <Glyph entry={entry} />
}

/**
 * Tap opens, a long press selects (then a tap toggles), a context-menu gesture is swallowed. Returns the handlers for one
 * target; `onTap` is skipped after a long press so the finger lifting does not open the item.
 */
export function usePressHandlers(onTap: () => void, onLong: () => void) {
  const state = useRef<{ x: number; y: number; timer: ReturnType<typeof setTimeout> | null; fired: boolean }>({ x: 0, y: 0, timer: null, fired: false })
  const cancel = () => { if (state.current.timer) { clearTimeout(state.current.timer); state.current.timer = null } }
  useEffect(() => cancel, [])
  return {
    onPointerDown: (e: ReactPointerEvent) => {
      if (e.pointerType === "mouse" && e.button !== 0) return
      cancel()
      state.current = { x: e.clientX, y: e.clientY, fired: false, timer: setTimeout(() => { state.current.fired = true; state.current.timer = null; onLong() }, LONG_PRESS_MS) }
    },
    onPointerMove: (e: ReactPointerEvent) => { if (state.current.timer && Math.hypot(e.clientX - state.current.x, e.clientY - state.current.y) > MOVE_SLOP) cancel() },
    onPointerUp: cancel,
    onPointerCancel: cancel,
    onPointerLeave: cancel,
    onContextMenu: (e: { preventDefault(): void }) => e.preventDefault(),
    onClick: () => { if (state.current.fired) { state.current.fired = false; return } onTap() },
  }
}

export interface PhoneFilesListProps {
  entries: FileEntryLike[]
  view: "list" | "grid"
  selected: ReadonlySet<string>
  cut: ReadonlySet<string>
  showLocation?: boolean
  showOpened?: boolean
  matches?: Map<string, PhoneContentMatch[]>
  footer?: ReactNode
  /** Tap on an item when nothing is selected. */
  onOpen: (entry: FileEntryLike) => void
  /** Long press, or a tap while something is selected. */
  onToggle: (entry: FileEntryLike) => void
  /** The «…» of a row. */
  onMore: (entry: FileEntryLike) => void
  onEndReached?: () => void
}

interface ItemProps {
  entry: FileEntryLike
  selected: boolean
  selecting: boolean
  cut: boolean
  onOpen: (entry: FileEntryLike) => void
  onToggle: (entry: FileEntryLike) => void
}

function useItemPress(p: ItemProps) {
  return usePressHandlers(() => (p.selecting ? p.onToggle(p.entry) : p.onOpen(p.entry)), () => p.onToggle(p.entry))
}

/** «12 КБ · вчера» / «Папка · 2 дек» */
export function entryMeta(entry: FileEntryLike, folderLabel: string, opened: boolean): string {
  const when = entry.partial ? "—" : formatDate(opened && entry.openedAt ? entry.openedAt : entry.mtimeMs)
  const first = entry.link ? typeLabel(entry) : entry.kind === "dir" ? folderLabel : entry.partial ? null : formatSize(entry.size)
  return first ? `${first} · ${when}` : when
}

const Row = memo(function Row(props: ItemProps & { showLocation: boolean; showOpened: boolean; matches?: PhoneContentMatch[]; onMore: (entry: FileEntryLike) => void }) {
  const t = useT()
  const { entry, selected, selecting } = props
  const press = useItemPress(props)
  return (
    <div role="row" tabIndex={0} data-path={entry.path} aria-selected={selected} className={cn("gora-pf-row", selected && "is-selected", props.cut && "is-cut", entry.name.startsWith(".") && "is-hidden")}
      onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); selecting ? props.onToggle(entry) : props.onOpen(entry) } }} {...press}>
      <span className={cn("gora-pf-tile", selecting && "is-check", selected && "is-on")}>
        {selecting ? (selected ? <Check size={18} /> : null) : <Media entry={entry} size="row" />}
        {entry.link && !selecting && <Link2 className="gora-pf-link" size={11} aria-label={t("files.list.link")} />}
      </span>
      <span className="gora-pf-text">
        <span className="gora-pf-name"><span className="gora-pf-ell">{entry.name}</span>{entry.starred && <Star className="gora-pf-star" size={13} aria-label={t("files.list.starred")} />}</span>
        <span className="gora-pf-meta gora-pf-ell">{entryMeta(entry, t("phoneFiles.folder"), props.showOpened)}</span>
        {props.showLocation && <span className="gora-pf-meta gora-pf-ell">{parentPath(entry.path) ?? ""}</span>}
        {props.matches?.slice(0, 3).map((match) => <span key={match.line} className="gora-pf-meta gora-pf-ell gora-pf-match"><span>{match.line}:</span> {match.text.trim()}</span>)}
      </span>
      {!selecting && (
        <button type="button" className="gora-pf-more" aria-label={t("phoneFiles.rowMenu", { name: entry.name })} onPointerDown={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); props.onMore(entry) }}>
          <MoreHorizontal size={20} />
        </button>
      )}
    </div>
  )
})

const Tile = memo(function Tile(props: ItemProps) {
  const t = useT()
  const { entry, selected, selecting } = props
  const press = useItemPress(props)
  return (
    <div role="gridcell" tabIndex={0} data-path={entry.path} aria-selected={selected} title={entry.name} className={cn("gora-pf-tilecell", selected && "is-selected", props.cut && "is-cut", entry.name.startsWith(".") && "is-hidden")}
      onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); selecting ? props.onToggle(entry) : props.onOpen(entry) } }} {...press}>
      <span className="gora-pf-tilemedia"><Media entry={entry} size="tile" />{selecting && <span className={cn("gora-pf-tilecheck", selected && "is-on")}>{selected ? <Check size={14} /> : null}</span>}</span>
      <span className="gora-pf-tilename">{entry.starred && <Star className="gora-pf-star" size={11} aria-label={t("files.list.starred")} />}{entry.name}</span>
    </div>
  )
})

/** The folder as one-handed rows or tiles, virtualised so a folder with tens of thousands of items stays fast. */
export const PhoneFilesList = memo(function PhoneFilesList(props: PhoneFilesListProps) {
  const { entries, view } = props
  const scroller = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    const element = scroller.current
    if (!element) return
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(([item]) => setWidth(item!.contentRect.width))
    observer?.observe(element)
    setWidth(element.clientWidth)
    return () => observer?.disconnect()
  }, [])
  const columns = view === "grid" ? Math.max(2, Math.floor((Math.max(0, width - 24) + GAP) / (TILE_MIN + GAP))) : 1
  const tileWidth = view === "grid" ? (Math.max(0, width - 24) - GAP * (columns - 1)) / columns : 0
  const tileHeight = Math.round(tileWidth) + 38
  const rowCount = view === "grid" ? Math.ceil(entries.length / columns) : entries.length
  const virtualizer = useVirtualizer({
    count: rowCount,
    getScrollElement: () => scroller.current,
    estimateSize: () => (view === "grid" ? tileHeight + GAP : ROW),
    overscan: 8,
  })
  useEffect(() => { virtualizer.measure() }, [view, columns, tileHeight])
  const items = virtualizer.getVirtualItems()
  const last = items[items.length - 1]
  useEffect(() => { if (last && last.index >= rowCount - 20) props.onEndReached?.() }, [last?.index, rowCount])
  const selecting = props.selected.size > 0
  const itemProps = (entry: FileEntryLike): ItemProps => ({ entry, selected: props.selected.has(entry.path), selecting, cut: props.cut.has(entry.path), onOpen: props.onOpen, onToggle: props.onToggle })
  return (
    <div ref={scroller} className="gora-pf-scroll">
      <div className="gora-pf-virtual" style={{ height: virtualizer.getTotalSize() }}>
        {items.map((item) => {
          if (view === "grid") {
            return (
              <div key={item.key} className="gora-pf-gridrow" style={{ transform: `translateY(${item.start}px)`, height: tileHeight, gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
                {entries.slice(item.index * columns, item.index * columns + columns).map((entry) => <Tile key={entry.path} {...itemProps(entry)} />)}
              </div>
            )
          }
          const entry = entries[item.index]!
          return (
            <div key={item.key} data-index={item.index} ref={virtualizer.measureElement} className="gora-pf-rowhost" style={{ transform: `translateY(${item.start}px)` }}>
              <Row {...itemProps(entry)} showLocation={Boolean(props.showLocation)} showOpened={Boolean(props.showOpened)} matches={props.matches?.get(entry.path)} onMore={props.onMore} />
            </div>
          )
        })}
      </div>
      {props.footer}
    </div>
  )
})

export interface PhoneTrashItem { id: string; name: string; originalPath: string; kind: "dir" | "file"; size: number; deletedAt: number; sizePending?: boolean }

/** The trash: tap a row for «Восстановить / Удалить навсегда», long press selects several. */
export function PhoneTrashList({ items, selected, onTap, onToggle }: { items: PhoneTrashItem[]; selected: ReadonlySet<string>; onTap: (item: PhoneTrashItem) => void; onToggle: (item: PhoneTrashItem) => void }) {
  const t = useT()
  const selecting = selected.size > 0
  return (
    <div className="gora-pf-scroll">
      {items.map((item) => <TrashRow key={item.id} item={item} selected={selected.has(item.id)} selecting={selecting} onTap={onTap} onToggle={onToggle} folderLabel={t("phoneFiles.folder")} />)}
    </div>
  )
}

function TrashRow({ item, selected, selecting, onTap, onToggle, folderLabel }: { item: PhoneTrashItem; selected: boolean; selecting: boolean; onTap: (item: PhoneTrashItem) => void; onToggle: (item: PhoneTrashItem) => void; folderLabel: string }) {
  const press = usePressHandlers(() => (selecting ? onToggle(item) : onTap(item)), () => onToggle(item))
  const entry = { name: item.name, path: item.id, kind: item.kind } as FileEntryLike
  return (
    <div role="row" tabIndex={0} aria-selected={selected} className={cn("gora-pf-row", selected && "is-selected")} {...press}>
      <span className={cn("gora-pf-tile", selecting && "is-check", selected && "is-on")}>{selecting ? (selected ? <Check size={18} /> : null) : <Glyph entry={entry} />}</span>
      <span className="gora-pf-text">
        <span className="gora-pf-name"><span className="gora-pf-ell">{item.name}</span></span>
        <span className="gora-pf-meta gora-pf-ell">{`${item.kind === "dir" ? folderLabel : item.sizePending ? "…" : formatSize(item.size)} · ${formatDate(item.deletedAt)}`}</span>
        <span className="gora-pf-meta gora-pf-ell">{parentPath(item.originalPath) ?? item.originalPath}</span>
      </span>
    </div>
  )
}
