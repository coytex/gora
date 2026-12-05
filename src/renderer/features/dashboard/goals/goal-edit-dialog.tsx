"use client"

import { useEffect, useMemo, useState } from "react"
import { useT } from "../../../lib/i18n"
import { cn } from "../../../lib/utils"
import { Button } from "../../../components/ui/button"
import { Input } from "../../../components/ui/input"
import { Textarea } from "../../../components/ui/textarea"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../../../components/ui/dialog"
import { ColorPicker } from "../../../components/ui/color-picker"
import { DatePicker } from "../../../components/ui/date-picker"
import { NumberInput } from "../../../components/ui/number-input"
import { SegmentedControl } from "../../../components/ui/segmented-control"
import { EmojiPicker } from "./goal-bits"
import { GOAL_ACCENT, GOAL_STATUSES, categorySuggestions, defaultCategories, goalColor, isGoalStatus, progressModeLabel, statusLabel, toDate, type GoalProgressMode, type GoalStatus } from "./goal-helpers"
import type { GoalSummary } from "./goal-types"
import type { GoalMutations } from "./use-goal-mutations"

export type GoalFormState = {
  title: string
  description: string
  emoji: string | null
  category: string
  color: string | null
  deadline: Date | null
  progressMode: GoalProgressMode
  targetValue: number | null
  currentValue: number | null
  unit: string
  manualProgress: number
  status: GoalStatus
  milestonesText: string
}

export function emptyGoalForm(initialTitle = ""): GoalFormState {
  return {
    title: initialTitle,
    description: "",
    emoji: null,
    category: "",
    color: GOAL_ACCENT,
    deadline: null,
    progressMode: "manual",
    targetValue: null,
    currentValue: 0,
    unit: "",
    manualProgress: 0,
    status: "active",
    milestonesText: "",
  }
}

export function goalToForm(goal: GoalSummary): GoalFormState {
  return {
    title: goal.title,
    description: goal.description ?? "",
    emoji: goal.emoji ?? null,
    category: goal.category ?? "",
    color: goalColor(goal.color),
    deadline: toDate(goal.deadline),
    progressMode: (["value", "manual", "steps", "habits"].includes(goal.progressMode) ? goal.progressMode : "manual") as GoalProgressMode,
    targetValue: goal.targetValue,
    currentValue: goal.currentValue,
    unit: goal.unit ?? "",
    manualProgress: goal.manualProgress ?? 0,
    status: isGoalStatus(goal.status) ? goal.status : "active",
    milestonesText: "",
  }
}

/** Form → API payload (shared by create and update). */
export function formToPayload(f: GoalFormState) {
  return {
    title: f.title.trim(),
    description: f.description.trim() || null,
    emoji: f.emoji?.trim() || null,
    category: f.category.trim() || null,
    color: f.color,
    deadline: f.deadline ? new Date(f.deadline.getFullYear(), f.deadline.getMonth(), f.deadline.getDate(), 12).getTime() : null,
    progressMode: f.progressMode,
    targetValue: f.targetValue,
    currentValue: f.currentValue ?? 0,
    unit: f.unit.trim() || null,
    manualProgress: f.progressMode === "manual" ? Math.round(f.manualProgress) : null,
    status: f.status,
  }
}

export function parseMilestoneLines(text: string): string[] {
  return text
    .split("\n")
    .map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "").trim())
    .filter(Boolean)
}

type Props = {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** null → create */
  goal: GoalSummary | null
  initialTitle?: string
  allGoals: GoalSummary[]
  m: GoalMutations
  onCreated?: (goal: GoalSummary) => void
}

