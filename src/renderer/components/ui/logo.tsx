import * as React from "react"
import { cn } from "../../lib/utils"
import mask1 from "../../assets/golem/gora-mask-16.png"
import mask2 from "../../assets/golem/gora-mask-16@2x.png"
import mask3 from "../../assets/golem/gora-mask-16@3x.png"

interface LogoProps {
  className?: string
  /** Color of the mark. Defaults to currentColor so it adapts to the theme. */
  fill?: string
  style?: React.CSSProperties
  /** Whole-number scale of the 16px silhouette: size the box at 16, 32 or 48px to match. */
  scale?: 1 | 2 | 3
}

/**
 * The Gora golem as a flat silhouette (16px pixel art). Rendered as a CSS mask of the logo image so the mark
 * takes on `fill` (or currentColor) — preserving theme adaptivity and the
 * white-on-colored-background usages across the app.
 */
export function Logo({ fill = "currentColor", className, style, scale = 1 }: LogoProps) {
  const logoUrl = scale === 3 ? mask3 : scale === 2 ? mask2 : mask1
  return (
    <span
      role="img"
      aria-label="Gora"
      className={cn("inline-block w-full h-full", className)}
      style={{
        backgroundColor: fill,
        WebkitMaskImage: `url(${logoUrl})`,
        maskImage: `url(${logoUrl})`,
        WebkitMaskRepeat: "no-repeat",
        maskRepeat: "no-repeat",
        WebkitMaskPosition: "center",
        maskPosition: "center",
        WebkitMaskSize: "contain",
        maskSize: "contain",
        imageRendering: "pixelated",
        ...style,
      }}
    />
  )
}
