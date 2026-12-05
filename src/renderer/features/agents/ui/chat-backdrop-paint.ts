import { contourLevels, contourSegments, dotPositions, fieldAt, LENS_RADIUS, sampleGrid, type FieldState } from "./chat-backdrop-field"

const CELL = 16
const DOT_SPACING = 22
const LEVELS = contourLevels()
/** Line and dot opacity: quiet enough that text contrast does not change. */
export const BASE_ALPHA = 0.07
const LENS_ALPHA = 0.16

/** Paints one frame of the pattern in CSS px (the caller sets the device-pixel transform). */
export function paintBackdrop(
  ctx: CanvasRenderingContext2D,
  mode: "relief" | "dots",
  width: number,
  height: number,
  state: FieldState,
  noise: (x: number, y: number) => number,
  rgb: readonly [number, number, number],
): void {
  ctx.clearRect(0, 0, width, height)
  const rgba = (alpha: number) => `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${alpha})`
  const lens = state.lens
  const paint = (alpha: number) => {
    if (!lens) return rgba(alpha)
    const gradient = ctx.createRadialGradient(lens.x, lens.y, 0, lens.x, lens.y, LENS_RADIUS * 1.6)
    gradient.addColorStop(0, rgba(alpha + (LENS_ALPHA - BASE_ALPHA) * lens.strength))
    gradient.addColorStop(1, rgba(alpha))
    return gradient
  }
  if (mode === "relief") {
    const segments = contourSegments(sampleGrid(width, height, CELL, (x, y) => fieldAt(noise, x, y, state)), LEVELS)
    ctx.lineWidth = 1
    ctx.strokeStyle = paint(BASE_ALPHA)
    ctx.beginPath()
    for (let i = 0; i < segments.length; i += 4) {
      ctx.moveTo(segments[i]!, segments[i + 1]!)
      ctx.lineTo(segments[i + 2]!, segments[i + 3]!)
    }
    ctx.stroke()
  } else {
    const dots = dotPositions(width, height, DOT_SPACING, state)
    ctx.fillStyle = paint(BASE_ALPHA * 2.6)
    ctx.beginPath()
    for (let i = 0; i < dots.length; i += 2) {
      ctx.moveTo(dots[i]! + 1.1, dots[i + 1]!)
      ctx.arc(dots[i]!, dots[i + 1]!, 1.1, 0, Math.PI * 2)
    }
    ctx.fill()
  }
}