export function GoalEditDialog({ open, onOpenChange, goal, initialTitle, allGoals, m, onCreated }: Props) {
  const t = useT()
  const statusOptions = GOAL_STATUSES.map((s) => ({ value: s, label: statusLabel(s, t) }))
  const modeOptions = (["value", "manual", "steps", "habits"] as const).map((v) => ({ value: v, label: progressModeLabel(v, t) }))
  const [form, setForm] = useState<GoalFormState>(() => (goal ? goalToForm(goal) : emptyGoalForm(initialTitle)))
  const set = <K extends keyof GoalFormState>(key: K, value: GoalFormState[K]) => setForm((f) => ({ ...f, [key]: value }))

  // Reset only when the dialog opens or targets another goal — not on every list refetch.
  const goalId = goal?.id ?? null
  useEffect(() => {
    if (open) setForm(goal ? goalToForm(goal) : emptyGoalForm(initialTitle))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, goalId, initialTitle])

  const suggestions = useMemo(() => categorySuggestions(allGoals, defaultCategories(t)), [allGoals, t])
  const isEdit = !!goal
  const saving = m.create.isPending || m.update.isPending
  const canSave = form.title.trim().length > 0 && !saving

  const submit = () => {
    if (!canSave) return
    const payload = formToPayload(form)
    if (isEdit) {
      m.update.mutate({ id: goal.id, ...payload }, { onSuccess: () => onOpenChange(false) })
    } else {
      const milestones = parseMilestoneLines(form.milestonesText)
      m.create.mutate(
        { ...payload, milestones: milestones.length ? milestones : undefined },
        {
          onSuccess: (res) => {
            onOpenChange(false)
            onCreated?.(res.goal)
          },
        },
      )
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="goal-edit-dialog w-[640px] gap-0 p-0"
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === "Enter") { e.preventDefault(); submit() }
        }}
      >
        <DialogHeader className="px-6 pt-5 pb-3">
          <DialogTitle className="text-lead font-medium">{isEdit ? t("goals.edit.titleEdit") : t("goals.edit.titleNew")}</DialogTitle>
          <DialogDescription className="text-caption text-ink-secondary">
            {isEdit ? t("goals.edit.descriptionEdit") : t("goals.edit.descriptionNew")}
          </DialogDescription>
        </DialogHeader>

        <div className="max-h-[70vh] space-y-5 overflow-y-auto px-6 pb-5">
          {/* emoji + title */}
          <div className="flex items-start gap-3">
            <EmojiPicker value={form.emoji} onChange={(e) => set("emoji", e)} color={form.color} />
            <div className="min-w-0 flex-1 space-y-2">
              <Input
                value={form.title}
                onChange={(e) => set("title", e.target.value)}
                placeholder={t("goals.edit.titlePlaceholder")}
                className="h-10 text-lead font-medium"
                autoFocus
                maxLength={500}
                onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); submit() } }}
                aria-label={t("goals.edit.nameLabel")}
              />
              <div className="flex items-center gap-2">
                <ColorPicker value={form.color} onChange={(c) => set("color", c)} size="sm" aria-label={t("goals.edit.colorLabel")} />
                <Input
                  value={form.category}
                  onChange={(e) => set("category", e.target.value)}
                  placeholder={t("goals.edit.category")}
                  className="h-7 flex-1"
                  maxLength={100}
                  aria-label={t("goals.edit.category")}
                />
              </div>
              {suggestions.length ? (
                <div className="goal-chip-row">
                  {suggestions.slice(0, 8).map((c) => (
                    <button
                      key={c}
                      type="button"
                      className={cn("goal-chip", form.category.trim().toLowerCase() === c.toLowerCase() && "is-selected")}
                      onClick={() => set("category", form.category.trim().toLowerCase() === c.toLowerCase() ? "" : c)}
                    >
                      {c}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          </div>

          {/* why */}
          <div>
            <label className="goal-field-label" htmlFor="goal-why">{t("goals.edit.why")}</label>
            <Textarea
              id="goal-why"
              value={form.description}
              onChange={(e) => set("description", e.target.value)}
              placeholder={t("goals.edit.whyPlaceholder")}
              className="min-h-[72px] resize-none text-caption"
              maxLength={20_000}
            />
          </div>

          {/* deadline + status */}
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <span className="goal-field-label">{t("goals.edit.deadline")}</span>
              <DatePicker value={form.deadline} onChange={(d) => set("deadline", d)} clearable placeholder={t("goals.edit.noDeadline")} className="w-full" />
            </div>
            {isEdit ? (
              <div>
                <span className="goal-field-label">{t("goals.edit.status")}</span>
                <SegmentedControl options={statusOptions} value={form.status} onChange={(s) => set("status", s)} size="sm" fullWidth aria-label={t("goals.edit.status")} />
              </div>
            ) : null}
          </div>

          {/* progress */}
          <div className="rounded-lg border border-hairline-strong p-4">
            <div className="flex items-center justify-between gap-3">
              <span className="goal-field-label mb-0">{t("goals.edit.measure")}</span>
              <SegmentedControl options={modeOptions} value={form.progressMode} onChange={(v) => set("progressMode", v)} size="sm" aria-label={t("goals.edit.modeLabel")} />
            </div>

            {form.progressMode === "value" ? (
              <div className="mt-3 grid gap-3 sm:grid-cols-3">
                <div>
                  <span className="goal-field-label">{t("goals.edit.current")}</span>
                  <NumberInput value={form.currentValue} onChange={(n) => set("currentValue", n ?? 0)} min={0} step={1} aria-label={t("goals.edit.currentValue")} />
                </div>
                <div>
                  <span className="goal-field-label">{t("goals.edit.target")}</span>
                  <NumberInput value={form.targetValue} onChange={(n) => set("targetValue", n)} min={0} step={1} allowEmpty placeholder="24" aria-label={t("goals.edit.targetValue")} />
                </div>
                <div>
                  <span className="goal-field-label">{t("goals.edit.unit")}</span>
                  <Input value={form.unit} onChange={(e) => set("unit", e.target.value)} placeholder={t("goals.edit.unitPlaceholder")} maxLength={50} aria-label={t("goals.edit.unit")} />
                </div>
              </div>
            ) : null}

            {form.progressMode === "manual" ? (
              <div className="mt-3">
                <div className="mb-2 flex items-center justify-between text-meta text-ink-secondary">
                  <span>{t("goals.edit.manualHint")}</span>
                  <span className="font-medium tabular-nums text-foreground">{Math.round(form.manualProgress)}%</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={1}
                  value={form.manualProgress}
                  onChange={(e) => set("manualProgress", Number(e.target.value))}
                  className="goal-slider is-lg"
                  style={{ "--goal-slider-pct": `${form.manualProgress}%`, "--goal-color": goalColor(form.color) } as React.CSSProperties}
                  aria-label={t("goals.progress.sliderLabel")}
                />
              </div>
            ) : null}

            {form.progressMode === "steps" ? (
              <div className="mt-3">
                {isEdit ? (
                  <p className="text-caption text-ink-secondary">
                    {goal ? t("goals.edit.stepsHelpNow", { done: goal.steps.done, total: goal.steps.total }) : t("goals.edit.stepsHelp")}
                  </p>
                ) : (
                  <>
                    <span className="goal-field-label">{t("goals.edit.firstSteps")}</span>
                    <Textarea
                      value={form.milestonesText}
                      onChange={(e) => set("milestonesText", e.target.value)}
                      placeholder={t("goals.edit.stepsPlaceholder")}
                      className="min-h-[80px] resize-none text-caption"
                    />
                  </>
                )}
              </div>
            ) : null}

            {form.progressMode === "habits" ? (
              <p className="mt-3 text-caption text-ink-secondary">
                {t("goals.edit.habitsHelp")}
              </p>
            ) : null}
          </div>
        </div>

        <DialogFooter className="border-t border-hairline-strong px-6 py-3">
          <span className="mr-auto text-meta text-muted-foreground">{t("goals.edit.saveHint")}</span>
          <Button type="button" variant="ghost" size="sm" onClick={() => onOpenChange(false)}>{t("common.cancel")}</Button>
          <Button type="button" size="sm" disabled={!canSave} onClick={submit}>
            {isEdit ? t("common.save") : t("goals.edit.create")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
