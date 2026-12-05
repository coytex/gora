"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import type { CanvasNode, NodeType } from "../../../../../shared/design-canvas/model"
import { AlertTriangle, Bookmark, ChevronDown, ChevronRight, Circle, Copy, Eye, EyeOff, Folder, Group, Lock, LockOpen, Pencil, Square, Type } from "../../../../icons/gora"
import { useT } from "../../../../lib/i18n"
import { cn } from "../../../../lib/utils"
import { canHold, isVirtualId } from "./tree-ops"

const TYPE_ICON: Record<NodeType, typeof Square> = {
  FRAME: Group, SECTION: Group, GROUP: Folder, TEXT: Type, RECTANGLE: Square, ELLIPSE: Circle, LINE: Pencil, STAR: Pencil, REGULAR_POLYGON: Pencil, VECTOR: Pencil,
  BOOLEAN_OPERATION: Pencil, COMPONENT: Bookmark, COMPONENT_SET: Bookmark, INSTANCE: Copy, SLICE: Square, UNSUPPORTED: AlertTriangle,
}
const LAYER_ROWS = 400

export interface LayerRow { n: CanvasNode; depth: number; parent: string | null }
export interface LayersPanelProps {
  rows: readonly LayerRow[]
  selected: readonly string[]
  canEdit: boolean
  onSelect: (id: string, additive: boolean) => void
  onToggleVisible: (id: string, visible: boolean) => void
  onToggleLock: (id: string, locked: boolean) => void
  onRename: (id: string, name: string) => void
  /** Drop of layers: `index` counts among the new parent's real children in drawing order (bottom first), undefined = on top. */
  onMove: (ids: string[], parentId: string, index: number | undefined) => void
}
type Over = { id: string; pos: "before" | "after" | "inside" }
interface DragState { ids: string[]; label: string; x: number; y: number; over: Over | null }

/**
 * The layers tree: the top of the drawing order first, a chevron to fold a node, the eye and the lock, a double click to rename, and
 * a drag (with the pointer, so it works the same everywhere) to reorder or to put a layer into another frame; the line shows where it lands.
 */
