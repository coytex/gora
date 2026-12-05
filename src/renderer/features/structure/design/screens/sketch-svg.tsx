import { useMemo } from "react"
import { sketchOf, SKETCH_H, SKETCH_W, type SketchRole, type SketchShape } from "../../../../../shared/design-sketch"
import { PinMarker } from "../../canvas/pins"
import type { ScreensViewRegion } from "../../../../../shared/design-screens-view"

const ROLE: Record<SketchRole, { fill: string; opacity: number; stroke?: boolean }> = {
  frame: { fill: "none", opacity: 0.38, stroke: true },
  fill: { fill: "currentColor", opacity: 0.2 },
  soft: { fill: "currentColor", opacity: 0.07 },
  line: { fill: "currentColor", opacity: 0.32 },
  accent: { fill: "#0034FF", opacity: 0.85 },
}

function Shape({ s, active }: { s: SketchShape; active: boolean }) {
  const look = ROLE[s.role]
  return (
    <rect
      x={s.x} y={s.y} width={s.w} height={s.h} rx={s.r}
      fill={active && s.role === "frame" ? "#0034FF" : look.fill}
      fillOpacity={active && s.role === "frame" ? 0.08 : undefined}
      opacity={look.stroke ? undefined : look.opacity}
      stroke={look.stroke ? (active ? "#0034FF" : "currentColor") : undefined}
      strokeOpacity={look.stroke ? (active ? 1 : look.opacity) : undefined}
      strokeWidth={look.stroke ? (active ? 1.4 : 1) : undefined}
      vectorEffect={look.stroke ? "non-scaling-stroke" : undefined}
    />
  )
}

export interface SketchPin { n: number; id: string; region: string | null }

/**
 * The sketch of a screen drawn from its blocks (src/shared/design-sketch.ts): a low-fi wireframe in the card's text colour with
 * the one accent blue. `pins` are the numbered markers of the screen's actions, set over the block each belongs to; the pin
 * and the block that are `active` light up. With a real snapshot (`image`) the picture is shown instead of the drawing.
 */
export function SketchSvg({ regions, image, pins, activePin, onPickPin, fit = "height", className }: { regions: readonly ScreensViewRegion[]; image?: string; pins?: readonly SketchPin[]; activePin?: string | null; onPickPin?: (id: string) => void; fit?: "height" | "width"; className?: string }) {
  const sketch = useMemo(() => sketchOf({ regions }), [regions])
  const activeRegion = pins?.find((p) => p.id === activePin)?.region ?? null
  const place = useMemo(() => new Map(sketch.regions.map((r) => [r.id, r])), [sketch])
  // pins of one block stand side by side on its top edge
  const slots = new Map<string, number>()
  return (
    <div className={`text-foreground ${className ?? ""}`} data-testid="design-sketch" data-image={image ? "true" : undefined}>
    {/* the sheet keeps the sketch's proportions, so a pin placed by percent lands on its block */}
    <div className="relative mx-auto" style={{ aspectRatio: `${SKETCH_W} / ${SKETCH_H}`, ...(fit === "height" ? { height: "100%", maxWidth: "100%" } : { width: "100%" }) }}>
      {image ? (
        <img src={image} alt="" className="block h-full w-full rounded-sm object-cover object-top" draggable={false} />
      ) : (
        <svg viewBox={`0 0 ${SKETCH_W} ${SKETCH_H}`} className="block h-full w-full" preserveAspectRatio="xMidYMid meet" aria-hidden="true">
          {sketch.shapes.map((s, i) => <Shape key={i} s={s} active={!!s.region && s.region === activeRegion && s.role === "frame"} />)}
        </svg>
      )}
      {pins?.map((pin) => {
        const box = pin.region ? place.get(pin.region) : undefined
        if (!box) return null
        const slot = slots.get(pin.region!) ?? 0
        slots.set(pin.region!, slot + 1)
        const left = ((box.x + 2) / SKETCH_W) * 100
        const top = ((box.y + 2) / SKETCH_H) * 100
        const marker = <PinMarker n={pin.n} active={pin.id === activePin} />
        return (
          <span key={pin.id} className="absolute -translate-y-1/2" style={{ left: `calc(${left}% + ${slot * 18}px)`, top: `${top}%` }} data-pin-for={pin.id}>
            {onPickPin ? <button type="button" aria-label={String(pin.n)} onClick={() => onPickPin(pin.id)} className="rounded-full">{marker}</button> : marker}
          </span>
        )
      })}
    </div>
    </div>
  )
}
