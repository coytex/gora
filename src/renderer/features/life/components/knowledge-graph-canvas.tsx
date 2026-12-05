"use client"

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { cn } from "../../../lib/utils"
import { useT } from "../../../lib/i18n"

export type GraphCanvasNode = {
  id: string
  kind: string
  title: string
  importance?: number
}

export type GraphCanvasEdge = {
  id: string
  fromNodeId: string
  toNodeId: string
  relation: string
}

type SimNode = GraphCanvasNode & {
  x: number
  y: number
  vx: number
  vy: number
}

const KIND_FILL: Record<string, string> = {
  person: "hsl(350 45% 52%)",
  fact: "hsl(38 70% 48%)",
  project: "hsl(205 55% 48%)",
  memory: "hsl(220 12% 48%)",
  note: "hsl(160 28% 40%)",
  concept: "hsl(190 30% 44%)",
  task: "hsl(20 55% 48%)",
  entity: "hsl(0 0% 50%)",
  source: "hsl(220 14% 48%)",
}

/** Dossier / secondary views — low-chroma, no purple glow. */
const KIND_FILL_MUTED: Record<string, string> = {
  person: "hsl(0 0% 42%)",
  fact: "hsl(38 45% 44%)",
  project: "hsl(205 35% 44%)",
  memory: "hsl(220 10% 46%)",
  note: "hsl(160 18% 38%)",
  concept: "hsl(190 18% 42%)",
  task: "hsl(20 35% 44%)",
  entity: "hsl(0 0% 48%)",
  source: "hsl(220 10% 46%)",
}

const KIND_RING: Record<string, number> = {
  person: 0,
  project: 1,
  fact: 2,
  memory: 3,
  concept: 4,
  note: 5,
  task: 6,
  entity: 7,
  source: 8,
}

/** Prefer labeling these kinds when budgets are tight. */
const KIND_LABEL_PRIORITY: Record<string, number> = {
  person: 10,
  project: 8,
  concept: 6,
  memory: 5,
  fact: 4,
  task: 3,
  note: 2,
  entity: 1,
  source: 0,
}

function kindColor(kind: string, palette: "default" | "muted" = "default") {
  const table = palette === "muted" ? KIND_FILL_MUTED : KIND_FILL
  return table[kind] ?? (palette === "muted" ? "hsl(0 0% 48%)" : "hsl(0 0% 50%)")
}

function labelPriority(n: GraphCanvasNode): number {
  const kindBoost = KIND_LABEL_PRIORITY[n.kind] ?? 1
  return (n.importance ?? 0) * 10 + kindBoost
}

function estimateLabelBox(
  title: string,
  x: number,
  y: number,
  r: number,
  fontSize: number,
) {
  const text = title.length > 22 ? `${title.slice(0, 20)}…` : title
  const w = Math.min(160, Math.max(28, text.length * fontSize * 0.56))
  const h = fontSize + 4
  return {
    text,
    x: x - w / 2,
    y: y + r + 3,
    w,
    h,
  }
}

function boxesOverlap(
  a: { x: number; y: number; w: number; h: number },
  b: { x: number; y: number; w: number; h: number },
  pad = 2,
) {
  return !(
    a.x + a.w + pad < b.x ||
    b.x + b.w + pad < a.x ||
    a.y + a.h + pad < b.y ||
    b.y + b.h + pad < a.y
  )
}

function hslToRgb(h: number, s: number, l: number) {
  const sat = s / 100
  const light = l / 100
  const c = (1 - Math.abs(2 * light - 1)) * sat
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1))
  const m = light - c / 2
  let r = 0
  let g = 0
  let b = 0
  if (h < 60) [r, g, b] = [c, x, 0]
  else if (h < 120) [r, g, b] = [x, c, 0]
  else if (h < 180) [r, g, b] = [0, c, x]
  else if (h < 240) [r, g, b] = [0, x, c]
  else if (h < 300) [r, g, b] = [x, 0, c]
  else [r, g, b] = [c, 0, x]
  return {
    r: Math.round((r + m) * 255),
    g: Math.round((g + m) * 255),
    b: Math.round((b + m) * 255),
  }
}

