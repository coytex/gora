"use client"

import { cn } from "../../../lib/utils"
import { useAtomValue } from "jotai"
import { useEffect, useRef, type RefObject } from "react"
import { usePhoneShell } from "../../mobile-shell/viewport"
import { chatBackdropAtom, chatBackdropIntensityAtom } from "../../../lib/atoms"
import { canAnimate, createNoise, frameDue, RIPPLE_SECONDS, type FieldState, type Ripple } from "./chat-backdrop-field"
import { paintBackdrop } from "./chat-backdrop-paint"
import { BinaryBackdropCanvas } from "./chat-backdrop-binary-view"
import { coverRect, RIPPLE_EVENT, tokenRgb } from "./chat-backdrop-env"

const foregroundRgb = (host: HTMLElement) => tokenRgb(host, "hsl(var(--foreground))")

const DRIFT_PER_SECOND = 0.012

/** One gentle ripple from the composer in every chat on screen: call after a message is sent. */
export function rippleChatBackdrop(): void {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(RIPPLE_EVENT))
}

/**
 * The pattern behind a chat's messages: «Двоичный код» (0s and 1s along
 * swirling currents, see chat-backdrop-binary-view.tsx), «Рельеф» (contour
 * lines of a seeded relief, Gora is «гора») or «Точки». Relief and dots: It bends and brightens a little under
 * the cursor, drifts very slowly while the agent answers and sends one ripple
 * from the composer when a message goes out. One canvas, at most ~30 fps and
 * only while something moves; static with reduced motion, on battery, or
 * when the window or the chat is not on screen.
 *
 * It covers `target` (the messages scroller; positioned and later in the DOM,
 * so the messages paint over it) or, with `fill`, the whole parent, so the
 * pattern also runs behind the composer and nothing paints an opaque band over it. Render it as an earlier sibling of
 * the target inside the target's offset parent. Absolute, no pointer events,
 * so the layout never shifts.
 */
export function ChatBackdrop({ target, streaming = false, seed = 7, active = true, fill = false }: { target: RefObject<HTMLElement | null>; streaming?: boolean; seed?: number; /** False for a chat tab that is kept mounted but not shown: «Двоичный код» does not run there. */ active?: boolean; /** Cover the whole parent (behind the composer too) instead of only `target`; `target` still gives the message column. */ fill?: boolean }) {
  const phone = usePhoneShell()
  const mode = useAtomValue(chatBackdropAtom)
  const intensity = useAtomValue(chatBackdropIntensityAtom)
  if (mode === "none" || phone) return null
  if (mode === "binary") return <BinaryBackdropCanvas key={`${mode}:${intensity}`} target={target} streaming={streaming} seed={seed} intensity={intensity} active={active} fill={fill} />
  return <BackdropCanvas key={mode} mode={mode} target={target} streaming={streaming} seed={seed} fill={fill} />
}

