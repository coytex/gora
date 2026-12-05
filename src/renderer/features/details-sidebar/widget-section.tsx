"use client"

import type { ReactNode } from "react"
import { Button } from "@/components/ui/button"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { cn } from "@/lib/utils"

/**
 * A flat section of the details panel: one inner padding (px-3), a hairline between neighbours,
 * a 24px gap between sections (pb-2 + pt-4). Rows inside use `-mx-3 px-3` so hover reaches the panel edges.
 */
export function WidgetSection({
  children,
  className,
}: {
  children: ReactNode
  className?: string
}) {
  return (
    <section
      className={cn(
        "group/section px-3 pt-4 pb-2 [&+&]:border-t [&+&]:border-hairline",
        className,
      )}
    >
      {children}
    </section>
  )
}

/**
 * Section title: h-6, 12px / 500 in the secondary text role, no icon.
 * `meta` is quiet text after the title, `end` sits on the right, `actions` appear on hover or focus.
 */
export function WidgetSectionHeader({
  title,
  meta,
  end,
  actions,
  className,
}: {
  title: ReactNode
  meta?: ReactNode
  end?: ReactNode
  actions?: ReactNode
  className?: string
}) {
  return (
    <div className={cn("flex h-6 items-center gap-2 select-none", className)}>
      <span className="text-meta font-medium text-ink-secondary shrink-0">{title}</span>
      {meta}
      <div className="flex-1" />
      {end}
      {actions && (
        <div className="flex items-center gap-1 opacity-0 transition-opacity group-hover/section:opacity-100 focus-within:opacity-100 [&:has([data-state=open])]:opacity-100">
          {actions}
        </div>
      )}
    </div>
  )
}

/** Quiet 24px icon button with a tooltip, for section headers. */
export function SectionIconButton({
  label,
  tooltip,
  onClick,
  children,
}: {
  label: string
  tooltip?: ReactNode
  onClick?: () => void
  children: ReactNode
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          onClick={onClick}
          className="size-6 p-0 shrink-0 rounded-sm text-muted-foreground hover:text-foreground hover:bg-foreground/[0.06]"
          aria-label={label}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="left">{tooltip ?? label}</TooltipContent>
    </Tooltip>
  )
}

/** Quiet text shown inside a section: empty states, hints. */
export function SectionEmpty({ children }: { children: ReactNode }) {
  return <div className="flex h-7 items-center text-meta text-muted-foreground">{children}</div>
}
