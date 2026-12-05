"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { AnimatePresence, motion, useReducedMotion } from "motion/react"
import { toast } from "sonner"
import { QuitHabits } from "./quit-habits"
import { translate, useT } from "../../../lib/i18n"
import { cn } from "../../../lib/utils"
import { SegmentedControl } from "../../../components/ui/segmented-control"
import { DashboardHeader } from "../dashboard-header"
import { GoalDetailPanel } from "../goals/goal-detail-panel"
import { GoalEditDialog } from "../goals/goal-edit-dialog"
import { mergeReorder } from "../goals/goal-helpers"
import type { GoalSummary } from "../goals/goal-types"
import { useGoalMutations } from "../goals/use-goal-mutations"
import { ConfettiBurst } from "../today/confetti-burst"
import { GoalGroup } from "./goal-group"
import {
  allHabits,
  applyFilter,
  emptyLine,
  filterOptions,
  flattenGroups,
  habitGroups,
  linkCandidates,
  moveHabit,
  nudgeHabit,
  type DropTarget,
} from "./growth-helpers"
import { LOOSE, type GrowthData, type GrowthFilter, type GrowthHabit } from "./growth-types"
import { AddHabitRow, HabitRow, type GoalOption } from "./habit-row"
import { HabitSheet } from "./habit-sheet"
import { useGrowthDrag } from "./use-growth-drag"
import { useGrowthInvalidate, useGrowthMutations, useGrowthQuery, type GrowthInput } from "./use-growth"
import "../goals/goals.css"
import "./growth.css"

const FILTER_KEY = "gora.growth.filter"

function readFilter(): GrowthFilter {
  try {
    const v = localStorage.getItem(FILTER_KEY)
    return v === "active" || v === "paused" || v === "done" ? v : "active"
  } catch {
    return "active"
  }
}

