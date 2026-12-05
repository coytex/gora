"use client"

import { useEffect, useRef, useState, type ReactNode } from "react"
import { Calendar, Flag } from "../../../icons/gora"
import { cn } from "../../../lib/utils"
import { useT } from "../../../lib/i18n"
import { Popover, PopoverContent, PopoverTrigger } from "../../../components/ui/popover"
import { CURATED_EMOJI, deadlineLabel, formatShortDate, goalColor, isGoalStatus, statusLabel, type GoalStatus } from "./goal-helpers"

/** Click-to-edit title: Enter saves, Esc cancels, blur saves. */
export function InlineTitle({ value, onSave, className, inputClassName, as: Tag = "h3" }: { value: string; onSave: (title: string) => void; className?: string; inputClassName?: string; as?: "h3" | "h2" | "span" }) {
  const t = useT()
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(value)
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => { if (!editing) setDraft(value) }, [value, editing])
  useEffect(() => { if (editing) { ref.current?.focus(); ref.current?.select() } }, [editing])

  const commit = () => {
    const text = draft.trim()
    setEditing(false)
    if (text && text !== value) onSave(text)
    else setDraft(value)
  }

  if (editing) {
    return (
      <input
        ref={ref}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          e.stopPropagation()
          if (e.key === "Enter") { e.preventDefault(); commit() }
          if (e.key === "Escape") { setDraft(value); setEditing(false) }
        }}
        className={cn("goal-inline-input", inputClassName)}
        aria-label={t("goals.bits.titleLabel")}
        maxLength={500}
      />
    )
  }
  return (
    <Tag
      className={cn("goal-card-title", className)}
      title={t("goals.bits.renameHint")}
      onClick={(e) => { e.stopPropagation(); setEditing(true) }}
    >
      {value}
    </Tag>
  )
}

/** Neutral emoji tile; with no emoji it shows the goal's colour as a dot. */
export function GoalEmoji({ emoji, color, size = "md", className }: { emoji: string | null; color: string | null; size?: "md" | "lg"; className?: string }) {
  return (
    <div
      className={cn("goal-card-emoji", size === "lg" && "is-lg", className)}
      style={{ "--goal-color": goalColor(color) } as React.CSSProperties}
      aria-hidden
    >
      {emoji?.trim() ? emoji : <span className="goal-dot" />}
    </div>
  )
}

export function GoalStatusBadge({ status, className }: { status: string; className?: string }) {
  const t = useT()
  const s: GoalStatus = isGoalStatus(status) ? status : "active"
  return (
    <span className={cn("goal-status", `is-${s}`, className)}>
      <span className="goal-status-dot" aria-hidden />
      {statusLabel(s, t)}
    </span>
  )
}

export function GoalBar({ value, color, size = "md", className }: { value: number | null; color: string | null; size?: "md" | "lg"; className?: string }) {
  const pct = value == null ? 0 : Math.max(0, Math.min(100, value))
  return (
    <div
      className={cn("goal-bar", size === "lg" && "is-lg", value == null && "is-empty", className)}
      role="progressbar"
      aria-valuenow={value ?? undefined}
      aria-valuemin={0}
      aria-valuemax={100}
      style={{ "--goal-color": goalColor(color) } as React.CSSProperties}
    >
      <div style={{ transform: `scaleX(${value == null ? 0 : Math.max(pct, pct > 0 ? 2 : 0) / 100})` }} />
    </div>
  )
}

export function GoalDeadline({ deadline, daysLeft, status, className }: { deadline: Date | string | number | null; daysLeft: number | null; status: string; className?: string }) {
  const t = useT()
  const label = deadlineLabel(daysLeft, status as GoalStatus, t)
  const date = formatShortDate(deadline, new Date(), t)
  if (!date) return null
  return (
    <span className={cn("goal-deadline", label && `is-${label.tone}`, className)} title={t("goals.bits.deadline", { date })}>
      <Calendar />
      {date}
      {label && status !== "done" ? <span> · {label.text}</span> : null}
    </span>
  )
}

/** Curated emoji grid in a popover. `null` clears. */
export function EmojiPicker({ value, onChange, color, trigger }: { value: string | null; onChange: (emoji: string | null) => void; color?: string | null; trigger?: ReactNode }) {
  const t = useT()
  const [open, setOpen] = useState(false)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        {trigger ?? (
          <button type="button" aria-label={t("goals.bits.emojiLabel")} className="rounded-lg">
            {value?.trim() ? (
              <GoalEmoji emoji={value} color={color ?? null} size="lg" />
            ) : (
              <div className="goal-card-emoji is-lg">
                <Flag className="size-5 text-muted-foreground" />
              </div>
            )}
          </button>
        )}
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[272px] p-2">
        <div className="goal-emoji-grid">
          {CURATED_EMOJI.map((e) => (
            <button
              key={e}
              type="button"
              className={cn(value === e && "is-selected")}
              onClick={() => { onChange(e); setOpen(false) }}
              aria-label={e}
            >
              {e}
            </button>
          ))}
        </div>
        <div className="mt-2 flex items-center justify-between gap-2 border-t border-hairline-strong pt-2">
          <input
            className="h-7 min-w-0 flex-1 rounded-sm border border-input bg-background px-2 text-body"
            placeholder={t("goals.bits.customEmojiPlaceholder")}
            maxLength={8}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                const v = (e.target as HTMLInputElement).value.trim()
                if (v) { onChange(v); setOpen(false) }
              }
            }}
            aria-label={t("goals.bits.customEmoji")}
          />
          <button type="button" className="goal-chip" onClick={() => { onChange(null); setOpen(false) }}>
            {t("goals.bits.noEmoji")}
          </button>
        </div>
      </PopoverContent>
    </Popover>
  )
}
