"use client"

import { useEffect, useRef, useState, type KeyboardEvent } from "react"
import { AnimatePresence, Reorder, motion, useDragControls, useReducedMotion } from "motion/react"
import {
  Calendar,
  Check,
  CheckSquare2,
  Clock,
  GripVertical,
  History,
  MoreHorizontal,
  Pencil,
  Repeat,
  Trash2,
  X,
} from "../../../icons/gora"
import { formatDate, useT } from "../../../lib/i18n"
import { trpc } from "../../../lib/trpc"
import { cn } from "../../../lib/utils"
import { Calendar as CalendarGrid } from "../../../components/ui/date-picker"
import { DropdownMenu, DropdownMenuTrigger } from "../../../components/ui/dropdown-menu"
import { Popover, PopoverContent, PopoverTrigger } from "../../../components/ui/popover"
import { Skeleton } from "../../../components/ui/skeleton"
import { GoalDeadline, GoalEmoji, GoalStatusBadge, InlineTitle } from "./goal-bits"
import { daysUntil, eventLabel, formatShortDate, goalColor, linkKindLabel, relativeTime } from "./goal-helpers"
import { GoalLinkPicker } from "./goal-link-picker"
import { GoalDropdownContent, goalActions } from "./goal-menu"
import { GoalProgressEditor } from "./goal-progress-editor"
import type { GoalDetail, GoalLink, GoalLinkKind, GoalMilestone, GoalSummary } from "./goal-types"
import type { GoalMutations } from "./use-goal-mutations"

type Props = {
  goalId: string
  m: GoalMutations
  onClose: () => void
  onEdit: (goal: GoalSummary) => void
}

// ── milestones ───────────────────────────────────────────────────────────

function MilestoneDue({ milestone, m }: { milestone: GoalMilestone; m: GoalMutations }) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const due = milestone.dueDate ? new Date(milestone.dueDate) : null
  const days = due ? daysUntil(due) : null
  const overdue = !milestone.done && days != null && days < 0
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className={cn("goal-milestone-due", !due && "is-empty", overdue && "is-overdue")}
          title={due ? t("goals.detail.milestone.dueEdit") : t("goals.detail.milestone.dueSet")}
          onClick={(e) => e.stopPropagation()}
        >
          <Calendar />
          {due ? formatShortDate(due, new Date(), t) : t("goals.detail.milestone.dueShort")}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-auto p-2">
        <CalendarGrid
          value={due}
          onSelect={(d) => {
            m.milestoneUpdate.mutate({ id: milestone.id, dueDate: new Date(d.getFullYear(), d.getMonth(), d.getDate(), 12).getTime() })
            setOpen(false)
          }}
        />
        {due ? (
          <button
            type="button"
            className="mt-1 w-full rounded-md px-2 py-1 text-left text-meta text-muted-foreground hover:bg-accent hover:text-foreground"
            onClick={() => { m.milestoneUpdate.mutate({ id: milestone.id, dueDate: null }); setOpen(false) }}
          >
            {t("goals.detail.milestone.dueClear")}
          </button>
        ) : null}
      </PopoverContent>
    </Popover>
  )
}

function MilestoneRow({ milestone, m, color, onDragEnd }: { milestone: GoalMilestone; m: GoalMutations; color: string | null; onDragEnd: () => void }) {
  const t = useT()
  const controls = useDragControls()
  const [dragging, setDragging] = useState(false)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(milestone.title)
  const inputRef = useRef<HTMLInputElement>(null)
  const done = !!milestone.done

  useEffect(() => { if (!editing) setDraft(milestone.title) }, [milestone.title, editing])
  useEffect(() => { if (editing) { inputRef.current?.focus(); inputRef.current?.select() } }, [editing])

  const toggle = () => {
    m.milestoneUpdate.mutate({ id: milestone.id, done: !done })
  }
  const commit = () => {
    const text = draft.trim()
    setEditing(false)
    if (text && text !== milestone.title) m.milestoneUpdate.mutate({ id: milestone.id, title: text })
    else setDraft(milestone.title)
  }

  return (
    <Reorder.Item
      value={milestone.id}
      dragListener={false}
      dragControls={controls}
      onDragStart={() => setDragging(true)}
      onDragEnd={() => { setDragging(false); onDragEnd() }}
      className={cn("goal-milestone", done && "is-done", dragging && "is-dragging")}
      style={{ "--goal-color": goalColor(color) } as React.CSSProperties}
    >
      <span className="goal-milestone-handle" onPointerDown={(e) => controls.start(e)} aria-label={t("goals.detail.milestone.drag")}>
        <GripVertical className="size-4" />
      </span>
      <button
        type="button"
        role="checkbox"
        aria-checked={done}
        aria-label={done ? t("goals.detail.milestone.reopen") : t("goals.detail.milestone.complete")}
        className={cn("goal-milestone-check", done && "is-done")}
        onClick={toggle}
      >
        <Check strokeWidth={3.5} />
      </button>
      {editing ? (
        <input
          ref={inputRef}
          className="goal-milestone-input"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") { e.preventDefault(); commit() }
            if (e.key === "Escape") { setDraft(milestone.title); setEditing(false) }
          }}
          maxLength={500}
          aria-label={t("goals.detail.milestone.titleLabel")}
        />
      ) : (
        <span className="goal-milestone-title" onClick={() => setEditing(true)} title={t("goals.detail.milestone.renameHint")}>
          {milestone.title}
        </span>
      )}
      <MilestoneDue milestone={milestone} m={m} />
      <button
        type="button"
        className="goal-icon-btn goal-milestone-del"
        aria-label={t("goals.detail.milestone.delete")}
        onClick={() => m.milestoneDelete.mutate({ id: milestone.id })}
      >
        <Trash2 />
      </button>
    </Reorder.Item>
  )
}

