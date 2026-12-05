"use client"

import { cn } from "../../../lib/utils"
import { useEffect, useRef, type RefObject } from "react"
import { BINARY_PRESETS, columnFactor, createBinaryField, glyphAlpha, glyphBudget, SWIRL_SECONDS, type BinaryIntensity } from "./chat-backdrop-binary"
import { coverRect, mixRgb, RIPPLE_EVENT, tokenRgb } from "./chat-backdrop-env"
import { canAnimate } from "./chat-backdrop-field"
import { createGlyphRenderer, type GlyphRenderer } from "./chat-backdrop-glyphs"
import { backdropFrameInterval, createFrameScheduler } from "./chat-backdrop-scheduler"

/** The keyboard focus is inside a terminal (xterm keeps its hidden textarea in `.xterm`). */
const isInTerminal = (node: EventTarget | null): boolean =>
  typeof (node as Element | null)?.closest === "function" && (node as Element).closest(".xterm") !== null

/** «Ярко» digit opacity (the brightest level); the other levels are in BINARY_PRESETS. */
export const BINARY_BASE_ALPHA = BINARY_PRESETS.bright.baseAlpha
export const BINARY_BOOST_ALPHA = BINARY_PRESETS.bright.boostAlpha
/** Most digits on screen, whatever the window size (the sim costs ~0.35 µs per digit per frame). */
export const MAX_DIGITS = 2600

/**
 * «Двоичный код»: 0s and 1s streaming along swirling currents that slowly
 * merge (see chat-backdrop-binary.ts). WebGL2 instanced quads from a glyph
 * atlas, or a 2D canvas when WebGL2 is missing.
 *
 * It moves only while something happens: for 20 s after the cursor moved over
 * the chat or a message was sent, and while the agent answers (on the levels
 * that react to it). Then it stops completely and the last frame stays. It
 * never runs in a chat tab that is not shown (`active`), while the window is
 * hidden or not focused, while the keyboard focus is in a terminal, off-screen,
 * on battery or with reduced motion. «Тихо» moves slowly (8 fps). Frames are
 * paced by chat-backdrop-scheduler.ts (a timer plus one animation frame each).
 */
