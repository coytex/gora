import React, { useEffect, useMemo, useRef, useState } from "react"
import { cn } from "../../lib/utils"

interface TextShimmerProps {
  children: React.ReactNode
  as?: React.ElementType
  className?: string
  duration?: number
  spread?: number
  delay?: number
}

/**
 * The sweep is a CSS keyframe animation (`gora-text-shimmer` in globals.css), not a JS-driven motion value:
 * the old version ran a requestAnimationFrame loop plus a React-managed style write per frame for every
 * shimmering label for as long as a turn streamed. The loop is paused while the label is off screen.
 */
function TextShimmerComponent({
  children,
  as: Component = "p",
  className,
  duration = 2,
  spread = 2,
  delay = 0,
}: TextShimmerProps) {
  const [shouldAnimate, setShouldAnimate] = useState(delay === 0)
  const ref = useRef<HTMLElement | null>(null)

  useEffect(() => {
    if (delay > 0) {
      const timer = setTimeout(() => {
        setShouldAnimate(true)
      }, delay * 1000)
      return () => clearTimeout(timer)
    }
  }, [delay])

  // Off screen (scrolled away, hidden pane) the sweep is paused, so it costs nothing.
  useEffect(() => {
    const el = ref.current
    if (!el || typeof IntersectionObserver === "undefined") return
    const observer = new IntersectionObserver((entries) => {
      const entry = entries[entries.length - 1]
      if (entry) el.style.animationPlayState = entry.isIntersecting ? "running" : "paused"
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  // Calculate spread based on text content if it's a string, otherwise use a default
  const dynamicSpread = useMemo(() => {
    if (typeof children === "string") {
      return children.length * spread
    }
    // For JSX elements, use a reasonable default spread
    return 50 * spread
  }, [children, spread])

  return React.createElement(
    Component,
    {
      ref,
      className: cn(
        "relative inline-block bg-[length:250%_100%,auto] bg-clip-text",
        // the text sits in the muted role and the sweep passes in the primary one; both follow the theme
        "text-transparent [--base-color:hsl(var(--muted-foreground))] [--base-gradient-color:hsl(var(--foreground))]",
        "[--bg:linear-gradient(90deg,#0000_calc(50%-var(--spread)),var(--base-gradient-color),#0000_calc(50%+var(--spread)))] [background-repeat:no-repeat,padding-box]",
        className,
      ),
      style: {
        "--spread": `${dynamicSpread}px`,
        backgroundImage: `var(--bg), linear-gradient(var(--base-color), var(--base-color))`,
        backgroundPosition: "100% center",
        animation: shouldAnimate ? `gora-text-shimmer ${duration}s linear infinite` : undefined,
      } as React.CSSProperties,
    },
    children,
  )
}

// Memoize component to prevent unnecessary re-renders
export const TextShimmer = React.memo(TextShimmerComponent)
