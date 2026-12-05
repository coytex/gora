"use client"

import { useMemo, useState } from "react"
import type { inferRouterOutputs } from "@trpc/server"
import { toast } from "sonner"
import { Check, Clock, Eye, EyeOff, Pencil, RefreshCw as Repeat, RotateCcw, Trash2 } from "../../icons/gora"
import { Button } from "../../components/ui/button"
import { IconAction } from "../../components/ui/icon-action"
import { Input } from "../../components/ui/input"
import { Textarea } from "../../components/ui/textarea"
import { DateTimePicker } from "../../components/ui/date-picker"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../components/ui/select"
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "../../components/ui/dialog"
import { currentIntlLocale, translate, useT } from "../../lib/i18n"
import { trpc, trpcClient, type RendererRouter } from "../../lib/trpc"
import { cn } from "../../lib/utils"
import { EntityContextMenu, EntityMenuButton, useDeferredDelete, type EntityAction } from "../dashboard/life-actions"
import { REPEAT_OPTIONS, repeatFromRRule, type RepeatValue } from "./reminder-schedule"

type Reminder = inferRouterOutputs<RendererRouter>["reminders"]["list"][number]

const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone

function nextQuarterHour(offsetMs = 3_600_000): Date {
  const t = Date.now() + offsetMs
  return new Date(t - (t % 900_000))
}

function tomorrowAt9(): number {
  const d = new Date()
  d.setDate(d.getDate() + 1)
  d.setHours(9, 0, 0, 0)
  return d.getTime()
}

function whenLabel(ms: number, now = Date.now()) {
  const d = new Date(ms), today = new Date(now)
  const time = d.toLocaleTimeString(currentIntlLocale(), { hour: "2-digit", minute: "2-digit" })
  const days = Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() - new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime()) / 86_400_000)
  if (days === 0) return translate("shell.reminders.when.today", { time })
  if (days === 1) return translate("shell.reminders.when.tomorrow", { time })
  if (days === -1) return translate("shell.reminders.when.yesterday", { time })
  return translate("shell.reminders.when.date", { date: d.toLocaleDateString(currentIntlLocale(), { day: "numeric", month: "short" }), time })
}

function RepeatSelect({ value, onChange, includeCustom, compact }: { value: RepeatValue; onChange: (v: RepeatValue) => void; includeCustom?: boolean; compact?: boolean }) {
  const t = useT()
  return (
    <Select value={value} onValueChange={(v) => onChange(v as RepeatValue)}>
      <SelectTrigger
        className={compact ? "h-7 w-auto shrink-0 rounded-sm px-2 text-meta shadow-none" : "h-8 w-auto min-w-[9.5rem] text-body"}
        aria-label={t("shell.reminders.repeat.label")}
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {REPEAT_OPTIONS.map((r) => <SelectItem key={r.value} value={r.value}>{t(r.labelKey)}</SelectItem>)}
        {includeCustom && <SelectItem value="custom">{t("shell.reminders.repeat.custom")}</SelectItem>}
      </SelectContent>
    </Select>
  )
}

function ReminderDialog({ reminder, onClose }: { reminder: Reminder; onClose: () => void }) {
  const t = useT()
  const utils = trpc.useUtils()
  const initialRepeat = repeatFromRRule(reminder.rrule)
  const [title, setTitle] = useState(reminder.title)
  const [notes, setNotes] = useState(reminder.notes ?? "")
  const [due, setDue] = useState<Date | null>(new Date(reminder.dueAt))
  const [repeat, setRepeat] = useState<RepeatValue>(initialRepeat)
  const update = trpc.reminders.update.useMutation({
    onSuccess: () => { void utils.reminders.invalidate(); toast.success(t("shell.reminders.saved")); onClose() },
    onError: (e) => toast.error(e.message),
  })
  const submit = () => {
    if (!title.trim() || !due || update.isPending) return
    update.mutate({
      id: reminder.id,
      title: title.trim(),
      notes: notes.trim() || null,
      dueAt: due.getTime(),
      timeZone: reminder.timeZone ?? zone(),
      // Keep a hand-written rule untouched unless the owner picked a preset.
      ...(repeat !== "custom" && (repeat !== initialRepeat || due.getTime() !== new Date(reminder.dueAt).getTime()) ? { recurrence: repeat } : {}),
    })
  }
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent className="max-w-md">
        <DialogHeader><DialogTitle>{t("shell.reminders.edit.title")}</DialogTitle></DialogHeader>
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); submit() }}>
          <Input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} placeholder={t("shell.reminders.titlePlaceholder")} />
          <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} placeholder={t("shell.reminders.edit.notesPlaceholder")} rows={3} />
          <div className="flex flex-wrap items-center gap-2">
            <DateTimePicker value={due} onChange={setDue} clearable={false} size="sm" />
            <RepeatSelect value={repeat} onChange={setRepeat} includeCustom={initialRepeat === "custom"} />
          </div>
          <DialogFooter>
            <Button type="button" size="sm" variant="ghost" onClick={onClose}>{t("common.cancel")}</Button>
            <Button type="submit" size="sm" disabled={!title.trim() || !due || update.isPending}>{update.isPending ? t("shell.reminders.edit.saving") : t("common.save")}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/** «Напоминания»: add, see what is due, edit/complete/snooze/delete, reopen done ones. Synced everywhere. */