function Milestones({ goal, m }: { goal: GoalDetail; m: GoalMutations }) {
  const t = useT()
  const [order, setOrder] = useState<string[]>(() => goal.milestones.map((x) => x.id))
  const dirty = useRef(false)
  const pending = useRef<{ ids: string; until: number } | null>(null)
  const [title, setTitle] = useState("")
  useEffect(() => {
    if (dirty.current) return
    const ids = goal.milestones.map((x) => x.id)
    if (pending.current) {
      if (ids.join("|") !== pending.current.ids && Date.now() < pending.current.until) return
      pending.current = null
    }
    setOrder(ids)
  }, [goal.milestones])

  const byId = new Map(goal.milestones.map((x) => [x.id, x]))
  const known = new Set(order)
  const ordered = [
    ...order.map((id) => byId.get(id)).filter((x): x is GoalMilestone => !!x),
    ...goal.milestones.filter((x) => !known.has(x.id)),
  ]
  const done = goal.milestones.filter((x) => x.done).length

  const commitOrder = () => {
    if (!dirty.current) return
    dirty.current = false
    if (order.some((id, i) => id !== goal.milestones[i]?.id)) {
      pending.current = { ids: order.join("|"), until: Date.now() + 1500 }
      m.milestoneReorder.mutate({ goalId: goal.id, ids: order })
    }
  }
  const add = () => {
    const text = title.trim()
    if (!text) return
    m.milestoneAdd.mutate({ goalId: goal.id, title: text })
    setTitle("")
  }

  return (
    <section className="goal-section">
      <div className="goal-section-head">
        <span className="goal-section-title">
          {t("goals.detail.steps.title")}
          {goal.milestones.length ? <span className="goal-section-count">{done}/{goal.milestones.length}</span> : null}
        </span>
      </div>
      {ordered.length ? (
        <Reorder.Group
          as="ul"
          axis="y"
          values={order}
          onReorder={(next) => { dirty.current = true; setOrder(next) }}
          className="goal-milestones"
        >
          {ordered.map((ms) => (
            <MilestoneRow key={ms.id} milestone={ms} m={m} color={goal.color} onDragEnd={commitOrder} />
          ))}
        </Reorder.Group>
      ) : null}
      <div className="goal-milestone-add">
        <span className="goal-milestone-check" aria-hidden />
        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add() } }}
          placeholder={ordered.length ? t("goals.detail.steps.placeholderNext") : t("goals.detail.steps.placeholderFirst")}
          maxLength={500}
          aria-label={t("goals.detail.steps.newLabel")}
        />
      </div>
    </section>
  )
}

// ── links ────────────────────────────────────────────────────────────────

const KIND_ICON: Record<GoalLinkKind, React.ReactNode> = { habit: <Repeat />, board_task: <CheckSquare2 />, reminder: <Clock /> }