function parseCssColor(input: string): { r: number; g: number; b: number } | null {
  const s = input.trim()
  if (s.startsWith("#")) {
    const hex = s.slice(1)
    if (hex.length === 3) {
      return {
        r: parseInt(hex[0] + hex[0], 16),
        g: parseInt(hex[1] + hex[1], 16),
        b: parseInt(hex[2] + hex[2], 16),
      }
    }
    if (hex.length >= 6) {
      return {
        r: parseInt(hex.slice(0, 2), 16),
        g: parseInt(hex.slice(2, 4), 16),
        b: parseInt(hex.slice(4, 6), 16),
      }
    }
  }
  const rgb = s.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i)
  if (rgb) return { r: +rgb[1], g: +rgb[2], b: +rgb[3] }
  const hsl = s.match(
    /hsla?\(\s*([\d.]+)[,\s]+([\d.]+)%[,\s]+([\d.]+)%/i,
  )
  if (hsl) return hslToRgb(+hsl[1], +hsl[2], +hsl[3])
  return null
}

function withAlpha(color: string, alpha: number): string {
  const m = color.match(/hsl\(\s*([\d.]+)\s+([\d.]+)%\s+([\d.]+)%\s*\)/i)
  if (m) return `hsla(${m[1]}, ${m[2]}%, ${m[3]}%, ${alpha})`
  const rgb = parseCssColor(color)
  if (rgb) return `rgba(${rgb.r},${rgb.g},${rgb.b},${alpha})`
  return color
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  const rr = Math.min(r, w / 2, h / 2)
  ctx.beginPath()
  ctx.moveTo(x + rr, y)
  ctx.arcTo(x + w, y, x + w, y + h, rr)
  ctx.arcTo(x + w, y + h, x, y + h, rr)
  ctx.arcTo(x, y + h, x, y, rr)
  ctx.arcTo(x, y, x + w, y, rr)
  ctx.closePath()
}

/**
 * Force-directed knowledge graph.
 * - Layout cools and freezes (no perpetual jitter)
 * - Labels: selected/hover/focus + capped collision-avoided set
 * - Dense graphs: edges fade; selection/hover shows neighborhood edges
 * - Paints on canvas (no React O(n) redraw every tick)
 */
