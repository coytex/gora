import { useEffect, useRef } from "react"
import "./hub-binary-background.css"

const FRAME_INTERVAL = 50
const MAX_GLYPHS = 2000
const clamp = (value: number) => Math.min(1, Math.max(0, value))

/** Decorative only: the parent keeps pointer ownership and no content is read. */
export function mountHubBinaryBackground(canvas: HTMLCanvasElement): () => void {
  const parent = canvas.parentElement
  const context = canvas.getContext("2d", { alpha: true })
  if (!parent || !context) return () => {}

  const motion = window.matchMedia("(prefers-reduced-motion: reduce)")
  let width = 0, height = 0, frame = 0, lastDraw = -Infinity, disposed = false
  let inView = true, color = "", phase = 0
  let pointer: { x: number; y: number } | null = null
  let glyphs: { x: number; y: number; bit: string; offset: number }[] = []

  const visible = () => !disposed && inView && document.visibilityState !== "hidden" && width > 0 && height > 0
  const draw = (time: number) => {
    context.clearRect(0, 0, width, height)
    context.fillStyle = color
    context.font = "9px ui-monospace, SFMono-Regular, Menlo, monospace"
    context.textBaseline = "middle"
    const quietWidth = Math.min(320, width * .36)
    const quietHeight = Math.min(260, height * .4)
    for (const glyph of glyphs) {
      let x = glyph.x * width
      let y = glyph.y * height
      // Gently curved rows rather than falling columns or flashing characters.
      y += Math.sin(glyph.x * 7 + glyph.y * 3 + time * .16) * Math.min(25, height * .05)
      x += Math.sin(glyph.y * 6 + time * .1) * 7
      if (pointer && !motion.matches) {
        const distance = Math.hypot(x - pointer.x, y - pointer.y)
        const influence = clamp(1 - distance / 150)
        y += Math.sin(distance * .025 - time * .6) * influence * 7
      }
      const center = clamp((Math.hypot((x - width / 2) / quietWidth, (y - height * .5) / quietHeight) - .85) / .85)
      const edge = clamp(Math.min(x, width - x, y, height - y) / 36)
      const alpha = (.036 + .026 * (.5 + .5 * Math.sin(glyph.offset + time * .12))) * center * edge
      if (alpha < .003) continue
      context.globalAlpha = alpha
      context.fillText(glyph.bit, x, y)
    }
    context.globalAlpha = 1
  }

  const tick = (now: number) => {
    frame = 0
    if (!visible() || motion.matches) return
    if (now - lastDraw >= FRAME_INTERVAL) {
      phase = now / 1000
      draw(phase)
      lastDraw = now
    }
    frame = requestAnimationFrame(tick)
  }
  const refresh = () => {
    if (frame) cancelAnimationFrame(frame)
    frame = 0
    lastDraw = -Infinity
    if (!visible()) return
    if (motion.matches) draw(0)
    else frame = requestAnimationFrame(tick)
  }
  const resize = () => {
    width = parent.clientWidth
    height = parent.clientHeight
    const ratio = Math.min(window.devicePixelRatio || 1, 1.5)
    canvas.width = Math.round(width * ratio)
    canvas.height = Math.round(height * ratio)
    context.setTransform(ratio, 0, 0, ratio, 0, 0)
    const columns = Math.min(100, Math.max(2, Math.ceil(width / 18)))
    const rows = Math.min(Math.floor(MAX_GLYPHS / columns), Math.max(2, Math.ceil(height / 18)))
    glyphs = []
    for (let row = 0; row < rows; row++) {
      for (let column = 0; column < columns; column++) {
        const seed = (Math.imul(row + 1, 73856093) ^ Math.imul(column + 1, 19349663)) >>> 0
        glyphs.push({ x: column / (columns - 1), y: row / (rows - 1), bit: seed & 1 ? "1" : "0", offset: seed % 100 })
      }
    }
    color = getComputedStyle(canvas).color
    refresh()
  }
  const onPointerMove = (event: PointerEvent) => {
    if (motion.matches || !visible()) return
    const bounds = parent.getBoundingClientRect()
    pointer = { x: event.clientX - bounds.left, y: event.clientY - bounds.top }
  }
  const onPointerLeave = () => { pointer = null }
  const onThemeChange = () => {
    color = getComputedStyle(canvas).color
    if (visible()) draw(motion.matches ? 0 : phase)
  }
  const resizeObserver = new ResizeObserver(resize)
  const intersectionObserver = new IntersectionObserver(entries => {
    inView = entries[0]?.isIntersecting ?? false
    refresh()
  })
  const themeObserver = new MutationObserver(onThemeChange)
  resizeObserver.observe(parent)
  intersectionObserver.observe(parent)
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "style"] })
  document.addEventListener("visibilitychange", refresh)
  motion.addEventListener("change", refresh)
  parent.addEventListener("pointermove", onPointerMove, { passive: true })
  parent.addEventListener("pointerleave", onPointerLeave, { passive: true })
  resize()

  return () => {
    disposed = true
    if (frame) cancelAnimationFrame(frame)
    resizeObserver.disconnect()
    intersectionObserver.disconnect()
    themeObserver.disconnect()
    document.removeEventListener("visibilitychange", refresh)
    motion.removeEventListener("change", refresh)
    parent.removeEventListener("pointermove", onPointerMove)
    parent.removeEventListener("pointerleave", onPointerLeave)
    context.clearRect(0, 0, width, height)
  }
}

export function HubBinaryBackground() {
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => canvas.current ? mountHubBinaryBackground(canvas.current) : undefined, [])
  return <canvas ref={canvas} className="hub-binary-background" aria-hidden="true" />
}
