"use client"

import { useState, type ReactNode } from "react"
import { ExternalLink, Trash2, X } from "../../icons/gora"
import { cn } from "../../lib/utils"
import { Button } from "../../components/ui/button"
import { Input } from "../../components/ui/input"
import { Checkbox } from "../../components/ui/checkbox"
import { ColorPicker } from "../../components/ui/color-picker"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../components/ui/select"
import { DateTimeField } from "./time-field"
import { useT } from "../../lib/i18n"

export const ALERT_OPTIONS: Array<{ value: string; labelKey: string }> = [
  { value: "none", labelKey: "calendarBoards.entryDialog.alert.none" },
  { value: "0", labelKey: "calendarBoards.entryDialog.alert.atStart" },
  { value: "5", labelKey: "calendarBoards.entryDialog.alert.min5" },
  { value: "10", labelKey: "calendarBoards.entryDialog.alert.min10" },
  { value: "15", labelKey: "calendarBoards.entryDialog.alert.min15" },
  { value: "30", labelKey: "calendarBoards.entryDialog.alert.min30" },
  { value: "60", labelKey: "calendarBoards.entryDialog.alert.hour1" },
  { value: "120", labelKey: "calendarBoards.entryDialog.alert.hours2" },
  { value: "1440", labelKey: "calendarBoards.entryDialog.alert.day1" },
]

/** Low-chroma tones from the memory graph palette plus the brand blue; the first is a neutral default. */
export const COLOR_PRESETS = [
  "#6c7689",
  "#0034ff",
  "#498370",
  "#d09125",
  "#bc4e60",
  "#4f8792",
  "#be6437",
]

export type CalendarEditorState = {
  kind: "event" | "task"
  mode: "create" | "edit"
  id?: string
  title: string
  description: string
  /** Event start, or the task's due date. `YYYY-MM-DDTHH:mm`. */
  startLocal: string
  endLocal: string
  /** Event: all day. Task: due that day without a time. */
  allDay: boolean
  color: string
  /** "none" or minutes before start (events only). */
  alert: string
  boardId: string
  columnId: string
  completed: boolean
}

export type CalendarBoardOption = { id: string; title: string; color?: string | null }
export type CalendarColumnOption = { id: string; title: string }

function FieldLabel({ children, htmlFor }: { children: ReactNode; htmlFor?: string }) {
  return (
    <label htmlFor={htmlFor} className="text-meta font-medium text-muted-foreground">
      {children}
    </label>
  )
}

/** Label on the left, control on the right: start/end/due rows share one column grid. */
function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <span className="text-meta font-medium text-muted-foreground">{label}</span>
      <div className="min-w-0">{children}</div>
    </>
  )
}