export function KnowledgeGraphCanvas({
  nodes,
  edges,
  selectedId,
  focusId,
  onSelect,
  onActivate,
  className,
  emptyLabel,
  emptyState,
  palette = "default",
}: {
  nodes: GraphCanvasNode[]
  edges: GraphCanvasEdge[]
  selectedId?: string | null
  focusId?: string | null
  onSelect?: (id: string) => void
  /** Fired on click (not drag) — e.g. open People dossier. */
  onActivate?: (id: string) => void
  className?: string
  emptyLabel?: string
  /** Replaces the plain `emptyLabel` text when the graph has no nodes. */
  emptyState?: ReactNode
  /** `muted` = low-chroma dossier palette (no purple glow). */
  palette?: "default" | "muted"
}) {
  const t = useT()
  const wrapRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [size, setSize] = useState({ w: 800, h: 560 })
  const simRef = useRef<SimNode[]>([])
  const edgesRef = useRef(edges)
  const paletteRef = useRef(palette)
  paletteRef.current = palette
  const alphaRef = useRef(0)
  const rafRef = useRef(0)
  const dragRef = useRef<{
    id: string
    moved: boolean
    startX: number
    startY: number
  } | null>(null)
  const hoverIdRef = useRef<string | null>(null)
  const selectedIdRef = useRef(selectedId ?? null)
  const focusIdRef = useRef(focusId ?? null)
  const sizeRef = useRef(size)
  const dprRef = useRef(1)

  edgesRef.current = edges
  selectedIdRef.current = selectedId ?? null
  focusIdRef.current = focusId ?? null
  sizeRef.current = size

  const nodeKey = useMemo(
    () =>
      nodes
        .map((n) => n.id)
        .sort()
        .join("|") + `::${focusId ?? ""}`,
    [nodes, focusId],
  )

  const dense = nodes.length >= 60 || edges.length >= 120

  const stopLoop = () => {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current)
      rafRef.current = 0
    }
  }

  const paintFrame = () => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext("2d")
    if (!ctx) return

    const { w, h } = sizeRef.current
    const dpr = dprRef.current
    const cssW = Math.floor(w * dpr)
    const cssH = Math.floor(h * dpr)
    if (canvas.width !== cssW || canvas.height !== cssH) {
      canvas.width = cssW
      canvas.height = cssH
      canvas.style.width = `${w}px`
      canvas.style.height = `${h}px`
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, w, h)

    const style = getComputedStyle(canvas)
    const fg = style.color || "rgba(255,255,255,0.9)"
    const fgRgb = parseCssColor(fg) ?? { r: 255, g: 255, b: 255 }
    // Label plates are cut from the page background, so text never sits on a grey smudge.
    const rootStyle = getComputedStyle(document.documentElement)
    const bgTriplet = (rootStyle.getPropertyValue("--panel") || rootStyle.getPropertyValue("--background")).trim()
    const labelPlate = (alpha: number) =>
      bgTriplet ? `hsl(${bgTriplet} / ${alpha})` : `rgba(${255 - fgRgb.r},${255 - fgRgb.g},${255 - fgRgb.b},${alpha})`

    const sim = simRef.current
    const byId = new Map(sim.map((n) => [n.id, n]))
    const selected = selectedIdRef.current
    const focus = focusIdRef.current
    const hover = hoverIdRef.current
    const anchor = hover || selected

    const neighborIds = new Set<string>()
    if (anchor) {
      neighborIds.add(anchor)
      for (const e of edgesRef.current) {
        if (e.fromNodeId === anchor) neighborIds.add(e.toNodeId)
        if (e.toNodeId === anchor) neighborIds.add(e.fromNodeId)
      }
    }

    const nCount = sim.length
    const eCount = edgesRef.current.length
    const isDense = nCount >= 60 || eCount >= 120
    const isVeryDense = nCount >= 100 || eCount >= 220

    for (const e of edgesRef.current) {
      const a = byId.get(e.fromNodeId)
      const b = byId.get(e.toNodeId)
      if (!a || !b) continue
      const incident =
        !!anchor && (e.fromNodeId === anchor || e.toNodeId === anchor)

      if (isDense && anchor && !incident) continue
      if (isVeryDense && !anchor) {
        const dist = Math.hypot(b.x - a.x, b.y - a.y)
        if (dist > 110) continue
      }

      const alpha = incident ? 0.4 : isDense ? 0.05 : 0.1
      ctx.beginPath()
      ctx.moveTo(a.x, a.y)
      ctx.lineTo(b.x, b.y)
      ctx.strokeStyle = `rgba(${fgRgb.r},${fgRgb.g},${fgRgb.b},${alpha})`
      ctx.lineWidth = incident ? 1.55 : 0.7
      ctx.stroke()
    }

    const labelBudget =
      nCount < 25 ? 24 : nCount < 50 ? 14 : nCount < 90 ? 10 : 7
    const importanceFloor = nCount < 40 ? 3 : nCount < 80 ? 4 : 5

    type LabelCand = {
      n: SimNode
      r: number
      forced: boolean
      score: number
      box: { text: string; x: number; y: number; w: number; h: number }
      fontSize: number
      fontWeight: number
      opacity: number
    }

    const cands: LabelCand[] = []
    for (const n of sim) {
      const isSelected = n.id === selected
      const isFocus = n.id === focus
      const isHovered = n.id === hover
      const forced = isSelected || isFocus || isHovered
      const r =
        isSelected || isFocus
          ? 8
          : 4.5 + Math.min(2.5, (n.importance ?? 0) * 0.35)
      // 12px is the smallest step of the type scale; emphasis comes from weight and opacity
      const fontSize = 12
      const box = estimateLabelBox(n.title, n.x, n.y, r, fontSize)

      if (!forced) {
        const inNeighborhood = neighborIds.has(n.id)
        const importantEnough = (n.importance ?? 0) >= importanceFloor
        const isPerson = n.kind === "person"
        if (
          !importantEnough &&
          !(isPerson && (n.importance ?? 0) >= 2) &&
          !inNeighborhood
        ) {
          continue
        }
        if (isDense && anchor && !inNeighborhood) continue
      }

      cands.push({
        n,
        r,
        forced,
        score: forced
          ? 10_000 + labelPriority(n)
          : labelPriority(n) + (neighborIds.has(n.id) ? 20 : 0),
        box,
        fontSize,
        fontWeight: isSelected ? 600 : 500,
        opacity: isSelected || isHovered ? 0.95 : 0.62,
      })
    }

    cands.sort((a, b) => b.score - a.score)
    const accepted: LabelCand[] = []
    let optionalCount = 0
    for (const c of cands) {
      if (!c.forced && optionalCount >= labelBudget) continue
      const hits = accepted.some((o) => boxesOverlap(c.box, o.box, 3))
      if (hits && !c.forced) continue
      accepted.push(c)
      if (!c.forced) optionalCount++
    }

    for (const n of sim) {
      const isSelected = n.id === selected
      const isFocus = n.id === focus
      const isHovered = n.id === hover
      const r =
        isSelected || isFocus
          ? 8
          : 4.5 + Math.min(2.5, (n.importance ?? 0) * 0.35)
      const dimmed =
        isDense &&
        !!anchor &&
        !neighborIds.has(n.id) &&
        !isSelected &&
        !isHovered
      const fill = kindColor(n.kind, paletteRef.current)
      const alphaMul = dimmed ? 0.35 : 1

      if (isSelected || isFocus) {
        ctx.beginPath()
        ctx.arc(n.x, n.y, r + 7, 0, Math.PI * 2)
        ctx.strokeStyle = `rgba(${fgRgb.r},${fgRgb.g},${fgRgb.b},0.22)`
        ctx.lineWidth = 1
        ctx.stroke()
      }

      ctx.beginPath()
      ctx.arc(n.x, n.y, r + 2.5, 0, Math.PI * 2)
      ctx.fillStyle = withAlpha(fill, 0.16 * alphaMul)
      ctx.fill()

      ctx.beginPath()
      ctx.arc(n.x, n.y, r, 0, Math.PI * 2)
      ctx.fillStyle = withAlpha(fill, alphaMul)
      ctx.fill()
      if (paletteRef.current === "muted") {
        ctx.strokeStyle = `rgba(${fgRgb.r},${fgRgb.g},${fgRgb.b},${0.15 * alphaMul})`
        ctx.lineWidth = 1.1
        ctx.stroke()
      }
    }

    ctx.textAlign = "center"
    ctx.textBaseline = "top"
    for (const c of accepted) {
      const { box } = c
      ctx.fillStyle = labelPlate(c.forced ? 0.9 : 0.75)
      roundRect(ctx, box.x - 2, box.y - 1, box.w + 4, box.h + 1, 3)
      ctx.fill()
      ctx.font = `${c.fontWeight} ${c.fontSize}px ui-sans-serif, system-ui, sans-serif`
      ctx.fillStyle = `rgba(${fgRgb.r},${fgRgb.g},${fgRgb.b},${c.opacity})`
      ctx.fillText(box.text, c.n.x, box.y)
    }
  }

  const paintFrameRef = useRef(paintFrame)
  paintFrameRef.current = paintFrame

  const runLoop = () => {
    if (rafRef.current) return
    const step = () => {
      rafRef.current = 0
      const alpha = alphaRef.current
      if (alpha < 0.004 && !dragRef.current) {
        for (const n of simRef.current) {
          n.vx = 0
          n.vy = 0
        }
        paintFrameRef.current()
        return
      }

      const { w, h } = sizeRef.current
      const sim = simRef.current
      const byId = new Map(sim.map((n) => [n.id, n]))
      const cx = w / 2
      const cy = h / 2
      const a = alpha
      const n = sim.length

      // Spatial-hash repulsion when dense — avoid full O(n²)
      if (n > 80) {
        const cell = 48
        const grid = new Map<string, number[]>()
        for (let i = 0; i < n; i++) {
          const key = `${(sim[i].x / cell) | 0},${(sim[i].y / cell) | 0}`
          let bucket = grid.get(key)
          if (!bucket) {
            bucket = []
            grid.set(key, bucket)
          }
          bucket.push(i)
        }
        for (let i = 0; i < n; i++) {
          const A = sim[i]
          const gx = (A.x / cell) | 0
          const gy = (A.y / cell) | 0
          for (let ox = -1; ox <= 1; ox++) {
            for (let oy = -1; oy <= 1; oy++) {
              const bucket = grid.get(`${gx + ox},${gy + oy}`)
              if (!bucket) continue
              for (const j of bucket) {
                if (j <= i) continue
                const B = sim[j]
                let dx = A.x - B.x
                let dy = A.y - B.y
                const dist = Math.hypot(dx, dy) || 0.01
                if (dist > cell * 1.6) continue
                const strength = (700 * a) / (dist * dist)
                dx = (dx / dist) * strength
                dy = (dy / dist) * strength
                A.vx += dx
                A.vy += dy
                B.vx -= dx
                B.vy -= dy
              }
            }
          }
        }
      } else {
        for (let i = 0; i < n; i++) {
          for (let j = i + 1; j < n; j++) {
            const A = sim[i]
            const B = sim[j]
            let dx = A.x - B.x
            let dy = A.y - B.y
            const dist = Math.hypot(dx, dy) || 0.01
            const strength = (900 * a) / (dist * dist)
            dx = (dx / dist) * strength
            dy = (dy / dist) * strength
            A.vx += dx
            A.vy += dy
            B.vx -= dx
            B.vy -= dy
          }
        }
      }

      const ideal = Math.min(140, 70 + Math.sqrt(Math.max(1, n)) * 4)
      for (const e of edgesRef.current) {
        const A = byId.get(e.fromNodeId)
        const B = byId.get(e.toNodeId)
        if (!A || !B) continue
        const dx = B.x - A.x
        const dy = B.y - A.y
        const dist = Math.hypot(dx, dy) || 0.01
        const f = ((dist - ideal) / dist) * 0.04 * a
        A.vx += dx * f
        A.vy += dy * f
        B.vx -= dx * f
        B.vy -= dy * f
      }

      const focus = focusIdRef.current
      for (const node of sim) {
        node.vx += (cx - node.x) * 0.01 * a
        node.vy += (cy - node.y) * 0.01 * a
        if (focus && node.id === focus) {
          node.vx += (cx - node.x) * 0.08
          node.vy += (cy - node.y) * 0.08
        }
        if (dragRef.current?.id === node.id) {
          node.vx = 0
          node.vy = 0
        } else {
          node.vx *= 0.6
          node.vy *= 0.6
          node.x += node.vx
          node.y += node.vy
        }
        const pad = 32
        node.x = Math.min(w - pad, Math.max(pad, node.x))
        node.y = Math.min(h - pad, Math.max(pad, node.y))
      }

      if (!dragRef.current) {
        alphaRef.current *= n > 80 ? 0.94 : 0.96
      }

      paintFrameRef.current()
      rafRef.current = requestAnimationFrame(step)
    }
    rafRef.current = requestAnimationFrame(step)
  }

  const heat = (amount = 0.35) => {
    alphaRef.current = Math.min(1, Math.max(alphaRef.current, amount))
    runLoop()
  }

  useEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const ro = new ResizeObserver(([entry]) => {
      const width = Math.round(entry.contentRect.width)
      const height = Math.round(entry.contentRect.height)
      if (width < 40 || height < 40) return
      setSize((prev) => {
        if (Math.abs(prev.w - width) < 8 && Math.abs(prev.h - height) < 8) {
          return prev
        }
        return { w: width, h: height }
      })
    })
    ro.observe(el)
    dprRef.current = Math.min(2, window.devicePixelRatio || 1)
    return () => ro.disconnect()
  }, [])

  useEffect(() => {
    const { w, h } = size
    const cx = w / 2
    const cy = h / 2
    const prev = new Map(simRef.current.map((n) => [n.id, n]))
    const byKind = new Map<string, GraphCanvasNode[]>()
    for (const n of nodes) {
      const list = byKind.get(n.kind) ?? []
      list.push(n)
      byKind.set(n.kind, list)
    }

    const next: SimNode[] = []
    for (const [kind, list] of byKind) {
      const ring = KIND_RING[kind] ?? 5
      const R = Math.min(w, h) * (0.14 + ring * 0.055)
      list.forEach((n, i) => {
        const old = prev.get(n.id)
        if (old) {
          next.push({ ...n, x: old.x, y: old.y, vx: 0, vy: 0 })
          return
        }
        const angle = (i / Math.max(1, list.length)) * Math.PI * 2 + ring * 0.4
        next.push({
          ...n,
          x: cx + Math.cos(angle) * R,
          y: cy + Math.sin(angle) * R,
          vx: 0,
          vy: 0,
        })
      })
    }
    simRef.current = next
    heat(0.55)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nodeKey])

  useEffect(() => {
    const { w, h } = size
    const pad = 32
    for (const n of simRef.current) {
      n.x = Math.min(w - pad, Math.max(pad, n.x))
      n.y = Math.min(h - pad, Math.max(pad, n.y))
    }
    if (simRef.current.length) {
      heat(0.12)
    } else {
      paintFrameRef.current()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [size.w, size.h])

  useEffect(() => {
    paintFrameRef.current()
  }, [selectedId, focusId])

  useEffect(() => () => stopLoop(), [])

  const hitTest = (x: number, y: number): SimNode | null => {
    let best: SimNode | null = null
    let bestD = 14
    for (const n of simRef.current) {
      const d = Math.hypot(n.x - x, n.y - y)
      const r = 10 + Math.min(3, (n.importance ?? 0) * 0.4)
      if (d <= r && d < bestD) {
        best = n
        bestD = d
      }
    }
    return best
  }

  if (nodes.length === 0) {
    return (
      <div
        ref={wrapRef}
        className={cn(
          "flex h-full min-h-[280px] items-center justify-center text-body text-muted-foreground",
          className,
        )}
      >
        {emptyState ?? emptyLabel ?? t("life.graph.empty")}
      </div>
    )
  }

  return (
    <div ref={wrapRef} className={cn("relative h-full min-h-[280px] w-full", className)}>
      <canvas
        ref={canvasRef}
        className="absolute inset-0 touch-none text-foreground"
        width={size.w}
        height={size.h}
        onPointerMove={(e) => {
          const rect = wrapRef.current!.getBoundingClientRect()
          const x = e.clientX - rect.left
          const y = e.clientY - rect.top
          const drag = dragRef.current
          if (drag) {
            const n = simRef.current.find((s) => s.id === drag.id)
            if (n) {
              if (Math.hypot(x - drag.startX, y - drag.startY) > 4) {
                drag.moved = true
              }
              n.x = x
              n.y = y
              paintFrameRef.current()
            }
            return
          }
          const hit = hitTest(x, y)
          const next = hit?.id ?? null
          if (next !== hoverIdRef.current) {
            hoverIdRef.current = next
            paintFrameRef.current()
            if (canvasRef.current) {
              canvasRef.current.style.cursor = next ? "pointer" : "default"
            }
          }
        }}
        onPointerDown={(e) => {
          const rect = wrapRef.current!.getBoundingClientRect()
          const x = e.clientX - rect.left
          const y = e.clientY - rect.top
          const hit = hitTest(x, y)
          if (!hit) return
          e.currentTarget.setPointerCapture(e.pointerId)
          dragRef.current = {
            id: hit.id,
            moved: false,
            startX: x,
            startY: y,
          }
          onSelect?.(hit.id)
        }}
        onPointerUp={() => {
          const drag = dragRef.current
          if (!drag) return
          dragRef.current = null
          if (!drag.moved) {
            onSelect?.(drag.id)
            onActivate?.(drag.id)
          } else {
            heat(0.08)
          }
        }}
        onPointerLeave={() => {
          if (dragRef.current) {
            dragRef.current = null
            heat(0.08)
          }
          if (hoverIdRef.current) {
            hoverIdRef.current = null
            paintFrameRef.current()
          }
        }}
      />
    </div>
  )
}
