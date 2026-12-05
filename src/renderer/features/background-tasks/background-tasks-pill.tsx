"use client"

import { Fragment } from "react"
import { AlertCircle, BackgroundTasks, BackgroundTasksRunning, Check, Clock, HelpCircle, type LucideIcon } from "../../icons/gora"
import { Kbd } from "../../components/ui/kbd"
import { Tooltip, TooltipContent, TooltipTrigger } from "../../components/ui/tooltip"
import { translate, useT } from "../../lib/i18n"
import { cn } from "../../lib/utils"
import { backgroundSummary, hasBackgroundItems, type BackgroundCounts } from "./model"

/** «Фоновые задачи: 1 выполняется, 10 готово»: the pill's tooltip and accessible name. */
export function backgroundPillLabel(counts: BackgroundCounts): string {
  return translate("chat.dock.pill.label", { summary: backgroundSummary(counts) })
}

interface Segment {
  key: Exclude<keyof BackgroundCounts, "running">
  icon: LucideIcon
  /** Colour of the glyph only; the number stays quiet */
  iconClass: string
}

/** After the leading glyph and the running count: waiting for an answer, queued, failed, done */
const SEGMENTS: readonly Segment[] = [
  { key: "needsInput", icon: HelpCircle, iconClass: "text-warning" },
  { key: "waiting", icon: Clock, iconClass: "" },
  { key: "failed", icon: AlertCircle, iconClass: "text-negative" },
  { key: "finished", icon: Check, iconClass: "" },
]

/** The counts that call for a look: finished tasks alone do not (they are on the dock tab). */
export function needsAttentionPill(counts: BackgroundCounts): boolean {
  return counts.running + counts.needsInput + counts.waiting + counts.failed > 0
}

/** The one thing a compact pill shows: a question first, then a failure, then what runs, then what waits. */
function compactHighlight(counts: BackgroundCounts): { key: keyof BackgroundCounts; icon: LucideIcon | null; iconClass: string } | null {
  if (counts.needsInput > 0) return { key: "needsInput", icon: HelpCircle, iconClass: "text-warning" }
  if (counts.failed > 0) return { key: "failed", icon: AlertCircle, iconClass: "text-negative" }
  if (counts.running > 0) return { key: "running", icon: null, iconClass: "text-primary" }
  if (counts.waiting > 0) return { key: "waiting", icon: Clock, iconClass: "" }
  return null
}

export interface BackgroundTasksPillProps {
  counts: BackgroundCounts
  /** «Фоновые задачи» is on screen: the pill is pressed */
  open: boolean
  /** Opens or hides «Фоновые задачи» */
  onToggle: () => void
  /** The section's key, in the tooltip */
  hotkey?: string
  /** One glyph and one number (the most urgent) instead of every count: the chat header, where the dock tabs carry the rest */
  compact?: boolean
}

/**
 * The chat header's one control for background work: «⧉ 1 · ✓ 10», with «? N» while something waits for the owner
 * and «! N» after a failure. The leading glyph turns slowly while something runs; with nothing running the pill is
 * muted, and with no tasks at all it is not there. A click opens or hides «Фоновые задачи».
 */
export function BackgroundTasksPill({ counts, open, onToggle, hotkey, compact = false }: BackgroundTasksPillProps) {
  // Re-render on a language switch: the label is built with translate()
  useT()
  if (!hasBackgroundItems(counts)) return null
  const label = backgroundPillLabel(counts)
  const running = counts.running > 0
  const Lead = running ? BackgroundTasksRunning : BackgroundTasks
  const segments = compact ? [] : SEGMENTS.filter((s) => counts[s.key] > 0)
  const highlight = compact ? compactHighlight(counts) : null
  return (
    <Tooltip delayDuration={500}>
      <TooltipTrigger asChild>
        <button
          type="button"
          data-tasks-pill=""
          data-running={running || undefined}
          data-compact={compact || undefined}
          aria-label={label}
          aria-pressed={open}
          onClick={onToggle}
          className={cn(
            "flex h-7 shrink-0 items-center gap-1.5 rounded-full border border-hairline px-2 text-[11px] leading-4 tabular-nums text-muted-foreground transition-colors",
            "hover:bg-foreground/[0.06] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            open && "bg-foreground/[0.06] text-foreground",
          )}
        >
          {highlight ? (
            <span aria-hidden className="flex items-center gap-1">
              {highlight.icon ? <highlight.icon className={cn("h-3.5 w-3.5 shrink-0", highlight.iconClass)} /> : <Lead className={cn("h-3.5 w-3.5 shrink-0", highlight.iconClass)} />}
              <span data-pill-count={highlight.key}>{counts[highlight.key]}</span>
            </span>
          ) : (
            <span aria-hidden className="flex items-center gap-1">
              <Lead className={cn("h-3.5 w-3.5 shrink-0", running && "text-primary")} />
              {running && <span data-pill-count="running">{counts.running}</span>}
            </span>
          )}
          {segments.map((segment, index) => {
            const Icon = segment.icon
            return (
              <Fragment key={segment.key}>
                {(running || index > 0) && <span aria-hidden className="text-muted-foreground/50">·</span>}
                <span aria-hidden data-pill-count={segment.key} className="flex items-center gap-0.5">
                  <Icon className={cn("h-3 w-3 shrink-0", segment.iconClass)} />
                  {counts[segment.key]}
                </span>
              </Fragment>
            )
          })}
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom">
        {label}
        {hotkey && <Kbd>{hotkey}</Kbd>}
      </TooltipContent>
    </Tooltip>
  )
}