function toYmd(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`
}

function dayRange(now: Date): GrowthInput {
  const start = new Date(now)
  start.setHours(0, 0, 0, 0)
  const end = new Date(now)
  end.setHours(23, 59, 59, 999)
  return { today: toYmd(now), startMs: start.getTime(), endMs: end.getTime() }
}

/** The local day key, refreshed at midnight and on focus. */
function useDayKey(): string {
  const [dayKey, setDayKey] = useState(() => toYmd(new Date()))
  useEffect(() => {
    const refresh = () => setDayKey(toYmd(new Date()))
    const current = new Date()
    const nextMidnight = new Date(current.getFullYear(), current.getMonth(), current.getDate() + 1, 0, 0, 1)
    const timer = setTimeout(refresh, nextMidnight.getTime() - current.getTime())
    window.addEventListener("focus", refresh)
    return () => {
      clearTimeout(timer)
      window.removeEventListener("focus", refresh)
    }
  }, [dayKey])
  return dayKey
}

type DialogState = { open: false } | { open: true; goal: GoalSummary | null; initialTitle?: string }
type SheetState = { habit: GrowthHabit; goalId: string | null } | null

const EMPTY: GrowthData = { goals: [], looseHabits: [], today: { done: 0, total: 0 } }

/**
 * Growth: goals as the top level, each with its habits as rows; unlinked
 * habits in the «Just habits» block at the bottom. One sheet, hairline rules, the
 * app primary as the only accent. Settings live in menus and sheets.
 */
export function GrowthView() {
  const t = useT()
  const reduced = useReducedMotion()
  const dayKey = useDayKey()
  const now = useMemo(() => new Date(), [dayKey]) // eslint-disable-line react-hooks/exhaustive-deps -- per day
  const range = useMemo(() => dayRange(now), [now])

  const query = useGrowthQuery(range)
  const data = query.data ?? EMPTY
  const invalidateGrowth = useGrowthInvalidate()

  // Hub (or another window) changed life data → refresh.
  useEffect(() => {
    const api = window.desktopApi as { onLifeChanged?: (cb: () => void) => () => void }
    if (!api?.onLifeChanged) return
    return api.onLifeChanged(() => invalidateGrowth())
  }, [invalidateGrowth])

  const [filter, setFilter] = useState<GrowthFilter>(readFilter)
  useEffect(() => { try { localStorage.setItem(FILTER_KEY, filter) } catch { /* ignore */ } }, [filter])

  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [dialog, setDialog] = useState<DialogState>({ open: false })
  const [sheet, setSheet] = useState<SheetState>(null)
  const [newGoalOpen, setNewGoalOpen] = useState(false)
  const [newGoalTitle, setNewGoalTitle] = useState("")
  const [confetti, setConfetti] = useState(0)

  // ── goal mutations (the shared hook) + a one-accent celebration ────────
  const celebrate = useCallback((goal: GoalSummary, opts: { markDone: () => void }) => {
    setConfetti((n) => n + 1)
    if (goal.status === "done") toast(translate("goals.growthView.celebrate.done", { title: goal.title }), { duration: 2600 })
    else toast(translate("goals.growthView.celebrate.full", { title: goal.title }), { duration: 6000, action: { label: translate("goals.menu.markDone"), onClick: opts.markDone } })
  }, [])
  const gm = useGoalMutations(celebrate, { alsoInvalidate: invalidateGrowth })
  const m = useGrowthMutations(range, { onAllDone: () => setConfetti((n) => n + 1) })

  const goals = data.goals
  const view = useMemo(() => {
    const filtered = applyFilter(data, filter)
    const hide = (h: GrowthHabit) => !m.hiddenIds.has(h.id)
    return { goals: filtered.goals.map((g) => ({ ...g, habits: g.habits.filter(hide) })), loose: filtered.loose.filter(hide) }
  }, [data, filter, m.hiddenIds])
  const goalOptions: GoalOption[] = useMemo(
    () => goals.filter((g) => g.status === "active" || g.status === "paused").map((g) => ({ id: g.id, title: g.title, emoji: g.emoji ?? null })),
    [goals],
  )
  const empty = emptyLine(filter, view, t)

  // Drop the selection when the goal disappears.
  useEffect(() => {
    if (selectedId && !query.isLoading && !goals.some((g) => g.id === selectedId)) setSelectedId(null)
  }, [goals, selectedId, query.isLoading])

  // Esc closes the detail pane when focus isn't in a field or overlay.
  useEffect(() => {
    if (!selectedId) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || dialog.open || sheet) return
      const el = document.activeElement as HTMLElement | null
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable)) return
      if (document.querySelector("[role=dialog], [role=menu], [data-radix-popper-content-wrapper]")) return
      setSelectedId(null)
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [selectedId, dialog.open, sheet])

  const openEdit = useCallback((goal: GoalSummary) => setDialog({ open: true, goal }), [])
  const openCreate = useCallback((initialTitle?: string) => setDialog({ open: true, goal: null, initialTitle }), [])

  const revealCreated = useCallback((goal: GoalSummary) => {
    setSelectedId(goal.id)
    setFilter(goal.status === "paused" ? "paused" : "active")
  }, [])

  const quickCreateGoal = () => {
    const title = newGoalTitle.trim()
    if (!title || gm.create.isPending) return
    gm.create.mutate(
      { title, status: filter === "paused" ? "paused" : "active" },
      { onSuccess: (res) => { setNewGoalTitle(""); setNewGoalOpen(false); revealCreated(res.goal) } },
    )
  }

  // ── moves: drag, menu, keyboard all end in one place ───────────────────
  const commitHabitMove = useCallback(
    (habitId: string, target: DropTarget) => {
      const groups = habitGroups(data)
      // `target.index` counts the rows on screen (the filter may hide some);
      // land before the same visible neighbour in the full group.
      const visibleRows = (target.group === LOOSE ? view.loose : view.goals.find((g) => g.id === target.group)?.habits ?? []).filter((h) => h.id !== habitId)
      const full = groups.find((g) => g.id === target.group)?.habitIds.filter((id) => id !== habitId) ?? []
      const before = visibleRows[target.index]
      const index = before ? Math.max(0, full.indexOf(before.id)) : full.length
      const result = moveHabit(groups, habitId, { group: target.group, index })
      if (result.changedGroup) m.linkHabit.mutate({ habitId, goalId: target.group === LOOSE ? null : target.group })
      if (result.changedOrder) m.reorder.mutate({ ids: flattenGroups(result.groups) })
    },
    [data, view, m],
  )
  /** Menu and picker moves say where the habit went, with «Undo» — same words as the phone. */
  const linkToGoal = useCallback(
    (habitId: string, goalId: string | null) => {
      const from = data.goals.find((g) => g.habits.some((h) => h.id === habitId))?.id ?? null
      if (from === goalId) return
      const target = goalId ? data.goals.find((g) => g.id === goalId)?.title : null
      m.linkHabit.mutate(
        { habitId, goalId },
        {
          onSuccess: () =>
            toast(target ? translate("goals.growthView.movedTo", { goal: target }) : translate("goals.growthView.nowLoose"), {
              duration: 5000,
              action: { label: translate("goals.growthView.undo"), onClick: () => m.linkHabit.mutate({ habitId, goalId: from }) },
            }),
        },
      )
    },
    [data, m],
  )
  const nudge = useCallback(
    (habitId: string, delta: -1 | 1) => {
      const result = nudgeHabit(habitGroups(data), habitId, delta)
      if (result.changedOrder) m.reorder.mutate({ ids: flattenGroups(result.groups) })
    },
    [data, m],
  )
  const commitGoalMove = useCallback(
    (goalId: string, index: number) => {
      const visible = view.goals.map((g) => g.id)
      if (!visible.includes(goalId)) return
      // `index` counts blocks without the dragged one; re-insert at that slot.
      const order = visible.filter((id) => id !== goalId)
      order.splice(Math.max(0, Math.min(index, order.length)), 0, goalId)
      if (order.join("|") === visible.join("|")) return
      gm.reorder.mutate({ ids: mergeReorder(goals.map((g) => g.id), order) })
    },
    [view.goals, goals, gm],
  )

  const rootRef = useRef<HTMLDivElement>(null)
  const scrollerRef = useRef<HTMLDivElement>(null)
  const { drag, start: startDrag } = useGrowthDrag(rootRef, scrollerRef, { onDropHabit: commitHabitMove, onDropGoal: commitGoalMove })

  // ── render helpers ─────────────────────────────────────────────────────
  const rows = (habits: GrowthHabit[], goalId: string | null) => {
    const group = goalId ?? LOOSE
    const dropIndex = drag?.kind === "habit" && drag.target?.group === group ? drag.target.index : null
    const visible = habits.filter((h) => h.id !== drag?.id || drag?.kind !== "habit")
    const items: React.ReactNode[] = []
    habits.forEach((habit, i) => {
      const visibleIndex = visible.indexOf(habit)
      if (dropIndex != null && visibleIndex === dropIndex) items.push(<li key="drop" className="growth-dropline" aria-hidden="true" />)
      items.push(
        <HabitRow
          key={habit.id}
          habit={habit}
          goalId={goalId}
          goals={goalOptions}
          now={now}
          canUp={i > 0}
          canDown={i < habits.length - 1}
          dragging={drag?.kind === "habit" && drag.id === habit.id}
          onToggle={() => m.toggle(habit.id)}
          onEdit={() => setSheet({ habit, goalId })}
          onMove={(to) => linkToGoal(habit.id, to)}
          onNudge={(delta) => nudge(habit.id, delta)}
          onPause={(paused) => m.setPaused.mutate({ id: habit.id, paused })}
          onArchive={() => m.archive.mutate({ id: habit.id, archived: true })}
          onDelete={() => void m.removeHabit(habit)}
          onGrip={(e) => startDrag("habit", habit.id, habit.name, e)}
        />,
      )
    })
    if (dropIndex != null && dropIndex >= visible.length) items.push(<li key="drop" className="growth-dropline" aria-hidden="true" />)
    return <ul className="growth-rows">{items}</ul>
  }

  const goalDrop = drag?.kind === "goal" ? drag.target?.index ?? null : null
  const goalsWithoutDragged = view.goals.filter((g) => !(drag?.kind === "goal" && drag.id === g.id))
  const showLoose = filter !== "done" && (filter === "active" || view.loose.length > 0)

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden">
      <DashboardHeader title={t("goals.growthView.title")} />

      <div ref={rootRef} className={cn("growth-root", drag && "growth-root--dragging")}>
        <div ref={scrollerRef} className="growth-page">
          <div className="growth-sheet">
            <motion.header
              className="growth-masthead"
              initial={reduced ? false : { opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.2, ease: [0.2, 0, 0, 1] }}
            >
              <h1 className="growth-title">{t("goals.growthView.title")}</h1>
            </motion.header>

            <div className="growth-toolbar">
              <SegmentedControl size="sm" value={filter} onChange={setFilter} aria-label={t("goals.growthView.filter")} options={filterOptions(t)} />
              <button type="button" className="growth-link" onClick={() => setNewGoalOpen((v) => !v)} aria-expanded={newGoalOpen}>
                {t("goals.growthView.addGoal")}
              </button>
            </div>

            {newGoalOpen ? (
              <div className="growth-inline">
                <input
                  autoFocus
                  className="growth-inline-input"
                  value={newGoalTitle}
                  onChange={(e) => setNewGoalTitle(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") { e.preventDefault(); quickCreateGoal() }
                    if (e.key === "Escape") { setNewGoalTitle(""); setNewGoalOpen(false) }
                  }}
                  placeholder={t("goals.growthView.newGoal")}
                  maxLength={500}
                  aria-label={t("goals.growthView.newGoal")}
                  disabled={gm.create.isPending}
                />
                <span className="growth-inline-hint">{t("goals.growthView.createHint")}</span>
                <button type="button" className="growth-link" onClick={() => { openCreate(newGoalTitle.trim() || undefined); setNewGoalTitle(""); setNewGoalOpen(false) }}>
                  {t("goals.growthView.details")}
                </button>
              </div>
            ) : null}

            {query.isLoading && !query.data ? (
              <div aria-busy="true">
                <div className="growth-skeleton growth-skeleton--title" />
                <div className="growth-skeleton growth-skeleton--row" />
                <div className="growth-skeleton growth-skeleton--row" />
              </div>
            ) : query.isError && !query.data ? (
              <div className="growth-empty">
                <p className="growth-empty-line">{t("goals.growthView.loadFailed")}</p>
                <div className="growth-empty-actions">
                  <button type="button" className="growth-link" onClick={() => void query.refetch()}>{t("common.retry")}</button>
                </div>
              </div>
            ) : (
              <>
                {empty ? (
                  <div className="growth-empty">
                    <p className="growth-empty-line">{empty}</p>
                    {filter !== "done" ? (
                      <div className="growth-empty-actions">
                        <button type="button" className="growth-link" onClick={() => setNewGoalOpen(true)}>{t("goals.growthView.addGoal")}</button>
                      </div>
                    ) : null}
                  </div>
                ) : null}

                <div className="growth-groups" data-growth-goals>
                  {view.goals.map((goal) => (
                    <GoalBlock
                      key={goal.id}
                      goal={goal}
                      before={goalDrop != null && goalDrop === goalsWithoutDragged.indexOf(goal)}
                      gm={gm}
                      target={drag?.kind === "habit" && drag.target?.group === goal.id}
                      dragging={drag?.kind === "goal" && drag.id === goal.id}
                      onOpen={(id) => setSelectedId((cur) => (cur === id ? null : id))}
                      onEdit={openEdit}
                      onGrip={(e) => startDrag("goal", goal.id, goal.title, e)}
                    >
                      {rows(goal.habits, goal.id)}
                      {goal.status !== "done" && goal.status !== "cancelled" ? (
                        <AddHabitRow
                          quiet
                          creating={m.creating}
                          onCreate={(name) => m.createHabit(name, goal.id)}
                          candidates={linkCandidates(data, goal.id, m.hiddenIds)}
                          onLink={(c) => linkToGoal(c.habit.id, goal.id)}
                        />
                      ) : null}
                    </GoalBlock>
                  ))}
                  {goalDrop != null && goalDrop >= goalsWithoutDragged.length ? <div className="growth-dropline" aria-hidden="true" /> : null}
                </div>

                {showLoose ? (
                  <section
                    className={cn("growth-group growth-loose", drag?.kind === "habit" && drag.target?.group === LOOSE && "growth-group--target")}
                    data-growth-group={LOOSE}
                    aria-label={t("goals.growthView.looseHabits")}
                  >
                    {view.goals.length || view.loose.length ? <h2 className="growth-runhead">{t("goals.growthView.looseHabits")}</h2> : null}
                    {rows(view.loose, null)}
                    {filter === "active" ? <AddHabitRow quiet={view.loose.length > 0} creating={m.creating} onCreate={(name) => m.createHabit(name, null)} /> : null}
                  </section>
                ) : null}
                {filter === "active" ? <QuitHabits onChanged={invalidateGrowth} /> : null}
              </>
            )}
          </div>
        </div>

        <AnimatePresence initial={false}>
          {selectedId ? (
            <motion.div
              key={selectedId}
              className="flex min-h-0 shrink-0"
              initial={reduced ? false : { x: 24, opacity: 0 }}
              animate={{ x: 0, opacity: 1 }}
              exit={reduced ? undefined : { x: 24, opacity: 0 }}
              transition={{ duration: 0.2, ease: [0.2, 0, 0, 1] }}
            >
              <GoalDetailPanel goalId={selectedId} m={gm} onClose={() => setSelectedId(null)} onEdit={openEdit} />
            </motion.div>
          ) : null}
        </AnimatePresence>
      </div>

      {drag ? (
        <div className="growth-ghost" style={{ left: drag.x, top: drag.y }} aria-hidden="true">
          {drag.label}
        </div>
      ) : null}

      <GoalEditDialog
        open={dialog.open}
        onOpenChange={(open) => { if (!open) setDialog({ open: false }) }}
        goal={dialog.open ? (goals.find((g) => g.id === dialog.goal?.id) ?? dialog.goal) : null}
        initialTitle={dialog.open ? dialog.initialTitle : undefined}
        allGoals={goals}
        m={gm}
        onCreated={revealCreated}
      />

      {sheet ? (
        <HabitSheet
          key={sheet.habit.id}
          habit={allHabits(data).find((h) => h.id === sheet.habit.id) ?? sheet.habit}
          goalId={sheet.goalId}
          goals={goalOptions}
          m={m}
          onClose={() => setSheet(null)}
        />
      ) : null}

      <ConfettiBurst burst={confetti} />
    </div>
  )
}

/** A goal group with the drop line for goal reordering above it. */
function GoalBlock({ before, ...rest }: { before: boolean } & Parameters<typeof GoalGroup>[0]) {
  return (
    <>
      {before ? <div className="growth-dropline" aria-hidden="true" /> : null}
      <GoalGroup {...rest} />
    </>
  )
}
