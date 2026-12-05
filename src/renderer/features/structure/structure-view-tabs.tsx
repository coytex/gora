"use client"

import type { KeyboardEvent } from "react"
import type { Zap } from "../../icons/gora"
import { cn } from "../../lib/utils"
import { Tip } from "./structure-tip"
import type { StructureViewMode } from "./structure-filter-model"

export interface StructureViewTab<V extends string = StructureViewMode> {
  value: V
  icon: typeof Zap
  /** The number under the view (null: nothing to count yet). */
  count: number | null
  /** The short word of the view; shown beside the number only on the active tab. */
  label: string
  /** The tooltip and accessible name: the view and what its number counts. */
  tip: string
  testId: string
}

/**
 * The view switch of the «Структура» tab: one icon with a number per view (services or parts, tables, processes,
 * actions), so the counts that describe the backend are also the way to look at it. The active view shows its word
 * then the number («Карта 4») and rests on a quiet surface with a brand-coloured icon; the others are an icon and a number, the words are the tooltip. A narrow header
 * drops the active word too.
 */
export function StructureViewTabs<V extends string = StructureViewMode>({ tabs, value, onChange, showLabel, ariaLabel }: { tabs: readonly StructureViewTab<V>[]; value: V; onChange: (next: V) => void; showLabel: boolean; ariaLabel: string }) {
  const move = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return
    const index = tabs.findIndex((tab) => tab.value === value)
    const next = tabs[(index + (event.key === "ArrowRight" ? 1 : tabs.length - 1) + tabs.length) % tabs.length]
    if (!next) return
    event.preventDefault()
    onChange(next.value)
    event.currentTarget.querySelector<HTMLElement>(`[data-value="${next.value}"]`)?.focus()
  }
  return (
    <div role="tablist" aria-label={ariaLabel} className="flex h-7 min-w-0 flex-shrink-0 items-center gap-0.5" onKeyDown={move} data-testid="structure-view-tabs">
      {tabs.map((tab) => {
        const active = tab.value === value
        const Icon = tab.icon
        return (
          <Tip key={tab.value} label={tab.tip}>
          <button
            type="button"
            role="tab"
            aria-selected={active}
            tabIndex={active ? 0 : -1}
            aria-label={tab.tip}
            data-value={tab.value}
            data-testid={tab.testId}
            data-count={tab.count ?? undefined}
            onClick={() => onChange(tab.value)}
            className={cn(
              "flex h-7 flex-shrink-0 items-center gap-1 rounded-md px-1.5 text-meta tabular-nums transition-colors",
              active ? "bg-foreground/[0.08] text-foreground" : "text-muted-foreground hover:bg-foreground/[0.05] hover:text-foreground",
            )}
          >
            <Icon className={cn("h-3.5 w-3.5 flex-shrink-0", active ? "text-primary" : "text-muted-foreground")} />
            {active && showLabel ? <span className="whitespace-nowrap font-medium" data-testid="structure-view-label">{tab.label}</span> : null}
            {tab.count !== null ? <span className={active && showLabel ? "text-muted-foreground" : undefined}>{tab.count}</span> : null}
          </button>
          </Tip>
        )
      })}
    </div>
  )
}
