"use client"

import type { ReactNode } from "react"
import { Clock, Keyboard, MousePointer2 } from "../../../../icons/gora"
import type { Arrow, LinkBox, LinkRef } from "../../../../../shared/design-canvas/links"
import { cn } from "../../../../lib/utils"

/** The overview of the transitions: arrows from the element to the target board, drawn in the world layer of the canvas (so they pan and zoom with it). */
export interface LinksOverlayProps {
  arrows: readonly Arrow[]
  /** Links with no target board that still deserve a mark on their element (a transition to nothing). */
  dangling: ReadonlyArray<{ id: string; label: string; box: LinkBox }>
  zoom: number
  selected: string | null
  onSelect: (id: string | null) => void
  /** The element's text: the label's tooltip. */
  labelOf: (link: LinkRef) => string
  /** The name of the target board: the label says «→ name». */
  targetOf: (link: LinkRef) => string
  /** Picking a target: every board becomes a target for one click. */
  pick: { boards: ReadonlyArray<{ id: string; name: string; box: LinkBox }>; onPick: (boardId: string) => void; onCancel: () => void } | null
}

const KIND_COLOR: Record<string, string> = { go: "#0a4dff", replace: "#0a4dff", overlay: "#0f8f7a" }
const DARK_COLOR: Record<string, string> = { go: "#7b95ff", replace: "#7b95ff", overlay: "#4cc7b0" }

export function TriggerGlyph({ on, className }: { on: string; className?: string }): ReactNode {
  if (on === "after") return <Clock className={className} aria-hidden />
  if (on === "key") return <Keyboard className={className} aria-hidden />
  return <MousePointer2 className={className} aria-hidden />
}

export function LinksOverlay(p: LinksOverlayProps) {
  const k = 1 / p.zoom
  const dark = typeof document !== "undefined" && document.documentElement.classList.contains("dark")
  const colorOf = (a: Arrow) => (dark ? DARK_COLOR : KIND_COLOR)[a.link.do] ?? (dark ? "#7b95ff" : "#0a4dff")
  const head = (a: Arrow) => {
    const ang = Math.atan2(a.b.y - a.c2.y, a.b.x - a.c2.x)
    const s = 11 * k
    const pt = (da: number, len: number) => `${a.b.x - Math.cos(ang + da) * len},${a.b.y - Math.sin(ang + da) * len}`
    return `${a.b.x},${a.b.y} ${pt(0.45, s)} ${pt(-0.45, s)}`
  }
  // labels that would sit on each other (arrows to neighbouring screens) are moved down, one label height at a time
  const placed: Array<{ x: number; y: number }> = []
  const shifts = new Map<string, number>()
  for (const a of [...p.arrows].sort((u, v) => u.mid.x - v.mid.x || u.mid.y - v.mid.y)) {
    const x = a.mid.x * p.zoom
    let y = a.mid.y * p.zoom
    while (placed.some((q) => Math.abs(q.x - x) < 150 && Math.abs(q.y - y) < 22)) y += 22
    placed.push({ x, y })
    shifts.set(a.id, y - a.mid.y * p.zoom)
  }
  return (
    <div className="pointer-events-none absolute left-0 top-0" data-testid="links-overlay">
      <svg className="absolute left-0 top-0 overflow-visible" width={1} height={1} aria-hidden>
        {p.arrows.map((a) => {
          const on = a.id === p.selected
          const c = colorOf(a)
          return (
            <g key={a.id} data-testid="link-arrow" data-link={a.id}>
              <rect x={a.el.x - 2 * k} y={a.el.y - 2 * k} width={a.el.w + 4 * k} height={a.el.h + 4 * k} rx={5 * k} fill="none" stroke={c} strokeWidth={(on ? 2.5 : 1.5) * k} />
              <path d={a.path} fill="none" stroke={c} strokeWidth={(on ? 3 : 2) * k} strokeLinecap="round" strokeDasharray={a.link.do === "overlay" ? `${2 * k} ${5 * k}` : undefined} />
              <polygon points={head(a)} fill={c} />
            </g>
          )
        })}
        {p.dangling.map((d) => (
          <rect key={d.id} x={d.box.x - 2 * k} y={d.box.y - 2 * k} width={d.box.w + 4 * k} height={d.box.h + 4 * k} rx={5 * k} fill="none" stroke="#e5484d" strokeWidth={1.5 * k} strokeDasharray={`${4 * k} ${3 * k}`} data-testid="link-dangling" />
        ))}
      </svg>
      {p.arrows.map((a) => {
        const on = a.id === p.selected
        const target = p.targetOf(a.link)
        const text = target ? `→ ${target}` : p.labelOf(a.link)
        return (
          <button
            key={a.id}
            type="button"
            className={cn("pointer-events-auto absolute flex max-w-[220px] items-center gap-1 whitespace-nowrap rounded-full border bg-background px-2 py-0.5 text-meta shadow-sm", on ? "border-[#0a4dff] text-foreground dark:border-[#7b95ff]" : "border-border text-foreground/90 hover:border-foreground/40")}
            style={{ left: a.mid.x, top: a.mid.y + (shifts.get(a.id) ?? 0) * k, transform: `translate(-50%, -50%) scale(${k})`, transformOrigin: "center" }}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => { e.stopPropagation(); p.onSelect(on ? null : a.id) }}
            title={`${p.labelOf(a.link)}: ${text}`}
            data-testid="link-label"
            data-link={a.id}
          >
            <TriggerGlyph on={a.link.on} className="h-3 w-3 flex-shrink-0 text-muted-foreground" />
            <span className="truncate">{text}</span>
          </button>
        )
      })}
      {p.dangling.map((d) => (
        <span key={d.id} className="absolute rounded bg-[#e5484d] px-1 text-meta text-white" style={{ left: d.box.x, top: d.box.y + d.box.h + 4 * k, transform: `scale(${k})`, transformOrigin: "left top" }}>{d.label}</span>
      ))}
      {p.pick ? (
        <>
          {p.pick.boards.map((b) => (
            <button
              key={b.id}
              type="button"
              className="pointer-events-auto absolute cursor-crosshair rounded-sm bg-[#0a4dff]/[0.06] outline outline-2 outline-[#0a4dff]/50 hover:bg-[#0a4dff]/[0.16] dark:outline-[#7b95ff]/60"
              style={{ left: b.box.x, top: b.box.y, width: b.box.w, height: b.box.h }}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => { e.stopPropagation(); p.pick!.onPick(b.id) }}
              aria-label={b.name}
              title={b.name}
              data-testid="link-pick-board"
              data-board={b.id}
            />
          ))}
        </>
      ) : null}
    </div>
  )
}
