"use client"

import { useMemo, useState } from "react"
import {
  Phone,
  Users,
  MessageCircle,
  StickyNote,
  Pencil,
  Trash2,
} from "../../../icons/gora"
import { Button } from "../../../components/ui/button"
import { Input } from "../../../components/ui/input"
import { DateTimePicker } from "../../../components/ui/date-picker"
import { EntityContextMenu, EntityMenuButton, useDeferredDelete, type EntityAction } from "../../dashboard/life-actions"
import { cn } from "../../../lib/utils"
import { currentIntlLocale, translate, useT } from "../../../lib/i18n"
import {
  formatDate,
  formatRelative,
  type InteractionType,
} from "./person-utils"

export type PersonTimelineItem = {
  id: string
  type: string
  summary: string
  happenedAt: Date | string | number
}

type PersonTimelineProps = {
  items: PersonTimelineItem[]
  onAdd: (input: { type: InteractionType; summary: string }) => void
  /** Performs the delete (called when the undo toast expires). */
  onDelete: (id: string) => Promise<unknown> | void
  onUpdate?: (input: { id: string; type: InteractionType; summary: string; happenedAt: number }) => void
  adding?: boolean
  deleting?: boolean
}

const INTERACTION_TYPES: {
  id: InteractionType
  icon: typeof Phone
}[] = [
  { id: "call", icon: Phone },
  { id: "meet", icon: Users },
  { id: "message", icon: MessageCircle },
  { id: "note", icon: StickyNote },
]

const typeLabel = (id: InteractionType) => translate(`life.timeline.type.${id}`)

function typeMeta(type: string) {
  const found = INTERACTION_TYPES.find((ty) => ty.id === type)
  if (found) return { ...found, label: typeLabel(found.id) }
  return {
    id: "note" as InteractionType,
    label: type.charAt(0).toUpperCase() + type.slice(1),
    icon: StickyNote,
  }
}

function dayKey(value: Date | string | number): string {
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) return "unknown"
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, "0")
  const d = String(date.getDate()).padStart(2, "0")
  return `${y}-${m}-${d}`
}

function dayLabel(value: Date | string | number): string {
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) return ""

  const now = new Date()
  const startToday = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
  ).getTime()
  const startThat = new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate(),
  ).getTime()
  const diffDays = Math.round((startToday - startThat) / 86400000)

  if (diffDays === 0) return translate("common.today")
  if (diffDays === 1) return translate("common.yesterday")
  if (diffDays > 1 && diffDays < 7) {
    const w = date.toLocaleDateString(currentIntlLocale(), { weekday: "long" })
    return w.charAt(0).toUpperCase() + w.slice(1)
  }
  return formatDate(date)
}

function timeLabel(value: Date | string | number): string {
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) return ""
  const hasTime =
    date.getHours() !== 0 ||
    date.getMinutes() !== 0 ||
    date.getSeconds() !== 0
  if (!hasTime) return formatRelative(date)
  return date.toLocaleTimeString(currentIntlLocale(), {
    hour: "2-digit",
    minute: "2-digit",
  })
}