function BackdropCanvas({ mode, target, streaming, seed, fill }: { mode: "relief" | "dots"; target: RefObject<HTMLElement | null>; streaming: boolean; seed: number; fill: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const streamingRef = useRef(streaming)
  const wake = useRef<() => void>(() => {})
  streamingRef.current = streaming
  useEffect(() => { wake.current() }, [streaming])

  useEffect(() => {
    const canvas = canvasRef.current
    const host = canvas?.parentElement
    if (!canvas || !host) return
    const ctx = canvas.getContext("2d")
    const noise = createNoise(seed)
    const flags = { visible: !document.hidden, onScreen: true, reducedMotion: false, onBattery: false }
    const reduced = typeof window.matchMedia === "function" ? window.matchMedia("(prefers-reduced-motion: reduce)") : null
    flags.reducedMotion = Boolean(reduced?.matches)
    canvas.dataset.motion = canAnimate(flags) ? "live" : "static"

    let width = 0, height = 0, rgb = foregroundRgb(host)
    let raf = 0, last = 0, previous = 0
    const pointer = { x: 0, y: 0, inside: false }
    const state: { drift: number; lens: { x: number; y: number; strength: number }; ripples: Ripple[] } = {
      drift: 0, lens: { x: 0, y: 0, strength: 0 }, ripples: [],
    }

    const fieldState = (): FieldState => ({ drift: state.drift, lens: state.lens.strength > 0.01 ? state.lens : null, ripples: state.ripples })

    const draw = () => {
      if (!ctx || !width || !height) return
      const dpr = Math.min(2, window.devicePixelRatio || 1)
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      paintBackdrop(ctx, mode, width, height, fieldState(), noise, rgb)
    }

    // One step of the motion; true while something still moves.
    const step = (dt: number) => {
      const live = canAnimate(flags)
      let moving = false
      const target = live && pointer.inside ? 1 : 0
      const lens = state.lens
      if (target > 0) {
        const dx = pointer.x - lens.x, dy = pointer.y - lens.y
        if (lens.strength < 0.01) { lens.x = pointer.x; lens.y = pointer.y }
        else { lens.x += dx * 0.35; lens.y += dy * 0.35 }
        if (Math.abs(dx) + Math.abs(dy) > 0.5) moving = true
      }
      const next = lens.strength + (target - lens.strength) * Math.min(1, dt * 6)
      lens.strength = Math.abs(next - target) < 0.01 ? target : next
      if (lens.strength !== target) moving = true
      if (live) {
        state.ripples = state.ripples.map((r) => ({ ...r, age: r.age + dt })).filter((r) => r.age < RIPPLE_SECONDS)
        if (state.ripples.length) moving = true
        if (streamingRef.current && mode === "relief") { state.drift += dt * DRIFT_PER_SECOND; moving = true }
      } else state.ripples = []
      return moving
    }

    const tick = (now: number) => {
      raf = 0
      if (!frameDue(now, last)) { raf = requestAnimationFrame(tick); return }
      const dt = previous ? Math.min(0.1, (now - previous) / 1000) : 1 / 30
      previous = now; last = now
      const moving = step(dt)
      draw()
      if (moving && flags.visible && flags.onScreen) raf = requestAnimationFrame(tick)
      else previous = 0
    }
    const schedule = () => { if (!raf && flags.visible && flags.onScreen) raf = requestAnimationFrame(tick) }
    wake.current = schedule
    const refresh = () => {
      canvas.dataset.motion = canAnimate(flags) ? "live" : "static"
      schedule()
    }

    // Cover the target's box (it may be re-created when the chat changes, so look it up each time)
    let observed: HTMLElement | null = null
    const resize = () => {
      const box = target.current
      if (box && box !== observed) {
        if (observed) resizeObserver?.unobserve(observed)
        observed = box
        resizeObserver?.observe(box)
      }
      const rect = coverRect(box, host, fill), nextWidth = rect.width, nextHeight = rect.height
      canvas.style.top = `${rect.top}px`; canvas.style.left = `${rect.left}px`
      canvas.style.width = `${nextWidth}px`; canvas.style.height = `${nextHeight}px`
      width = nextWidth; height = nextHeight
      const dpr = Math.min(2, window.devicePixelRatio || 1)
      canvas.width = Math.max(1, Math.round(width * dpr)); canvas.height = Math.max(1, Math.round(height * dpr))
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
      if (!canAnimate(flags)) return
      const rect = canvas.getBoundingClientRect()
      pointer.x = event.clientX - rect.left; pointer.y = event.clientY - rect.top
      pointer.inside = pointer.x >= 0 && pointer.y >= 0 && pointer.x <= rect.width && pointer.y <= rect.height
      schedule()
    }
    const onLeave = () => { pointer.inside = false; schedule() }
    const onRipple = () => {
      if (!canAnimate(flags) || !width) return
      // From the composer: just below the bottom edge of the messages
      state.ripples = [...state.ripples.slice(-2), { x: width / 2, y: height + 24, age: 0 }]
      schedule()
    }
    const onVisibility = () => { flags.visible = !document.hidden; refresh() }
    const onMotion = () => { flags.reducedMotion = Boolean(reduced?.matches); refresh() }
    // Theme switches change the tokens on <html>
    const themeObserver = new MutationObserver(() => { rgb = foregroundRgb(host); draw() })
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "style", "data-theme"] })

    host.addEventListener("pointermove", onMove)
    host.addEventListener("pointerleave", onLeave)
    window.addEventListener(RIPPLE_EVENT, onRipple)
    document.addEventListener("visibilitychange", onVisibility)
    reduced?.addEventListener?.("change", onMotion)

    let battery: (EventTarget & { charging: boolean }) | null = null
    const onCharging = () => { flags.onBattery = battery ? !battery.charging : false; refresh() }
    const getBattery = (navigator as Navigator & { getBattery?: () => Promise<EventTarget & { charging: boolean }> }).getBattery
    let disposed = false
    getBattery?.call(navigator).then((b) => {
      if (disposed) return
      battery = b; onCharging(); b.addEventListener("chargingchange", onCharging)
    }).catch(() => {})

    return () => {
      disposed = true
      wake.current = () => {}
      if (raf) cancelAnimationFrame(raf)
      resizeObserver?.disconnect(); onScreen?.disconnect(); themeObserver.disconnect()
      host.removeEventListener("pointermove", onMove)
      host.removeEventListener("pointerleave", onLeave)
      window.removeEventListener(RIPPLE_EVENT, onRipple)
      document.removeEventListener("visibilitychange", onVisibility)
      reduced?.removeEventListener?.("change", onMotion)
      battery?.removeEventListener("chargingchange", onCharging)
    }
  }, [mode, seed, target])

  return (
    <canvas
      ref={canvasRef}
      aria-hidden
      data-chat-backdrop={mode}
      className={cn("pointer-events-none absolute left-0 top-0 h-0 w-0 select-none", fill && "-z-10")}
    />
  )
}
