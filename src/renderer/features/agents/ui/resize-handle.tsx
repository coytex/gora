"use client"

import { cn } from "../../../lib/utils"
import { motion } from "motion/react"

interface ResizeHandleProps {
  side: "left" | "right"
  onPointerDown: (e: React.PointerEvent) => void
  isResizing?: boolean
  className?: string
}

export function ResizeHandle({
  side,
  onPointerDown,
  isResizing = false,
  className,
}: ResizeHandleProps) {
  return (
    <motion.div
      data-side={side}
      onPointerDown={onPointerDown}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{
        duration: 0.15,
        ease: [0.2, 0, 0, 1],
      }}
      className={cn(
        "h-16 bg-muted-foreground/20 rounded-full cursor-ew-resize hover:bg-muted-foreground/40 transition-colors flex-shrink-0 pointer-events-auto select-none touch-none",
        isResizing && "bg-muted-foreground/60",
        className,
      )}
      style={{ width: 12, touchAction: "none" }}
    />
  )
}