export function PersonTimeline({
  items,
  onAdd,
  onDelete,
  onUpdate,
  adding,
}: PersonTimelineProps) {
  const t = useT()
  const [type, setType] = useState<InteractionType>("note")
  const [summary, setSummary] = useState("")
  const { hiddenIds, remove } = useDeferredDelete("person-interactions")
  const [editing, setEditing] = useState<{ id: string; type: InteractionType; summary: string; at: Date | null } | null>(null)
  const visibleItems = useMemo(() => items.filter((i) => !hiddenIds.has(i.id)), [items, hiddenIds])

  function actionsFor(item: PersonTimelineItem): EntityAction[] {
    return [
      {
        id: "edit", label: t("life.timeline.edit"), icon: <Pencil className="size-4" />, hidden: !onUpdate,
        onSelect: () => setEditing({ id: item.id, type: typeMeta(item.type).id, summary: item.summary, at: new Date(item.happenedAt) }),
      },
      {
        id: "delete", label: t("common.delete"), icon: <Trash2 className="size-4" />, destructive: true, separator: true,
        onSelect: () => void remove({ id: item.id, label: t("life.timeline.entryNamed", { text: item.summary.slice(0, 40) }), run: () => onDelete(item.id) }),
      },
    ]
  }

  const groups = useMemo(() => {
    const sorted = [...visibleItems].sort((a, b) => {
      const ta = new Date(a.happenedAt).getTime()
      const tb = new Date(b.happenedAt).getTime()
      return (Number.isNaN(tb) ? 0 : tb) - (Number.isNaN(ta) ? 0 : ta)
    })
    const map = new Map<string, PersonTimelineItem[]>()
    for (const item of sorted) {
      const key = dayKey(item.happenedAt)
      const list = map.get(key) ?? []
      list.push(item)
      map.set(key, list)
    }
    return [...map.entries()].map(([key, rows]) => ({
      key,
      label: dayLabel(rows[0].happenedAt),
      items: rows,
    }))
  }, [visibleItems])

  function handleAdd() {
    const s = summary.trim()
    if (!s || adding) return
    onAdd({ type, summary: s })
    setSummary("")
  }

  return (
    <section className="people-timeline space-y-4">
      <div>
        <h3 className="people-dossier-section-title">
          {t("life.timeline.title")}
          {visibleItems.length > 0 ? (
            <span className="ml-2 text-meta font-normal tabular-nums text-muted-foreground">
              {visibleItems.length}
            </span>
          ) : null}
        </h3>
      </div>

      <div className="people-timeline-composer">
        <div className="people-timeline-types">
          {INTERACTION_TYPES.map((ty) => (
            <button
              key={ty.id}
              type="button"
              onClick={() => setType(ty.id)}
              className={cn(
                "people-timeline-type",
                type === ty.id && "is-active",
              )}
            >
              {typeLabel(ty.id)}
            </button>
          ))}
        </div>
        <div className="flex gap-2">
          <Input
            value={summary}
            onChange={(e) => setSummary(e.target.value)}
            placeholder={t("life.timeline.placeholder")}
            className="flex-1"
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault()
                handleAdd()
              }
            }}
          />
          <Button
            type="button"
            size="sm"
            className="h-9 shrink-0"
            disabled={!summary.trim() || adding}
            onClick={handleAdd}
          >
            {adding ? "…" : t("life.timeline.log")}
          </Button>
        </div>
      </div>

      {visibleItems.length === 0 ? null : (
        <div className="people-timeline-groups">
          {groups.map((group) => (
            <div key={group.key} className="people-timeline-day">
              <div className="people-timeline-day-label">{group.label}</div>
              <ol className="people-timeline-feed">
                {group.items.map((item) => {
                  const meta = typeMeta(item.type)
                  const Icon = meta.icon
                  const actions = actionsFor(item)
                  if (editing?.id === item.id) {
                    return (
                      <li key={item.id} className="people-timeline-item">
                        <span className="people-timeline-rail" aria-hidden>
                          <span className="people-timeline-icon"><Icon className="size-3" /></span>
                        </span>
                        <div className="people-timeline-card space-y-2">
                          <div className="people-timeline-types">
                            {INTERACTION_TYPES.map((ty) => (
                              <button key={ty.id} type="button" onClick={() => setEditing({ ...editing, type: ty.id })}
                                className={cn("people-timeline-type", editing.type === ty.id && "is-active")}>
                                {typeLabel(ty.id)}
                              </button>
                            ))}
                          </div>
                          <Input value={editing.summary} onChange={(e) => setEditing({ ...editing, summary: e.target.value })} autoFocus />
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <DateTimePicker value={editing.at} onChange={(at) => setEditing({ ...editing, at })} clearable={false} size="sm" />
                            <div className="flex gap-2">
                              <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(null)}>{t("common.cancel")}</Button>
                              <Button type="button" size="sm" disabled={!editing.summary.trim() || !editing.at}
                                onClick={() => {
                                  if (!editing.at) return
                                  onUpdate?.({ id: editing.id, type: editing.type, summary: editing.summary.trim(), happenedAt: editing.at.getTime() })
                                  setEditing(null)
                                }}>{t("common.save")}</Button>
                            </div>
                          </div>
                        </div>
                      </li>
                    )
                  }
                  return (
                    <EntityContextMenu key={item.id} actions={actions}>
                    <li className="people-timeline-item group">
                      <span className="people-timeline-rail" aria-hidden>
                        <span className="people-timeline-icon">
                          <Icon className="size-3" />
                        </span>
                      </span>
                      <div className="people-timeline-card">
                        <div className="flex items-start gap-2">
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                              <span className="text-meta font-medium text-ink-secondary">
                                {meta.label}
                              </span>
                              <span className="text-meta tabular-nums text-muted-foreground">
                                {timeLabel(item.happenedAt)}
                              </span>
                            </div>
                            <p className="text-body text-foreground">
                              {item.summary}
                            </p>
                          </div>
                          <EntityMenuButton actions={actions} className="opacity-0 transition-opacity group-hover:opacity-100" />
                        </div>
                      </div>
                    </li>
                    </EntityContextMenu>
                  )
                })}
              </ol>
            </div>
          ))}
        </div>
      )}
    </section>
  )
}