function LinkRow({ link, m }: { link: GoalLink; m: GoalMutations }) {
  const t = useT()
  const done = link.kind === "board_task" ? link.status === "done" : link.kind === "reminder" ? link.status === "done" : false
  return (
    <div className={cn("goal-link-row", done && "is-done", link.missing && "is-missing")}>
      <span className="goal-link-icon">{KIND_ICON[link.kind]}</span>
      <span className="goal-link-title" title={link.title}>{link.title}</span>
      {link.kind === "habit" && !link.missing ? (
        <span className="goal-link-meta">
          {link.streak ? (
            <span className="goal-streak" title={t("goals.detail.links.streak", { count: link.streak })}>
              {link.streak}
            </span>
          ) : null}
          <span className={cn("goal-today-dot", !link.doneToday && "is-off")} title={link.doneToday ? t("goals.detail.links.todayDone") : t("goals.detail.links.todayNot")} />
        </span>
      ) : null}
      {link.kind === "board_task" && !link.missing ? (
        <span className="goal-link-meta">{done ? t("goals.detail.links.taskDone") : t("goals.detail.links.taskOpen")}</span>
      ) : null}
      {link.kind === "reminder" && !link.missing ? (
        <span className="goal-link-meta">{link.status === "done" ? t("goals.detail.links.reminderDone") : link.status === "open" ? t("goals.detail.links.reminderOpen") : link.status ?? ""}</span>
      ) : null}
      {link.missing ? <span className="goal-link-meta">{t("goals.detail.links.missing")}</span> : null}
      <button type="button" className="goal-icon-btn goal-milestone-del" aria-label={t("goals.detail.links.unlink")} onClick={() => m.unlink.mutate({ linkId: link.id })}>
        <X />
      </button>
    </div>
  )
}

function Links({ goal, m }: { goal: GoalDetail; m: GoalMutations }) {
  const t = useT()
  const kinds: GoalLinkKind[] = ["habit", "board_task", "reminder"]
  return (
    <section className="goal-section">
      <div className="goal-section-head">
        <span className="goal-section-title">
          {t("goals.detail.links.title")}
          {goal.links.length ? <span className="goal-section-count">{goal.links.length}</span> : null}
        </span>
        <div className="flex items-center gap-1">
          {kinds.map((kind) => (
            <GoalLinkPicker
              key={kind}
              kind={kind}
              goalId={goal.id}
              linked={new Set(goal.links.filter((l) => l.kind === kind).map((l) => l.targetId))}
              m={m}
            />
          ))}
        </div>
      </div>
      {goal.links.length === 0 ? (
        <p className="goal-section-empty">{t("goals.detail.links.empty")}</p>
      ) : (
        kinds.map((kind) => {
          const rows = goal.links.filter((l) => l.kind === kind)
          if (!rows.length) return null
          return (
            <div key={kind} className="goal-link-group">
              <div className="goal-link-group-title">{linkKindLabel(kind, "many", t)}</div>
              {rows.map((l) => <LinkRow key={l.id} link={l} m={m} />)}
            </div>
          )
        })
      )}
    </section>
  )
}

// ── notes & history ──────────────────────────────────────────────────────