export function RemindersPanel() {
  const t = useT()
  const utils = trpc.useUtils()
  const [showDone, setShowDone] = useState(false)
  // No timer of its own: the notifier (use-reminder-notifier.ts) polls the one feed, its completes and snoozes invalidate
  // `reminders`, and a returning focus re-reads this list.
  const list = trpc.reminders.list.useQuery(showDone ? { includeDone: true } : {}, { staleTime: 60_000, refetchOnWindowFocus: true })
  const refresh = () => void utils.reminders.invalidate()
  const fail = (error: { message: string }) => toast.error(error.message)
  const create = trpc.reminders.create.useMutation({ onSuccess: () => { refresh(); setTitle(""); setComposing(false) }, onError: fail })
  const complete = trpc.reminders.complete.useMutation({ onSuccess: (r) => { refresh(); if (r.status === "open") toast.success(t("shell.reminders.nextScheduled")) }, onError: fail })
  const reopen = trpc.reminders.reopen.useMutation({ onSuccess: refresh, onError: fail })
  const snooze = trpc.reminders.snooze.useMutation({ onSuccess: refresh, onError: fail })
  const { hiddenIds, remove } = useDeferredDelete("reminders")
  const [title, setTitle] = useState("")
  // The form stays folded into «+ напоминание» until the owner asks for it.
  const [composing, setComposing] = useState(false)
  const [due, setDue] = useState<Date | null>(() => nextQuarterHour())
  const [repeat, setRepeat] = useState<RepeatValue>("none")
  const [editing, setEditing] = useState<Reminder | null>(null)
  const now = Date.now()
  const items = useMemo(() => (list.data ?? []).filter((r) => !hiddenIds.has(r.id)), [list.data, hiddenIds])
  const openCount = items.filter((r) => r.status === "open").length

  const submit = () => {
    if (!title.trim() || !due) return
    create.mutate({ title: title.trim(), dueAt: due.getTime(), timeZone: zone(), recurrence: repeat })
  }

  const actionsFor = (r: Reminder): EntityAction[] => {
    const open = r.status === "open"
    return [
      { id: "edit", label: t("shell.reminders.editAction"), icon: <Pencil className="size-4" />, onSelect: () => setEditing(r) },
      open
        ? { id: "done", label: t("common.done"), icon: <Check className="size-4" />, onSelect: () => complete.mutate({ id: r.id }) }
        : { id: "reopen", label: t("shell.reminders.reopen"), icon: <RotateCcw className="size-4" />, onSelect: () => reopen.mutate({ id: r.id }) },
      { id: "snooze10", label: t("shell.reminders.snooze10"), icon: <Clock className="size-4" />, separator: true, hidden: !open, onSelect: () => snooze.mutate({ id: r.id, minutes: 10 }) },
      { id: "snooze60", label: t("shell.reminders.snooze60"), icon: <Clock className="size-4" />, hidden: !open, onSelect: () => snooze.mutate({ id: r.id, minutes: 60 }) },
      { id: "snoozeTomorrow", label: t("shell.reminders.snoozeTomorrow"), icon: <Clock className="size-4" />, hidden: !open, onSelect: () => snooze.mutate({ id: r.id, until: tomorrowAt9() }) },
      {
        id: "delete", label: t("common.delete"), icon: <Trash2 className="size-4" />, destructive: true, separator: true,
        onSelect: () => void remove({ id: r.id, label: t("shell.reminders.deleteLabel", { title: r.title }), run: () => trpcClient.reminders.delete.mutate({ id: r.id }), onDone: refresh }),
      },
    ]
  }

  return (
    <section className="today-section">
      {items.length > 0 || composing ? <header className="today-runhead">
        <h2 className="today-runhead-title">{t("shell.reminders.title")}</h2>
        {items.some((r) => r.status !== "open") || showDone || openCount > 0 ? (
          <span className="today-runhead-meta">
            {items.some((r) => r.status !== "open") || showDone ? (
              <IconAction bare label={showDone ? t("shell.reminders.hideDone") : t("shell.reminders.showDone")} onClick={() => setShowDone((v) => !v)}>
                {showDone ? <EyeOff /> : <Eye />}
              </IconAction>
            ) : null}
            {openCount > 0 ? <span>{openCount}</span> : null}
          </span>
        ) : null}
      </header> : null}

      {/* folded: one quiet link; opened: what · when · repeat · add on one line; Enter adds, Escape folds */}
      {composing ? (
        <form className="today-reminder-form" onSubmit={(e) => { e.preventDefault(); submit() }} onKeyDown={(e) => { if (e.key === "Escape") setComposing(false) }}>
          <input
            autoFocus
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={t("shell.reminders.titlePlaceholder")}
            aria-label={t("shell.reminders.textLabel")}
            className="today-reminder-input"
          />
          <DateTimePicker value={due} onChange={setDue} clearable={false} size="sm" placeholder={t("shell.reminders.when.placeholder")} className="w-auto shrink-0 rounded-sm" />
          <RepeatSelect value={repeat} onChange={setRepeat} compact />
          <Button type="submit" size="sm" disabled={!title.trim() || !due || create.isPending}>
            {create.isPending ? t("shell.reminders.adding") : t("common.add")}
          </Button>
        </form>
      ) : (
        <button type="button" className="today-link today-link--ghost" onClick={() => setComposing(true)}>{t("shell.reminders.addReminder")}</button>
      )}

      {list.isLoading ? null
        : list.error ? <p className="today-line">{t("shell.reminders.loadFailed", { message: list.error.message })}</p>
          : !items.length ? null
            : (
              <ul className="today-rows">
                {items.map((r) => {
                  const done = r.status !== "open"
                  const at = (r.snoozedUntil && r.snoozedUntil > r.dueAt ? r.snoozedUntil : r.dueAt).getTime()
                  const overdue = !done && at < now
                  const actions = actionsFor(r)
                  return (
                    <EntityContextMenu key={r.id} actions={actions}>
                      <li className="group today-reminder" onDoubleClick={() => setEditing(r)}>
                        <button type="button" aria-label={done ? t("shell.reminders.reopen") : t("common.done")} title={done ? t("shell.reminders.reopen") : t("common.done")}
                          onClick={() => (done ? reopen.mutate({ id: r.id }) : complete.mutate({ id: r.id }))}
                          className={cn("today-mark", done && "today-mark--done")}>
                          {done ? <Check strokeWidth={2.5} /> : null}
                        </button>
                        <span className="today-reminder-body">
                          <span className={cn("today-reminder-title", done && "today-reminder-title--done")}>{r.title}</span>
                          <span className={cn("today-reminder-when", overdue && "today-reminder-when--overdue")}>
                            {whenLabel(at, now)}
                            {overdue && <span>· {t("shell.reminders.overdue")}</span>}
                            {r.rrule && <Repeat aria-label={t("shell.reminders.repeats")} />}
                            {r.source === "agent" && <span>· {t("shell.reminders.fromAssistant")}</span>}
                          </span>
                        </span>
                        {!done && (
                          <button type="button" title={t("shell.reminders.snooze60")} aria-label={t("shell.reminders.snooze60")} onClick={() => snooze.mutate({ id: r.id, minutes: 60 })}
                            className="today-reminder-tool"><Clock /></button>
                        )}
                        <EntityMenuButton actions={actions} className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100" />
                      </li>
                    </EntityContextMenu>
                  )
                })}
              </ul>
            )}
      {editing && <ReminderDialog key={editing.id} reminder={editing} onClose={() => setEditing(null)} />}
    </section>
  )
}
