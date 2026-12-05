import type { CSSProperties } from "react"
import { cn } from "../../lib/utils"
import "./golem-anim.css"

/**
 * Gora, the stone golem: 48x48 pixel art. It is only ever drawn at whole multiples of its native size
 * (16px sprite x1/x2/x3, 48px poses x1/x2/x3) and with `image-rendering: pixelated`, so the pixels stay square.
 */
const files = import.meta.glob("../../assets/golem/**/*.png", { eager: true, query: "?url", import: "default" }) as Record<string, string>
const url = (path: string): string => files[`../../assets/golem/${path}.png`] ?? ""

export type GolemPose = "idle" | "working" | "question" | "handoff" | "done" | "undo"

/** The asset for a whole-number scale (1..3) of a full pose. */
export function golemSrc(pose: GolemPose, scale: 1 | 2 | 3): string {
  return url(`state/${pose}${scale === 1 ? "" : `@${scale}x`}`)
}

/**
 * The small mark is always the sprite on its blue tile, never bare: bare, the dark outline vanishes on a dark surface and
 * only the stripes are left. 16/32 px are the 16px tile at x1/x2 (full bleed, corner pixels cut); 24/48/72 px are
 * the sprite at x1/x2/x3 on a 24px tile with a margin. Sizes snap down to the nearest of 16, 24, 32, 48, 72.
 */
const TILES: ReadonlyArray<readonly [number, string]> = [
  [16, "gora-tile-16"], [24, "gora-avatar-24-square"], [32, "gora-tile-16@2x"], [48, "gora-avatar-24-square@2x"], [72, "gora-avatar-24-square@3x"],
]
export function tileFor(px: number): { shown: number; src: string } {
  let hit = TILES[0]!
  for (const t of TILES) if (px >= t[0]) hit = t
  return { shown: hit[0], src: url(hit[1]) }
}

export const PIXELATED: CSSProperties = { imageRendering: "pixelated" }

/**
 * The coloured golem. Without a pose: the blue-tiled sprite (size 16, 24, 32, 48 or 72). With a pose: the 48px figure (48, 96 or
 * 144) with no background; on a dark surface it gets a one-pixel light rim because its dark outline and flag pole would disappear.
 */
export function Golem({ pose, size, className }: { pose?: GolemPose; size?: number; className?: string }) {
  let shown: number
  let src: string
  if (pose) {
    const scale = Math.min(3, Math.max(1, Math.round((size ?? 48) / 48))) as 1 | 2 | 3
    shown = 48 * scale
    src = golemSrc(pose, scale)
  } else {
    const t = tileFor(size ?? 16)
    shown = t.shown
    src = t.src
  }
  return (
    <img
      src={src}
      alt=""
      aria-hidden="true"
      draggable={false}
      width={shown}
      height={shown}
      className={cn(
        "inline-block shrink-0 select-none",
        !pose && shown >= 24 && shown !== 32 && "rounded-[3px]",
        className,
      )}
      style={{ ...PIXELATED, width: shown, height: shown, ...(pose ? ({ "--golem-scale": shown / 48 } as CSSProperties) : null) }}
      data-rim={pose ? "" : undefined}
      data-golem={pose ?? "tile"}
    />
  )
}

/** The main agent's avatar in places that take an icon component (chat lists, headers, the agent menu). */
export function GoraAvatar({ className, size }: { className?: string; size?: number | string }) {
  const px = typeof size === "number" ? size : 16
  return <Golem size={px >= 32 ? 32 : px >= 24 ? 24 : 16} className={className} />
}
GoraAvatar.displayName = "GoraAvatar"

const sheets = import.meta.glob("../../assets/golem/anim/*.png", { eager: true, query: "?url", import: "default" }) as Record<string, string>

export type GolemAnimKind = "idle" | "working" | "head" | "head-working"

/**
 * The animated golem, drawn from a sprite sheet by CSS keyframes alone (no JS timers, no state, no re-renders): `idle`/`working`
 * are the 48px figure, `head`/`head-working` the 16px head (blink; forehead stripes lighting up). Whole-number scales only; no
 * background; `still` or prefers-reduced-motion shows the first frame.
 */
export function GolemAnim({ kind, scale = 1, still, rim = true, className }: { kind: GolemAnimKind; scale?: 1 | 2 | 3; still?: boolean; /** Light rim on dark themes (off on the blue tile) */ rim?: boolean; className?: string }) {
  const src = sheets[`../../assets/golem/anim/${kind}@${scale}x.png`] ?? ""
  return (
    <span
      aria-hidden="true"
      className={cn("golem-anim select-none", className)}
      data-golem-anim={kind}
      data-kind={kind}
      data-motion={still ? "off" : "on"}
      data-rim={rim ? "" : undefined}
      style={{ "--golem-scale": scale, backgroundImage: `url("${src}")` } as CSSProperties}
    />
  )
}

/** The app-icon tile: the approved app icon (light rounded tile, golem bust holding a stone), drawn at x1/x2/x3 of its 32px grid. */
export function GolemTile({ size = 32, className }: { size?: 24 | 32 | 40; className?: string }) {
  return (
    <span className={cn("golem-tile", className)} style={{ "--tile": `${size}px` } as CSSProperties} data-golem="plate">
      <img src={url("gora-c3-tile")} srcSet={`${url("gora-c3-tile@2x")} 2x, ${url("gora-c3-tile@3x")} 3x`} alt="" aria-hidden="true" draggable={false} style={PIXELATED} />
    </span>
  )
}