function Notes({ goal, m }: { goal: GoalDetail; m: GoalMutations }) {
  const t = useT()
  const [body, setBody] = useState("")
  const reduced = useReducedMotion()
  const send = () => {
    const text = body.trim()
    if (!text || m.noteAdd.isPending) return
    m.noteAdd.mutate({ goalId: goal.id, body: text }, { onSuccess: () => setBody("") })
  }
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") { e.preventDefault(); send() }
  }
  return (
    <section className="goal-section">
      <div className="goal-section-head">
        <span className="goal-section-title">{t("goals.detail.notes.title")}</span>
      </div>
      <div className="goal-note-composer">
        <textarea
          value={body}
          onChange={(e) => setBody(e.target.value)}
          onKeyDown={onKey}
          placeholder={t("goals.detail.notes.placeholder")}
          rows={2}
          maxLength={20_000}
          aria-label={t("goals.detail.notes.label")}
        />
        <div className="goal-note-composer-foot">
          <span className="text-meta text-muted-foreground">{t("goals.detail.notes.hint")}</span>
          <button
            type="button"
            disabled={!body.trim() || m.noteAdd.isPending}
            onClick={send}
            className="inline-flex h-6 items-center gap-1 rounded-sm bg-primary px-2 text-meta font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:bg-muted disabled:text-muted-foreground disabled:shadow-[inset_0_0_0_1px_theme(colors.hairline.DEFAULT)]"
          >
            {t("common.add")}
          </button>
        </div>
      </div>
      {goal.events.length ? (
        <div className="goal-timeline">
          <AnimatePresence initial={false}>
            {goal.events.map((ev) => (
              <motion.div
                key={ev.id}
                className={cn("goal-event", `is-${ev.kind}`)}
                initial={reduced ? false : { opacity: 0, y: -4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={reduced ? undefined : { opacity: 0 }}
                transition={{ duration: 0.16 }}
              >
                <div className="flex items-start gap-1">
                  <div className="goal-event-body flex-1">{eventLabel(ev, goal.unit, t)}</div>
                  {ev.kind === "note" ? (
                    <button type="button" className="goal-icon-btn goal-milestone-del shrink-0" aria-label={t("goals.detail.notes.delete")} onClick={() => m.noteDelete.mutate({ id: ev.id })}>
                      <Trash2 />
                    </button>
                  ) : null}
                </div>
                <div className="goal-event-meta">
                  <History className="size-3" />
                  <span title={formatDate(ev.createdAt ?? 0)}>{relativeTime(ev.createdAt, new Date(), t)}</span>
                </div>
              </motion.div>
            ))}
          </AnimatePresence>
        </div>
      ) : (
        <p className="goal-section-empty mt-2">{t("goals.detail.notes.empty")}</p>
      )}
    </section>
  )
}

// ── panel ────────────────────────────────────────────────────────────────

export function GoalDetailPanel({ goalId, m, onClose, onEdit }: Props) {
  const t = useT()
  const { data: goal, isLoading } = trpc.goals.get.useQuery({ id: goalId })

  if (isLoading || !goal) {
    return (
      <div className="goals-detail-pane">
        <div className="flex items-center justify-between px-4 py-3">
          <Skeleton className="h-5 w-40" />
          <button type="button" className="goal-icon-btn" onClick={onClose} aria-label={t("common.close")}><X /></button>
        </div>
        <div className="space-y-3 px-4">
          <Skeleton className="h-14 w-full" />
          <Skeleton className="h-3 w-3/4" />
          <Skeleton className="h-24 w-full" />
        </div>
      </div>
    )
  }

  const actions = goalActions(goal, m, onEdit, t)
  const why = goal.description?.trim()

  return (
    <div className="goals-detail-pane" style={{ "--goal-color": goalColor(goal.color) } as React.CSSProperties}>
      <div className="flex shrink-0 items-start gap-3 border-b border-hairline-strong px-4 pb-3 pt-3">
        <GoalEmoji emoji={goal.emoji} color={goal.color} size="lg" />
        <div className="min-w-0 flex-1 pt-1">
          <InlineTitle
            as="h2"
            value={goal.title}
            onSave={(title) => m.update.mutate({ id: goal.id, title })}
            className="goal-title-wrap"
            inputClassName="is-lead"
          />
          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
            <GoalStatusBadge status={goal.status} />
            {goal.category?.trim() ? <span className="goal-category">{goal.category}</span> : null}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button type="button" className="goal-icon-btn" title={t("common.edit")} aria-label={t("common.edit")} onClick={() => onEdit(goal)}>
            <Pencil />
          </button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button type="button" className="goal-icon-btn" aria-label={t("goals.detail.actions")}><MoreHorizontal /></button>
            </DropdownMenuTrigger>
            <GoalDropdownContent actions={actions} />
          </DropdownMenu>
          <button type="button" className="goal-icon-btn" onClick={onClose} aria-label={t("common.close")} title={t("goals.detail.closeEsc")}><X /></button>
        </div>
      </div>

      <div className="goals-detail-scroll">
        <section className="goal-section">
          <div className="goal-section-head">
            <span className="goal-section-title">{t("goals.detail.progress")}</span>
            <GoalDeadline deadline={goal.deadline} daysLeft={goal.daysLeft} status={goal.status} className="text-meta" />
          </div>
          <GoalProgressEditor goal={goal} m={m} variant="panel" />
          {goal.nextStep ? (
            <div className="mt-2 flex">
              <span className="goal-next-step" title={t("goals.detail.nextStep")}>
                <span className="goal-next-step-arrow" aria-hidden>→</span>
                <span>{goal.nextStep}</span>
              </span>
            </div>
          ) : null}
        </section>

        <section className="goal-section">
          <div className="goal-section-head">
            <span className="goal-section-title">{t("goals.detail.why.title")}</span>
          </div>
          {why ? (
            <p
              className="cursor-text whitespace-pre-wrap rounded-md text-caption text-foreground hover:bg-accent"
              onClick={() => onEdit(goal)}
              title={t("goals.detail.why.edit")}
            >
              {why}
            </p>
          ) : (
            <button type="button" className="goal-section-empty text-left hover:text-foreground" onClick={() => onEdit(goal)}>
              {t("goals.detail.why.empty")}
            </button>
          )}
        </section>

        <Milestones goal={goal} m={m} />
        <Links goal={goal} m={m} />
        <Notes goal={goal} m={m} />
      </div>
    </div>
  )
}
