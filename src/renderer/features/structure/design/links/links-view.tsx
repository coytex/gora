import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react"
import { Popover, PopoverContent, PopoverTrigger } from "../../../../components/ui/popover"
import { ListFilter, Loader2, X } from "../../../../icons/gora"
import { useT } from "../../../../lib/i18n"
import { cn } from "../../../../lib/utils"
import { HOLE_KINDS, isFiltered, linkNodeKind, moveSelection, NO_FILTER, type HoleKind, type LinkMove, type LinksFilter } from "../../../../../shared/design-links"
import { CanvasView, type EdgeSaid } from "../../canvas/canvas-view"
import { StructureSearch } from "../../structure-search"
import type { DesignModeViewProps } from "../registry"
import { bandOfKind, linksCanvas, RELATION_ORDER, saidLink } from "./links-canvas"
import { useDesignLinks } from "./use-design-links"

/** A corner control of the canvas is an icon on a filled chip; the words are its tooltip. */
const cornerButton = "flex h-7 items-center justify-center gap-1 rounded-md bg-muted px-1.5 text-meta text-muted-foreground hover:text-foreground"

export const HOLE_LABEL_KEY: Record<HoleKind, string> = {
  "action-unbound": "structure.designLinks.filter.actionUnbound",
  "request-unused": "structure.designLinks.filter.requestUnused",
  "request-unknown": "structure.designLinks.filter.requestUnknown",
}

const MOVES: Record<string, LinkMove> = { ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right", Home: "first", End: "last" }

/** The filter of the holes: one button with the number of holes, a menu of the three kinds, and the picked kind as a chip. */
function HoleFilter({ counts, value, onChange, narrow }: { counts: Record<HoleKind, number> & { total: number }; value: LinksFilter["holes"]; onChange: (next: LinksFilter["holes"]) => void; narrow: boolean }) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const pick = (next: LinksFilter["holes"]) => { onChange(next === value ? null : next); setOpen(false) }
  return (
    <div className="flex min-w-0 items-center gap-1.5" data-testid="design-links-holes">
      {value ? (
        <span className={cn("flex items-center", narrow ? "max-w-[110px]" : "max-w-[260px]")}>
          <span className="flex min-w-0 max-w-full items-center gap-1 rounded-full bg-muted py-0.5 pl-2.5 pr-1 text-meta text-foreground" data-testid="design-links-holes-chip">
            <span className="min-w-0 truncate">{t(value === "any" ? "structure.designLinks.filter.any" : HOLE_LABEL_KEY[value])}</span>
            <button type="button" className="flex h-4 w-4 items-center justify-center rounded-full text-muted-foreground hover:bg-foreground/[0.08] hover:text-foreground" onClick={() => onChange(null)} aria-label={t("structure.designLinks.filter.clear")} title={t("structure.designLinks.filter.clear")} data-testid="design-links-holes-clear">
              <X className="h-3 w-3" />
            </button>
          </span>
        </span>
      ) : null}
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button type="button" className={cn(cornerButton, value && "text-foreground")} aria-pressed={!!value} title={t("structure.designLinks.filter.title")} aria-label={t("structure.designLinks.filter.title")} data-testid="design-links-holes-button">
            <ListFilter className="h-3.5 w-3.5 flex-shrink-0" />
            {counts.total > 0 ? <span className="tabular-nums" data-testid="design-links-holes-total">{counts.total}</span> : null}
          </button>
        </PopoverTrigger>
        <PopoverContent align="end" className="w-72 p-1" data-testid="design-links-holes-menu">
          <p className="px-2 py-1.5 text-meta text-muted-foreground">{counts.total === 0 ? t("structure.designLinks.filter.none") : t("structure.designLinks.filter.hint")}</p>
          {counts.total > 0 ? (
            <button type="button" onClick={() => pick("any")} className={cn("flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-body hover:bg-foreground/[0.05]", value === "any" && "bg-foreground/[0.06]")} data-testid="design-links-holes-item" data-hole="any">
              <span className="min-w-0 flex-1 truncate">{t("structure.designLinks.filter.any")}</span>
              <span className="tabular-nums text-muted-foreground">{counts.total}</span>
            </button>
          ) : null}
          {HOLE_KINDS.map((kind) => (
            <button key={kind} type="button" disabled={counts[kind] === 0} onClick={() => pick(kind)} className={cn("flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-body hover:bg-foreground/[0.05] disabled:pointer-events-none disabled:opacity-50", value === kind && "bg-foreground/[0.06]")} data-testid="design-links-holes-item" data-hole={kind}>
              <span className="min-w-0 flex-1">{t(HOLE_LABEL_KEY[kind])}</span>
              <span className="tabular-nums text-muted-foreground">{counts[kind]}</span>
            </button>
          ))}
        </PopoverContent>
      </Popover>
    </div>
  )
}

/**
 * The «Связи» layer: screens, requests and data in three columns on the shared canvas. Nothing is drawn between them until a card is
 * picked: then its own lines are (a screen's requests and the tables behind them, a request's screens and tables, a table's requests
 * and the screens behind them), each said on the card at the other end («читает», «вызывает», «пишет»). The strip over the canvas
 * counts the columns, filters the holes and searches; the arrow keys walk the cards; the panel beside it reads the picked card.
 */