export function BinaryBackdropCanvas({ target, streaming, seed, intensity = "quiet", active = true, fill = false }: { target: RefObject<HTMLElement | null>; streaming: boolean; seed: number; intensity?: BinaryIntensity; active?: boolean; fill?: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const streamingRef = useRef(streaming)
  const activeRef = useRef(active)
  const wake = useRef<() => void>(() => {})
  streamingRef.current = streaming
  activeRef.current = active
  useEffect(() => { wake.current() }, [streaming, active])

  useEffect(() => {
    const canvas = canvasRef.current
    const host = canvas?.parentElement
    if (!canvas || !host) return
    const tuning = BINARY_PRESETS[intensity]
    const still = tuning.frameMs === null
    const reactsToReplies = tuning.streaming !== 1
    const renderer: GlyphRenderer | null = createGlyphRenderer(canvas)
    canvas.dataset.renderer = renderer?.kind ?? "none"
    canvas.dataset.intensity = intensity
    renderer?.setGlyphScale(tuning.glyphScale)
    const flags = { visible: !document.hidden, onScreen: true, reducedMotion: false, onBattery: false }
    const reduced = typeof window.matchMedia === "function" ? window.matchMedia("(prefers-reduced-motion: reduce)") : null
    flags.reducedMotion = Boolean(reduced?.matches)
    // backgroundThrottling is off for this window, so `visibilitychange` does not fire when
    // another app covers it: the main process reports focus instead (window:focus-change)
    let windowFocused = true
    let terminalFocused = isInTerminal(document.activeElement)
    const live = () => !still && canAnimate(flags)
    canvas.dataset.motion = live() ? "live" : "static"

    let width = 0, height = 0, dpr = 1
    let column: { left: number; right: number } | null = null
    const field = createBinaryField(seed, 1, 1, 0, tuning)
    let data = new Float32Array(0)
    let time = 0, speed = tuning.flow, lastInput = performance.now()
    const pointer = { x: 0, y: 0, inside: false }
    const cursor = { x: 0, y: 0, strength: 0 }
    let swirls: Array<{ x: number; y: number; age: number }> = []

    const paintColor = () => {
      const foreground = tokenRgb(host, "hsl(var(--foreground))")
      renderer?.setColor(tuning.accentShare > 0 ? mixRgb(foreground, tokenRgb(host, "hsl(var(--primary))"), tuning.accentShare) : foreground)
    }
    paintColor()

    const inputs = () => ({ time, cursor: cursor.strength > 0.01 ? cursor : null, swirls, speed })
    const draw = () => {
      if (!renderer || !width || !height) return
      const n = Math.min(field.count, renderer.capacity)
      for (let i = 0, k = 0; i < n; i += 1, k += 4) {
        const x = field.x[i]!
        data[k] = x; data[k + 1] = field.y[i]!; data[k + 2] = field.glyph[i]!
        data[k + 3] = glyphAlpha(field.speed[i]! / tuning.flow, field.age[i]!, field.life[i]!, tuning.baseAlpha, tuning.boostAlpha) * columnFactor(x, column, tuning.columnInside)
      }
      renderer.draw(data, n)
    }

    const frame = (_now: number, dt: number) => {
      const targetSpeed = tuning.flow * (streamingRef.current ? tuning.streaming : 1)
      speed += (targetSpeed - speed) * Math.min(1, dt * 2)
      const strength = pointer.inside ? 1 : 0
      // The cursor's vortex eases in and follows slowly (smoothly on «Тихо»)
      const ease = Math.min(1, dt * tuning.cursorEase)
      cursor.strength += (strength - cursor.strength) * ease
      if (pointer.inside) { cursor.x += (pointer.x - cursor.x) * ease; cursor.y += (pointer.y - cursor.y) * ease }
      swirls = swirls.map((s) => ({ ...s, age: s.age + dt })).filter((s) => s.age < SWIRL_SECONDS)
      time += dt * speed
      field.step(dt, inputs())
      draw()
    }
    const scheduler = createFrameScheduler({
      interval: (now) => live()
        ? backdropFrameInterval({
            now, lastInput, streaming: reactsToReplies && streamingRef.current, swirling: swirls.length > 0,
            frameMs: tuning.frameMs, active: activeRef.current, windowFocused, terminalFocused,
          })
        : null,
      frame,
    })
    // Starts the loop if it may run now; otherwise nothing stays pending
    const schedule = () => scheduler.sync()
    wake.current = schedule
    const refresh = () => {
      canvas.dataset.motion = live() ? "live" : "static"
      schedule()
      if (!live()) draw()
    }

    let observed: HTMLElement | null = null
    const resize = () => {
      const box = target.current
      if (box && box !== observed) {
        if (observed) resizeObserver?.unobserve(observed)
        observed = box
        resizeObserver?.observe(box)
      }
      const rect = coverRect(box, host, fill)
      width = rect.width; height = rect.height
      canvas.style.top = `${rect.top}px`; canvas.style.left = `${rect.left}px`
      canvas.style.width = `${width}px`; canvas.style.height = `${height}px`
      dpr = Math.min(2, window.devicePixelRatio || 1)
      canvas.width = Math.max(1, Math.round(width * dpr)); canvas.height = Math.max(1, Math.round(height * dpr))
      // The message column (the scroller's first child, when narrower than the scroller)
      const content = box?.firstElementChild as HTMLElement | null
      column = null
      if (box && content) {
        const outer = canvas.getBoundingClientRect(), inner = content.getBoundingClientRect()
        if (inner.width > 0) column = { left: inner.left - outer.left, right: inner.right - outer.left }
      }
      const count = renderer ? glyphBudget(width, height, Math.min(renderer.capacity, MAX_DIGITS), tuning.spacing) : 0
      field.resize(width, height, count)
      if (data.length < count * 4) data = new Float32Array(count * 4)
      renderer?.resize(width, height, dpr)
      draw()
    }
    const resizeObserver = typeof ResizeObserver !== "undefined" ? new ResizeObserver(resize) : null
    resizeObserver?.observe(host)
    resize()
    const onScreen = typeof IntersectionObserver !== "undefined"
      ? new IntersectionObserver(([entry]) => { flags.onScreen = Boolean(entry?.isIntersecting); refresh() })
      : null
    onScreen?.observe(host)

    const onMove = (event: PointerEvent) => {
      if (!live()) return
      const rect = canvas.getBoundingClientRect()
      pointer.x = event.clientX - rect.left; pointer.y = event.clientY - rect.top
      pointer.inside = pointer.x >= 0 && pointer.y >= 0 && pointer.x <= rect.width && pointer.y <= rect.height
      if (pointer.inside && cursor.strength < 0.01) { cursor.x = pointer.x; cursor.y = pointer.y }
      lastInput = performance.now()
      schedule()
    }
    const onLeave = () => { pointer.inside = false }
    const onSwirl = () => {
      if (!live() || !width || tuning.swirl <= 0) return
      swirls = [...swirls.slice(-2), { x: width / 2, y: height + 20, age: 0 }]
      lastInput = performance.now()
      schedule()
    }
    const onVisibility = () => { flags.visible = !document.hidden; refresh() }
    const offWindowFocus = window.desktopApi?.onFocusChange?.((isFocused) => { windowFocused = isFocused; schedule() })
    const onFocusIn = (event: FocusEvent) => { terminalFocused = isInTerminal(event.target); schedule() }
    const onFocusOut = (event: FocusEvent) => { if (!event.relatedTarget) { terminalFocused = false; schedule() } }
    const onMotion = () => { flags.reducedMotion = Boolean(reduced?.matches); refresh() }
    const themeObserver = new MutationObserver(() => { paintColor(); draw() })
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "style", "data-theme"] })

    host.addEventListener("pointermove", onMove)
    host.addEventListener("pointerleave", onLeave)
    window.addEventListener(RIPPLE_EVENT, onSwirl)
    document.addEventListener("visibilitychange", onVisibility)
    document.addEventListener("focusin", onFocusIn)
    document.addEventListener("focusout", onFocusOut)
    reduced?.addEventListener?.("change", onMotion)

    let battery: (EventTarget & { charging: boolean }) | null = null
    const onCharging = () => { flags.onBattery = battery ? !battery.charging : false; refresh() }
    const getBattery = (navigator as Navigator & { getBattery?: () => Promise<EventTarget & { charging: boolean }> }).getBattery
    let disposed = false
    getBattery?.call(navigator).then((b) => {
      if (disposed) return
      battery = b; onCharging(); b.addEventListener("chargingchange", onCharging)
    }).catch(() => {})

    schedule()

    return () => {
      disposed = true
      wake.current = () => {}
      scheduler.stop()
      offWindowFocus?.()
      resizeObserver?.disconnect(); onScreen?.disconnect(); themeObserver.disconnect()
      host.removeEventListener("pointermove", onMove)
      host.removeEventListener("pointerleave", onLeave)
      window.removeEventListener(RIPPLE_EVENT, onSwirl)
      document.removeEventListener("visibilitychange", onVisibility)
      document.removeEventListener("focusin", onFocusIn)
      document.removeEventListener("focusout", onFocusOut)
      reduced?.removeEventListener?.("change", onMotion)
      battery?.removeEventListener("chargingchange", onCharging)
      renderer?.dispose()
    }
  }, [seed, target, intensity, fill])

  return (
    <canvas
      ref={canvasRef}
      aria-hidden
      data-chat-backdrop="binary"
      className={cn("pointer-events-none absolute left-0 top-0 h-0 w-0 select-none", fill && "-z-10")}
    />
  )
}
