"use client"

import { useEffect, useRef } from "react"
import { useReducedMotion } from "motion/react"

const DURATION_MS = 1200
const COUNT = 90

/** One accent only: the app primary in three weights plus the page ink, read from the theme at burst time. */
function paletteFromTheme(): string[] {
  const style = getComputedStyle(document.documentElement)
  const primary = style.getPropertyValue("--primary").trim() || "228 100% 50%"
  const ink = style.getPropertyValue("--foreground").trim() || "0 0% 10%"
  return [`hsl(${primary})`, `hsl(${primary} / 0.7)`, `hsl(${primary} / 0.45)`, `hsl(${ink} / 0.35)`]
}

type Particle = {
  x: number
  y: number
  vx: number
  vy: number
  rot: number
  vr: number
  w: number
  h: number
  color: string
  shape: 0 | 1
}

/**
 * Hand-rolled confetti: one canvas over the viewport, ~1.2 s of particles
 * from the lower-centre of the screen. Fires once per `burst` increment and
 * does nothing when the user prefers reduced motion.
 */
export function ConfettiBurst({ burst }: { burst: number }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const reduced = useReducedMotion()

  useEffect(() => {
    if (!burst || reduced) return
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext("2d")
    if (!ctx) return

    const dpr = Math.min(2, window.devicePixelRatio || 1)
    const width = window.innerWidth
    const height = window.innerHeight
    canvas.width = Math.floor(width * dpr)
    canvas.height = Math.floor(height * dpr)
    canvas.style.width = `${width}px`
    canvas.style.height = `${height}px`
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)

    const colors = paletteFromTheme()
    const originX = width / 2
    const originY = height * 0.62
    const particles: Particle[] = Array.from({ length: COUNT }, () => {
      const angle = -Math.PI / 2 + (Math.random() - 0.5) * Math.PI * 0.9
      const speed = 9 + Math.random() * 9
      return {
        x: originX + (Math.random() - 0.5) * 40,
        y: originY,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        rot: Math.random() * Math.PI * 2,
        vr: (Math.random() - 0.5) * 0.3,
        w: 5 + Math.random() * 5,
        h: 3 + Math.random() * 5,
        color: colors[Math.floor(Math.random() * colors.length)]!,
        shape: Math.random() < 0.3 ? 1 : 0,
      }
    })

    let raf = 0
    const start = performance.now()
    const tick = (now: number) => {
      const t = now - start
      const progress = t / DURATION_MS
      ctx.clearRect(0, 0, width, height)
      if (progress >= 1) {
        return
      }
      const fade = progress < 0.7 ? 1 : 1 - (progress - 0.7) / 0.3
      for (const p of particles) {
        p.vy += 0.35
        p.vx *= 0.985
        p.x += p.vx
        p.y += p.vy
        p.rot += p.vr
        ctx.save()
        ctx.globalAlpha = fade
        ctx.translate(p.x, p.y)
        ctx.rotate(p.rot)
        ctx.fillStyle = p.color
        if (p.shape === 1) {
          ctx.beginPath()
          ctx.arc(0, 0, p.w / 2.4, 0, Math.PI * 2)
          ctx.fill()
        } else {
          ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h)
        }
        ctx.restore()
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => {
      cancelAnimationFrame(raf)
      ctx.clearRect(0, 0, width, height)
    }
  }, [burst, reduced])

  if (!burst || reduced) return null
  return <canvas ref={canvasRef} className="today-confetti" aria-hidden="true" />
}
