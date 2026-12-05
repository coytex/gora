"use client"

import { useState } from "react"
import { CheckSquare2, Clock, Repeat } from "../../../icons/gora"
import { useT } from "../../../lib/i18n"
import { trpc } from "../../../lib/trpc"
import { PopoverTrigger } from "../../../components/ui/popover"
import { IconAction } from "../../../components/ui/icon-action"
import { SearchCombobox } from "../../../components/ui/search-combobox"
import { formatHumanDate } from "../../../components/ui/date-picker"
import type { GoalLinkKind } from "./goal-types"
import type { GoalMutations } from "./use-goal-mutations"

type Option = { id: string; title: string; description?: string }

const ICONS: Record<GoalLinkKind, React.ReactNode> = { habit: <Repeat />, board_task: <CheckSquare2 />, reminder: <Clock /> }

function useLinkOptions(kind: GoalLinkKind, enabled: boolean): { options: Option[]; loading: boolean } {
  const habits = trpc.habits.list.useQuery({ activeOnly: true }, { enabled: enabled && kind === "habit" })
  const reminders = trpc.reminders.list.useQuery({}, { enabled: enabled && kind === "reminder" })
  const boards = trpc.boards.list.useQuery(undefined, { enabled: enabled && kind === "board_task" })
  const boardRows: Array<{ id: string; title: string }> = boards.data ?? []
  const tasks = trpc.useQueries((t) =>
    boardRows.map((b: { id: string }) => t.boards.tasksList({ boardId: b.id }, { enabled: enabled && kind === "board_task" })),
  )

  if (kind === "habit") {
    return {
      loading: habits.isLoading,
      options: (habits.data ?? []).filter((h) => h.type !== "bad").map((h) => ({ id: h.id, title: h.name })),
    }
  }
  if (kind === "reminder") {
    return {
      loading: reminders.isLoading,
      options: (reminders.data ?? []).map((r) => {
        const due = r.dueAt instanceof Date ? r.dueAt : new Date(r.dueAt)
        return { id: r.id, title: r.title, description: Number.isNaN(due.getTime()) ? undefined : formatHumanDate(due, { withTime: true }) }
      }),
    }
  }
  const options: Option[] = []
  tasks.forEach((q, i) => {
    const board = boardRows[i]
    for (const t of q.data ?? []) {
      if (t.completed === 1) continue
      options.push({ id: t.id, title: t.title, description: board?.title })
    }
  })
  return { loading: boards.isLoading || tasks.some((q) => q.isLoading), options }
}

export function GoalLinkPicker({ kind, goalId, linked, m }: { kind: GoalLinkKind; goalId: string; linked: Set<string>; m: GoalMutations }) {
  const [open, setOpen] = useState(false)
  const { options, loading } = useLinkOptions(kind, open)
  const t = useT()
  const icon = ICONS[kind]
  const items = options.filter((o) => !linked.has(o.id))

  return (
    <SearchCombobox
      isOpen={open}
      onOpenChange={setOpen}
      items={items}
      getItemValue={(o) => `${o.title} ${o.description ?? ""}`}
      placeholder={t(`goals.linkPicker.${kind}.search`)}
      emptyMessage={loading ? t("goals.linkPicker.loading") : t(`goals.linkPicker.${kind}.empty`)}
      width="w-72"
      align="end"
      onSelect={(o) => {
        m.link.mutate({ goalId, kind, targetId: o.id })
        setOpen(false)
      }}
      renderItem={(o) => (
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span className="inline-flex shrink-0 text-muted-foreground [&_svg]:size-4">{icon}</span>
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="truncate">{o.title}</span>
            {o.description ? <span className="truncate text-meta text-muted-foreground">{o.description}</span> : null}
          </div>
        </div>
      )}
      trigger={
        <PopoverTrigger asChild>
          <IconAction label={t(`goals.linkPicker.${kind}.attach`)} size="sm" className="data-[state=open]:bg-foreground/[0.06] data-[state=open]:text-foreground">
            {icon}
          </IconAction>
        </PopoverTrigger>
      }
    />
  )
}