export function LayersPanel(p: LayersPanelProps) {
  const t = useT()
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set())
  const [renaming, setRenaming] = useState<string | null>(null)
  const [drag, setDrag] = useState<DragState | null>(null)
  const press = useRef<{ id: string; x: number; y: number } | null>(null)
  const dragRef = useRef<DragState | null>(null)
  const suppressClick = useRef(false)
  const live = useRef(p)
  live.current = p

  const model = useMemo(() => {
    const byId = new Map(p.rows.map((r) => [r.n.id, r] as const))
    const kids = new Map<string, LayerRow[]>()
    for (const r of p.rows) if (r.parent) { const l = kids.get(r.parent); if (l) l.push(r); else kids.set(r.parent, [r]) }
    return { byId, kids }
  }, [p.rows])
  // a node that is selected is shown: its ancestors unfold
  useEffect(() => {
    const last = p.selected[p.selected.length - 1]
    if (!last) return
    let cur = model.byId.get(last)?.parent ?? null
    const open: string[] = []
    while (cur) { open.push(cur); cur = model.byId.get(cur)?.parent ?? null }
    if (open.some((o) => collapsed.has(o))) setCollapsed((c) => new Set([...c].filter((x) => !open.includes(x))))
    // only when the selection changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.selected.join("|")])

  const list = useMemo(() => {
    const out: LayerRow[] = []
    const walk = (r: LayerRow) => {
      out.push(r)
      if (collapsed.has(r.n.id)) return
      const k = model.kids.get(r.n.id) ?? []
      for (let i = k.length - 1; i >= 0; i--) walk(k[i]!)
    }
    const root = p.rows[0]
    if (root) walk(root)
    return out
  }, [p.rows, model, collapsed])

  const dropTarget = (x: number, y: number, ids: readonly string[]): Over | null => {
    const el = document.elementFromPoint(x, y)?.closest("[data-layer-id]") as HTMLElement | null
    const id = el?.dataset.layerId
    if (!el || !id || isVirtualId(id)) return null
    const row = model.byId.get(id)
    if (!row) return null
    // nothing goes into itself or into what it holds
    const banned = new Set<string>(ids)
    const walk = (i: string) => { for (const c of model.kids.get(i) ?? []) { banned.add(c.n.id); walk(c.n.id) } }
    for (const i of ids) walk(i)
    const r = el.getBoundingClientRect()
    const f = (y - r.top) / Math.max(1, r.height)
    const root = row.parent === null
    const parentRow = row.parent ? model.byId.get(row.parent) : undefined
    const intoOk = canHold(row.n) && !banned.has(id)
    const besideOk = !root && !!parentRow && canHold(parentRow.n) && !banned.has(parentRow.n.id) && !isVirtualId(parentRow.n.id)
    if (intoOk && f > 0.28 && f < 0.72) return { id, pos: "inside" }
    if (besideOk) return { id, pos: f < 0.5 ? "before" : "after" }
    return intoOk ? { id, pos: "inside" } : null
  }

  const finish = (d: DragState) => {
    const over = d.over
    if (!over) return
    const row = model.byId.get(over.id)
    if (!row) return
    if (over.pos === "inside") { live.current.onMove(d.ids, row.n.id, undefined); return }
    const parent = row.parent!
    const sibs = (model.kids.get(parent) ?? []).filter((c) => !d.ids.includes(c.n.id) && !isVirtualId(c.n.id))
    const at = sibs.findIndex((c) => c.n.id === row.n.id)
    live.current.onMove(d.ids, parent, over.pos === "before" ? at + 1 : at)
  }

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>, n: CanvasNode) => {
    if (e.button !== 0 || !p.canEdit || isVirtualId(n.id) || p.rows[0]?.n.id === n.id) return
    if ((e.target as HTMLElement).closest("button,input")) return
    press.current = { id: n.id, x: e.clientX, y: e.clientY }
    const move = (ev: PointerEvent) => {
      const pr = press.current
      if (!pr) return
      const cur = live.current
      const prev = dragRef.current
      if (!prev && Math.hypot(ev.clientX - pr.x, ev.clientY - pr.y) < 5) return
      const ids = prev?.ids ?? (cur.selected.includes(pr.id) ? [...cur.selected] : [pr.id])
      const name = model.byId.get(pr.id)?.n.name ?? ""
      const next: DragState = { ids, label: prev?.label ?? (ids.length > 1 ? String(ids.length) : name), x: ev.clientX, y: ev.clientY, over: dropTarget(ev.clientX, ev.clientY, ids) }
      dragRef.current = next
      setDrag(next)
    }
    const up = () => {
      window.removeEventListener("pointermove", move)
      window.removeEventListener("pointerup", up)
      window.removeEventListener("pointercancel", up)
      press.current = null
      const d = dragRef.current
      dragRef.current = null
      setDrag(null)
      if (d) { suppressClick.current = true; setTimeout(() => { suppressClick.current = false }, 0); finish(d) }
    }
    window.addEventListener("pointermove", move)
    window.addEventListener("pointerup", up)
    window.addEventListener("pointercancel", up)
  }

  return (
    <div className="relative min-h-0 flex-1 select-none overflow-y-auto pb-1" role="tree" aria-label={t("structure.designCanvas.layers")} data-testid="canvas-layer-tree">
      {list.slice(0, LAYER_ROWS).map(({ n, depth }) => {
        const Icon = TYPE_ICON[n.type] ?? Square
        const real = !isVirtualId(n.id)
        const hasKids = (model.kids.get(n.id)?.length ?? 0) > 0
        const folded = collapsed.has(n.id)
        const sel = p.selected.includes(n.id)
        const over = drag?.over?.id === n.id ? drag.over.pos : null
        return (
          <div
            key={n.id}
            role="treeitem"
            aria-selected={sel}
            aria-expanded={hasKids ? !folded : undefined}
            className={cn("group relative flex h-6 items-center gap-1 pr-1 text-meta", sel ? "bg-foreground/[0.1] text-foreground" : "text-foreground/80 hover:bg-foreground/[0.05]", n.visible === false && "opacity-50", over === "inside" && "bg-[#0a4dff]/15 ring-1 ring-inset ring-[#0a4dff]", drag?.ids.includes(n.id) && "opacity-40")}
            style={{ paddingLeft: 2 + Math.min(depth, 10) * 10 }}
            onPointerDown={(e) => onPointerDown(e, n)}
            onClick={(e) => { if (suppressClick.current) return; p.onSelect(n.id, e.shiftKey || e.metaKey || e.ctrlKey) }}
            data-testid="canvas-layer"
            data-layer-id={n.id}
            data-drop={over ?? undefined}
          >
            {over === "before" ? <span className="pointer-events-none absolute inset-x-0 top-0 h-0.5 bg-[#0a4dff]" data-testid="canvas-layer-drop" /> : null}
            {over === "after" ? <span className="pointer-events-none absolute inset-x-0 bottom-0 h-0.5 bg-[#0a4dff]" data-testid="canvas-layer-drop" /> : null}
            {hasKids ? (
              <button type="button" className="flex h-4 w-4 flex-shrink-0 items-center justify-center rounded text-muted-foreground hover:text-foreground" onClick={(e) => { e.stopPropagation(); setCollapsed((c) => { const x = new Set(c); if (x.has(n.id)) x.delete(n.id); else x.add(n.id); return x }) }} aria-label={t(folded ? "structure.designCanvasEditor.unfold" : "structure.designCanvasEditor.fold")} data-testid="canvas-layer-fold">
                {folded ? <ChevronRight className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
              </button>
            ) : <span className="w-4 flex-shrink-0" />}
            <Icon className="h-3 w-3 flex-shrink-0 text-muted-foreground" aria-hidden />
            {renaming === n.id ? (
              <input autoFocus defaultValue={n.name} className="h-5 min-w-0 flex-1 rounded bg-background px-1 text-meta text-foreground outline-none ring-1 ring-ring" onClick={(e) => e.stopPropagation()}
                onBlur={(e) => { p.onRename(n.id, e.target.value); setRenaming(null) }}
                onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); else if (e.key === "Escape") setRenaming(null); e.stopPropagation() }} data-testid="canvas-layer-rename" />
            ) : (
              <span className="min-w-0 flex-1 truncate" title={t(`structure.designCanvas.type.${n.type}`)} onDoubleClick={(e) => { if (real && p.canEdit) { e.stopPropagation(); setRenaming(n.id) } }}>{n.name}</span>
            )}
            {real && p.canEdit ? (
              <>
                <button type="button" className={cn("h-4 w-4 flex-shrink-0 items-center justify-center rounded text-muted-foreground hover:text-foreground group-hover:flex", n.visible === false ? "flex" : "hidden")} onClick={(e) => { e.stopPropagation(); p.onToggleVisible(n.id, n.visible === false) }} title={t(n.visible === false ? "structure.designCanvas.show" : "structure.designCanvas.hide")} aria-label={t(n.visible === false ? "structure.designCanvas.show" : "structure.designCanvas.hide")} data-testid="canvas-layer-eye">
                  {n.visible === false ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
                </button>
                <button type="button" className={cn("h-4 w-4 flex-shrink-0 items-center justify-center rounded text-muted-foreground hover:text-foreground group-hover:flex", n.locked ? "flex" : "hidden")} onClick={(e) => { e.stopPropagation(); p.onToggleLock(n.id, !n.locked) }} title={t(n.locked ? "structure.designCanvas.unlock" : "structure.designCanvas.lock")} aria-label={t(n.locked ? "structure.designCanvas.unlock" : "structure.designCanvas.lock")} data-testid="canvas-layer-lock">
                  {n.locked ? <Lock className="h-3 w-3" /> : <LockOpen className="h-3 w-3" />}
                </button>
              </>
            ) : null}
          </div>
        )
      })}
      {list.length > LAYER_ROWS ? <p className="px-2 py-1 text-meta text-muted-foreground">{t("structure.designCanvas.more", { count: list.length - LAYER_ROWS })}</p> : null}
      {drag ? <div className="pointer-events-none fixed z-50 max-w-[160px] truncate rounded bg-foreground px-1.5 py-0.5 text-meta text-background shadow" style={{ left: drag.x + 10, top: drag.y + 8 }} data-testid="canvas-layer-ghost">{drag.label}</div> : null}
    </div>
  )
}
