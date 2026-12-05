"use client"

import { useEffect, useRef, useState } from "react"
import { cn } from "../../../lib/utils"
import { useT } from "../../../lib/i18n"
import { NumberInput } from "../../../components/ui/number-input"
import { GoalBar } from "./goal-bits"
import { goalColor, progressCaption } from "./goal-helpers"
import type { GoalSummary } from "./goal-types"
import type { GoalMutations } from "./use-goal-mutations"

type Props = {
  goal: GoalSummary
  m: GoalMutations
  /** "card": compact, caption opens an input. "panel": editors always visible. */
  variant: "card" | "panel"
}

/** Manual-mode slider — local value while dragging, commit on release. */
function ManualSlider({ goal, m, size }: { goal: GoalSummary; m: GoalMutations; size: "md" | "lg" }) {
  const t = useT()
  const [local, setLocal] = useState<number>(goal.manualProgress ?? 0)
  const dragging = useRef(false)
  useEffect(() => { if (!dragging.current) setLocal(goal.manualProgress ?? 0) }, [goal.manualProgress])
  const commit = (v: number) => {
    dragging.current = false
    if (v !== (goal.manualProgress ?? 0)) m.update.mutate({ id: goal.id, manualProgress: v })
  }
  return (
    <input
      type="range"
      min={0}
      max={100}
      step={1}
      value={local}
      aria-label={t("goals.progress.sliderLabel")}
      className={cn("goal-slider", size === "lg" && "is-lg")}
      style={{ "--goal-slider-pct": `${local}%`, "--goal-color": goalColor(goal.color) } as React.CSSProperties}
      onPointerDown={() => { dragging.current = true }}
      onChange={(e) => setLocal(Number(e.target.value))}
      onPointerUp={(e) => commit(Number((e.target as HTMLInputElement).value))}
      onKeyUp={(e) => { if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"].includes(e.key)) commit(local) }}
      onBlur={() => commit(local)}
      onClick={(e) => e.stopPropagation()}
    />
  )
}

function ValueInput({ goal, m, autoFocus, onDone, size }: { goal: GoalSummary; m: GoalMutations; autoFocus?: boolean; onDone?: () => void; size: "sm" | "md" }) {
  const t = useT()
  const [value, setValue] = useState<number | null>(goal.currentValue)
  const inputRef = useRef<HTMLInputElement>(null)
  useEffect(() => setValue(goal.currentValue), [goal.currentValue])
  useEffect(() => {
    if (autoFocus) { inputRef.current?.focus(); inputRef.current?.select() }
  }, [autoFocus])
  const commit = () => {
    const v = value ?? 0
    if (v !== goal.currentValue) m.update.mutate({ id: goal.id, currentValue: v })
    onDone?.()
  }
  return (
    <div
      className="flex items-center gap-2"
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === "Enter") { e.preventDefault(); commit() }
        if (e.key === "Escape") { setValue(goal.currentValue); onDone?.() }
      }}
    >
      <NumberInput
        value={value}
        onChange={setValue}
        min={0}
        step={1}
        size={size}
        suffix={goal.unit?.trim() || undefined}
        aria-label={t("goals.progress.currentValue")}
        className={size === "sm" ? "w-[152px]" : "w-[192px]"}
        onBlur={commit}
        ref={inputRef}
      />
      {goal.targetValue != null ? (
        <span className="text-meta text-muted-foreground tabular-nums">{t("goals.progress.ofTarget", { target: String(goal.targetValue) })}</span>
      ) : null}
    </div>
  )
}

export function GoalProgressEditor({ goal, m, variant }: Props) {
  const t = useT()
  const [editing, setEditing] = useState(false)
  const caption = progressCaption(goal, t)
  const locked = goal.status === "done"
  const color = goalColor(goal.color)

  if (variant === "panel") {
    return (
      <div className="space-y-2">
        {goal.progressMode === "manual" && !locked ? (
          <ManualSlider goal={goal} m={m} size="lg" />
        ) : (
          <GoalBar value={goal.progress} color={color} size="lg" />
        )}
        <div className="flex items-center justify-between gap-3">
          {goal.progressMode === "value" && !locked ? (
            <ValueInput goal={goal} m={m} size="md" />
          ) : (
            <span className="text-body text-muted-foreground tabular-nums">{caption}</span>
          )}
          <span className={cn("goal-pct is-lg", goal.progress == null && "is-muted")}>
            {goal.progress == null ? "—" : `${goal.progress}%`}
          </span>
        </div>
      </div>
    )
  }

  // No progress yet: no «0 / N» and «0%» on the card — one quiet way to start.
  if (!goal.progress && goal.progressMode !== "manual" && !locked) {
    if (goal.progressMode !== "value") return null
    return editing ? (
      <ValueInput goal={goal} m={m} size="sm" autoFocus onDone={() => setEditing(false)} />
    ) : (
      <button
        type="button"
        className="rounded-sm px-1 -mx-1 text-meta text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        onClick={(e) => { e.stopPropagation(); setEditing(true) }}
      >
        {t("goals.progress.mark")}
      </button>
    )
  }

  return (
    <div className="space-y-1">
      <div className="goal-progress-row">
        {goal.progressMode === "manual" && !locked ? (
          <ManualSlider goal={goal} m={m} size="md" />
        ) : (
          <GoalBar value={goal.progress} color={color} />
        )}
        <span className={cn("goal-pct", goal.progress == null && "is-muted")}>
          {goal.progress == null ? "—" : `${goal.progress}%`}
        </span>
      </div>
      {goal.progressMode === "value" && !locked ? (
        editing ? (
          <ValueInput goal={goal} m={m} size="sm" autoFocus onDone={() => setEditing(false)} />
        ) : (
          <button
            type="button"
            className="rounded-sm px-1 -mx-1 text-meta text-muted-foreground tabular-nums transition-colors hover:bg-accent hover:text-foreground"
            onClick={(e) => { e.stopPropagation(); setEditing(true) }}
            title={t("goals.progress.editValue")}
          >
            {caption}
          </button>
        )
      ) : (
        <span className="block text-meta text-muted-foreground tabular-nums">{caption}</span>
      )}
    </div>
  )
}