export function CalendarEntryDialog({
  state,
  onChange,
  onClose,
  onSave,
  onDelete,
  onOpenBoard,
  onCreateBoard,
  boards,
  columns,
  columnsLoading,
  busy,
}: {
  state: CalendarEditorState
  onChange: (next: CalendarEditorState) => void
  onClose: () => void
  onSave: () => void
  onDelete?: () => void
  onOpenBoard?: () => void
  onCreateBoard?: () => void
  boards: CalendarBoardOption[]
  columns: CalendarColumnOption[]
  columnsLoading: boolean
  busy: boolean
}) {
  const t = useT()
  const isTask = state.kind === "task"
  // The end time and a colour of one's own wait behind «Дополнительно» (open at once when the event already has an end or a custom colour).
  const [more, setMore] = useState(state.mode === "edit" || !COLOR_PRESETS.includes(state.color))
  const set = (patch: Partial<CalendarEditorState>) => onChange({ ...state, ...patch })
  const heading = state.mode === "edit"
    ? isTask ? t("calendarBoards.entryDialog.headingBoardTask") : t("calendarBoards.entryDialog.headingEditEvent")
    : isTask ? t("calendarBoards.entryDialog.headingNewTask") : t("calendarBoards.entryDialog.headingNewEvent")
  const noBoards = isTask && boards.length === 0
  const canSave = Boolean(state.title.trim())
    && !busy
    && (!isTask || (Boolean(state.boardId) && Boolean(state.columnId) && Boolean(state.startLocal)))

  return (
    <div
      // Top-aligned, so switching Событие / Задача (different heights) does not move the switch.
      className="absolute inset-0 z-20 flex items-start justify-center bg-background/70 p-4 pt-[8vh]"
      onKeyDown={(event) => {
        if (event.key === "Escape") onClose()
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={heading}
        className="flex max-h-full w-full max-w-md flex-col rounded-xl border border-[hsl(var(--popover-border))] bg-popover shadow-float"
      >
        <div className="flex items-center justify-between border-b border-hairline px-4 py-3">
          <div className="text-body font-medium">{heading}</div>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-foreground/5 hover:text-foreground"
            aria-label={t("common.close")}
          >
            <X className="size-4" />
          </button>
        </div>

        <div className="min-h-0 space-y-4 overflow-y-auto px-4 py-4">
          {state.mode === "create" && (
            <div role="radiogroup" aria-label={t("calendarBoards.entryDialog.whatToCreate")} className="grid grid-cols-2 gap-0.5 rounded-md bg-foreground/[0.05] p-0.5">
              {(["event", "task"] as const).map((kind) => (
                <button
                  key={kind}
                  type="button"
                  role="radio"
                  aria-checked={state.kind === kind}
                  onClick={() => set({ kind })}
                  className={cn(
                    "h-7 rounded-[5px] text-caption transition-colors",
                    state.kind === kind
                      ? "bg-background font-medium text-foreground shadow-sm"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {kind === "event" ? t("calendarBoards.entryDialog.kindEvent") : t("calendarBoards.entryDialog.kindTask")}
                </button>
              ))}
            </div>
          )}

          <div className="space-y-2">
            <FieldLabel htmlFor="calendar-entry-title">{t("calendarBoards.entryDialog.title")}</FieldLabel>
            <Input
              id="calendar-entry-title"
              value={state.title}
              onChange={(e) => set({ title: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === "Enter" && canSave) onSave()
              }}
              placeholder={isTask ? t("calendarBoards.entryDialog.taskPlaceholder") : undefined}
              autoFocus
            />
          </div>

          <div className="space-y-2">
            <FieldLabel htmlFor="calendar-entry-description">{t("calendarBoards.entryDialog.description")}</FieldLabel>
            <textarea
              id="calendar-entry-description"
              value={state.description}
              onChange={(e) => set({ description: e.target.value })}
              placeholder={t("calendarBoards.entryDialog.optional")}
              rows={2}
              className="flex w-full resize-y rounded-sm border border-input bg-background px-3 py-2 text-body text-foreground placeholder:text-muted-foreground"
            />
          </div>

          {isTask ? (
            noBoards ? (
              <div className="rounded-md border border-dashed border-hairline-strong px-3 py-3 text-caption text-muted-foreground">
                {t("calendarBoards.entryDialog.noBoards")}{" "}
                {onCreateBoard && <button type="button" onClick={onCreateBoard} className="font-medium text-foreground underline-offset-2 hover:underline">
                  {t("calendarBoards.entryDialog.createBoard")}
                </button>}
              </div>
            ) : (
              <>
                <div className="grid grid-cols-2 gap-3">
                  <div className="min-w-0 space-y-2">
                    <FieldLabel>{t("calendarBoards.entryDialog.board")}</FieldLabel>
                    <Select value={state.boardId} onValueChange={(boardId) => set({ boardId, columnId: "" })} disabled={state.mode === "edit"}>
                      <SelectTrigger aria-label={t("calendarBoards.entryDialog.board")} className="w-full"><SelectValue placeholder={t("calendarBoards.entryDialog.board")} /></SelectTrigger>
                      <SelectContent>
                        {boards.map((board) => <SelectItem key={board.id} value={board.id}>{board.title}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="min-w-0 space-y-2">
                    <FieldLabel>{t("calendarBoards.entryDialog.column")}</FieldLabel>
                    <Select value={state.columnId} onValueChange={(columnId) => set({ columnId })} disabled={!state.boardId || columnsLoading || columns.length === 0}>
                      <SelectTrigger aria-label={t("calendarBoards.entryDialog.column")} className="w-full">
                        <SelectValue placeholder={columnsLoading ? t("common.loading") : columns.length === 0 ? t("calendarBoards.entryDialog.noColumns") : t("calendarBoards.entryDialog.column")} />
                      </SelectTrigger>
                      <SelectContent>
                        {columns.map((column) => <SelectItem key={column.id} value={column.id}>{column.title}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  </div>
                </div>

                <div className="grid grid-cols-[5.5rem_minmax(0,1fr)] items-center gap-x-3 gap-y-3">
                  <Row label={t("calendarBoards.entryDialog.due")}>
                    <DateTimeField
                      value={state.startLocal}
                      onChange={(startLocal) => set({ startLocal })}
                      dateOnly={state.allDay}
                      size="md"
                      aria-label={t("calendarBoards.entryDialog.due")}
                    />
                  </Row>
                </div>

                <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
                  <label className="flex items-center gap-2 text-body">
                    <Checkbox checked={state.allDay} onCheckedChange={(checked) => set({ allDay: checked === true })} />
                    {t("calendarBoards.entryDialog.noTime")}
                  </label>
                  {state.mode === "edit" && (
                    <label className="flex items-center gap-2 text-body">
                      <Checkbox checked={state.completed} onCheckedChange={(checked) => set({ completed: checked === true })} />
                      {t("calendarBoards.entryDialog.completed")}
                    </label>
                  )}
                </div>
              </>
            )
          ) : (
            <>
              <div className="grid grid-cols-[5.5rem_minmax(0,1fr)] items-center gap-x-3 gap-y-3">
                <Row label={t("calendarBoards.entryDialog.start")}>
                  <DateTimeField
                    value={state.startLocal}
                    onChange={(startLocal) => set({ startLocal })}
                    dateOnly={state.allDay}
                    size="md"
                    aria-label={t("calendarBoards.entryDialog.start")}
                  />
                </Row>
                {more ? (
                  <Row label={t("calendarBoards.entryDialog.end")}>
                    <DateTimeField
                      value={state.endLocal}
                      onChange={(endLocal) => set({ endLocal })}
                      dateOnly={state.allDay}
                      size="md"
                      aria-label={t("calendarBoards.entryDialog.end")}
                    />
                  </Row>
                ) : null}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3">
                <label className="flex items-center gap-2 text-body">
                  <Checkbox checked={state.allDay} onCheckedChange={(checked) => set({ allDay: checked === true })} />
                  {t("calendarBoards.entryDialog.allDay")}
                </label>
                <Select value={state.alert} onValueChange={(alert) => set({ alert })}>
                  <SelectTrigger className="h-8 w-auto min-w-[11rem] text-body" aria-label={t("calendarBoards.entryDialog.reminder")}><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {ALERT_OPTIONS.map((o) => <SelectItem key={o.value} value={o.value}>{t(o.labelKey)}</SelectItem>)}
                    {!ALERT_OPTIONS.some((o) => o.value === state.alert) && <SelectItem value={state.alert}>{t("calendarBoards.entryDialog.alert.customMin", { min: state.alert })}</SelectItem>}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-2">
                <FieldLabel>{t("calendarBoards.entryDialog.color")}</FieldLabel>
                <div className="flex flex-wrap items-center gap-2">
                  {COLOR_PRESETS.map((color) => (
                    <button
                      key={color}
                      type="button"
                      onClick={() => set({ color })}
                      className={cn(
                        "size-6 rounded-full border-2 transition-colors",
                        state.color === color ? "border-foreground" : "border-transparent hover:border-foreground/30",
                      )}
                      style={{ backgroundColor: color }}
                      aria-label={t("calendarBoards.entryDialog.colorValue", { color })}
                      aria-pressed={state.color === color}
                    />
                  ))}
                  {more ? <ColorPicker value={state.color} onChange={(color) => set({ color })} size="sm" aria-label={t("calendarBoards.entryDialog.customColor")} /> : null}
                </div>
                {more ? null : (
                  <button type="button" className="text-meta text-muted-foreground underline-offset-2 hover:text-foreground hover:underline" onClick={() => setMore(true)}>
                    {t("calendarBoards.entryDialog.more")}
                  </button>
                )}
              </div>
            </>
          )}
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-hairline px-4 py-3">
          <div className="flex min-w-0 items-center gap-1">
            {onDelete && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="gap-2 text-destructive hover:bg-destructive/10 hover:text-destructive"
                onClick={onDelete}
              >
                <Trash2 className="size-4" />
                {t("common.delete")}
              </Button>
            )}
            {onOpenBoard && (
              <Button type="button" variant="ghost" size="sm" className="gap-2 text-ink-secondary" onClick={onOpenBoard}>
                <ExternalLink className="size-4" />
                {t("calendarBoards.entryDialog.onBoard")}
              </Button>
            )}
          </div>
          <div className="flex shrink-0 gap-2">
            <Button type="button" variant="outline" size="sm" onClick={onClose}>
              {t("common.cancel")}
            </Button>
            <Button type="button" size="sm" onClick={onSave} disabled={!canSave}>
              {state.mode === "create" ? (isTask ? t("calendarBoards.entryDialog.addToBoard") : t("common.add")) : t("common.save")}
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}