export function LinksView({ projectId, selectedKey, onSelectKey }: DesignModeViewProps) {
  const t = useT()
  const { wire, index, isLoading, isError, loaded } = useDesignLinks(projectId)
  const [filter, setFilter] = useState<LinksFilter>(NO_FILTER)
  const [openMap, setOpenMap] = useState<ReadonlyMap<string, boolean>>(new Map())
  const frame = useRef<HTMLDivElement>(null)

  const canvas = useMemo(() => linksCanvas(index, { filter, selected: selectedKey, open: openMap, t }), [index, filter, selectedKey, openMap, t])
  const describeEdge = useCallback((said: EdgeSaid) => saidLink(said, t), [t])

  const toggle = useCallback((id: string) => setOpenMap((prev) => { const next = new Map(prev); next.set(id, !(canvas.openIds.has(id))); return next }), [canvas.openIds])
  const select = useCallback((id: string) => onSelectKey(id === selectedKey ? null : id), [onSelectKey, selectedKey])

  // a picked card inside a folded frame opens the frame: the keyboard and the panel's links can reach any card
  const reveal = useCallback((key: string) => {
    const group = canvas.groupOf.get(key)
    if (group && !canvas.openIds.has(group)) setOpenMap((prev) => new Map(prev).set(group, true))
  }, [canvas.groupOf, canvas.openIds])
  useEffect(() => { if (selectedKey) reveal(selectedKey) }, [selectedKey, reveal])

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || event.metaKey || event.ctrlKey || event.altKey) return
    if (event.key === "Escape") {
      if (selectedKey) { event.preventDefault(); onSelectKey(null) }
      return
    }
    const move = MOVES[event.key]
    if (!move) return
    const next = moveSelection(index, canvas.columns, selectedKey !== null && linkNodeKind(selectedKey) ? selectedKey : null, move)
    if (!next) return
    event.preventDefault()
    if (next !== selectedKey) onSelectKey(next)
  }

  const filtered = isFiltered(filter)
  const nothingToShow = loaded && wire.counts.screens + wire.counts.requests + wire.counts.tables === 0
  const viewKey = `${filtered ? "f" : ""}${canvas.shown.screens}.${canvas.shown.requests}.${canvas.shown.tables}`

  if (!loaded) {
    return (
      <div className="flex h-full items-center justify-center" data-testid="design-links-loading">
        {isLoading ? <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" /> : isError ? <p className="text-meta text-muted-foreground" data-testid="design-links-error">{t("structure.designLinks.error")}</p> : null}
      </div>
    )
  }
  if (nothingToShow) {
    return (
      <div className="flex h-full min-h-0 flex-1 items-center justify-center px-6 py-8" data-testid="design-links-empty">
        <div className="flex max-w-sm flex-col items-center gap-2 text-center">
          <div className="text-body font-medium text-foreground">{t("structure.designLinks.empty.title")}</div>
          <p className="text-meta text-muted-foreground">{t("structure.designLinks.empty.hint")}</p>
        </div>
      </div>
    )
  }

  const noMatch = filtered && canvas.shown.screens + canvas.shown.requests + canvas.shown.tables === 0
  return (
    <div
      ref={frame}
      className="h-full min-h-0 min-w-0 rounded-xl outline-none focus-visible:ring-1 focus-visible:ring-foreground/30"
      tabIndex={0}
      role="group"
      aria-label={t("structure.designLinks.label")}
      aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight Home End Escape"
      onKeyDown={onKeyDown}
      data-testid="design-links"
      data-selected={selectedKey ?? ""}
    >
      <CanvasView
        model={canvas.model}
        selectedId={canvas.selectedId}
        onSelect={select}
        onToggleGroup={toggle}
        focus={canvas.focus}
        describeEdge={describeEdge}
        relationOrder={RELATION_ORDER}
        bandOf={bandOfKind}
        viewKey={viewKey}
        testId="design-links-canvas"
      >
        {({ narrow }) => (
          <>
            <div className="absolute right-2 top-2 z-10 flex items-center gap-2">
              <div className="flex min-w-0 items-center gap-2 text-meta text-muted-foreground" data-testid="design-links-counts">
                {(["screens", "requests", "tables"] as const).map((kind) => (
                  <span key={kind} className="flex items-center gap-1 whitespace-nowrap" title={t(`structure.designLinks.count.${kind}`, { count: canvas.shown[kind] })} data-testid="design-links-count" data-column={kind}>
                    {narrow ? null : <span>{t(`structure.designLinks.column.${kind}`)}</span>}
                    <span className="tabular-nums text-foreground">{canvas.shown[kind]}</span>
                  </span>
                ))}
              </div>
              <HoleFilter counts={wire.counts.holes} value={filter.holes} onChange={(holes) => setFilter((f) => ({ ...f, holes }))} narrow={narrow} />
              <StructureSearch value={filter.query} onChange={(query) => setFilter((f) => ({ ...f, query }))} />
            </div>
            <p className="pointer-events-none absolute bottom-2 left-1/2 z-10 max-w-[90%] -translate-x-1/2 truncate rounded-md bg-background px-2 py-1 text-meta text-muted-foreground" data-testid="design-links-caption">
              {noMatch ? t("structure.designLinks.empty.noMatch") : selectedKey && canvas.focus ? t("structure.designLinks.caption.picked") : !wire.serverRead ? t("structure.designLinks.caption.serverUnread") : filter.holes === "request-unknown" && !wire.scanPresent ? t("structure.designLinks.caption.noScan") : t("structure.designLinks.caption.pick")}
            </p>
            {noMatch ? (
              <button type="button" className="absolute bottom-10 left-1/2 z-10 h-7 -translate-x-1/2 rounded-md bg-foreground/[0.08] px-3 text-meta text-foreground hover:bg-foreground/[0.12]" onClick={() => setFilter(NO_FILTER)} data-testid="design-links-reset">
                {t("structure.designLinks.filter.clear")}
              </button>
            ) : null}
          </>
        )}
      </CanvasView>
    </div>
  )
}
