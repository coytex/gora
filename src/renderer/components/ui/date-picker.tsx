/**
 * Date / time pickers (Gora design language, ru-RU locale).
 *
 *   <DatePicker value={date|null} onChange={(d) => …} placeholder? disabled? className? clearable? />
 *   <DateTimePicker value={date|null} onChange={(d) => …} … />   // date + HH:mm
 *   <TimePicker value="HH:mm"|null onChange={(s) => …} step? placeholder? />
 *
 * Helpers: formatHumanDate(date, { withTime }) → «Завтра, 09:00» / «Пт, 31 окт».
 */
import * as React from "react"
import { ChevronLeftIcon, ChevronRightIcon, Cross2Icon } from "@radix-ui/react-icons"
import { cn } from "../../lib/utils"
import { currentIntlLocale, translate, useT } from "../../lib/i18n"
import type { Translate } from "../../../shared/i18n"
import { Popover, PopoverContent, PopoverTrigger } from "./popover"

// ---------------------------------------------------------------------------
// Locale helpers
// ---------------------------------------------------------------------------

const MONTH_KEYS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"]
const WEEKDAY_KEYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"]
const monthShort = (t: Translate, month: number) => t(`core.datePicker.monthShort.${MONTH_KEYS[month]}`)
const weekdayShort = (t: Translate, index: number) => t(`core.datePicker.weekdayShort.${WEEKDAY_KEYS[index]}`)
const monthName = (year: number, month: number) => new Date(year, month, 1).toLocaleDateString(currentIntlLocale(), { month: "long" })

const pad = (n: number) => String(n).padStart(2, "0")

function startOfDay(d: Date): Date {
  const r = new Date(d)
  r.setHours(0, 0, 0, 0)
  return r
}

function sameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
}

function dayDiff(a: Date, b: Date): number {
  return Math.round((startOfDay(a).getTime() - startOfDay(b).getTime()) / 86_400_000)
}

export function formatTime(d: Date): string {
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** «Сегодня, 09:00» · «Завтра» · «Пт, 31 окт» · «Пт, 31 окт 2027» */
export function formatHumanDate(d: Date, opts: { withTime?: boolean } = {}): string {
  const now = new Date()
  const diff = dayDiff(d, now)
  let label: string
  if (diff === 0) label = translate("common.today")
  else if (diff === 1) label = translate("common.tomorrow")
  else if (diff === -1) label = translate("common.yesterday")
  else {
    const wd = weekdayShort(translate, (d.getDay() + 6) % 7)
    label = translate("core.datePicker.dayMonth", { weekday: wd, day: d.getDate(), month: monthShort(translate, d.getMonth()) })
    if (d.getFullYear() !== now.getFullYear()) label += ` ${d.getFullYear()}`
  }
  return opts.withTime ? `${label}, ${formatTime(d)}` : label
}

export function parseTimeString(value: string | null | undefined): { h: number; m: number } | null {
  if (!value) return null
  const match = /^(\d{1,2})[:.](\d{1,2})$/.exec(value.trim())
  if (!match) return null
  const h = Number(match[1])
  const m = Number(match[2])
  if (h < 0 || h > 23 || m < 0 || m > 59) return null
  return { h, m }
}

// ---------------------------------------------------------------------------
// Calendar grid
// ---------------------------------------------------------------------------

interface CalendarProps {
  value: Date | null
  onSelect: (d: Date) => void
  /** Month shown initially (defaults to value or today). */
  initialMonth?: Date
}

function buildMonthGrid(year: number, month: number): Date[] {
  const first = new Date(year, month, 1)
  const offset = (first.getDay() + 6) % 7 // Monday-first
  const start = new Date(year, month, 1 - offset)
  const cells: Date[] = []
  for (let i = 0; i < 42; i++) cells.push(new Date(start.getFullYear(), start.getMonth(), start.getDate() + i))
  return cells
}

export function Calendar({ value, onSelect, initialMonth }: CalendarProps) {
  const t = useT()
  const today = React.useMemo(() => startOfDay(new Date()), [])
  const base = initialMonth ?? value ?? today
  const [view, setView] = React.useState({ y: base.getFullYear(), m: base.getMonth() })
  const [focused, setFocused] = React.useState<Date>(value ?? today)
  const gridRef = React.useRef<HTMLDivElement>(null)

  React.useEffect(() => {
    if (value) {
      setView({ y: value.getFullYear(), m: value.getMonth() })
      setFocused(value)
    }
  }, [value?.getTime()]) // eslint-disable-line react-hooks/exhaustive-deps

  const cells = React.useMemo(() => buildMonthGrid(view.y, view.m), [view.y, view.m])

  const shiftMonth = (delta: number) => {
    const d = new Date(view.y, view.m + delta, 1)
    setView({ y: d.getFullYear(), m: d.getMonth() })
  }

  const moveFocus = (deltaDays: number) => {
    const next = new Date(focused.getFullYear(), focused.getMonth(), focused.getDate() + deltaDays)
    setFocused(next)
    if (next.getMonth() !== view.m || next.getFullYear() !== view.y) {
      setView({ y: next.getFullYear(), m: next.getMonth() })
    }
    requestAnimationFrame(() => {
      const el = gridRef.current?.querySelector<HTMLButtonElement>(`[data-date="${next.toDateString()}"]`)
      el?.focus()
    })
  }

  const onKeyDown = (e: React.KeyboardEvent) => {
    switch (e.key) {
      case "ArrowLeft": e.preventDefault(); moveFocus(-1); break
      case "ArrowRight": e.preventDefault(); moveFocus(1); break
      case "ArrowUp": e.preventDefault(); moveFocus(-7); break
      case "ArrowDown": e.preventDefault(); moveFocus(7); break
      case "PageUp": e.preventDefault(); shiftMonth(-1); break
      case "PageDown": e.preventDefault(); shiftMonth(1); break
      case "Enter":
      case " ": e.preventDefault(); onSelect(focused); break
    }
  }

  return (
    <div className="w-[252px] select-none" onKeyDown={onKeyDown}>
      <div className="flex items-center justify-between px-1 pb-2">
        <button
          type="button"
          aria-label={t("core.datePicker.prevMonth")}
          onClick={() => shiftMonth(-1)}
          className="flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <ChevronLeftIcon className="h-4 w-4" />
        </button>
        <div className="text-body font-medium capitalize">
          {monthName(view.y, view.m)} {view.y}
        </div>
        <button
          type="button"
          aria-label={t("core.datePicker.nextMonth")}
          onClick={() => shiftMonth(1)}
          className="flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <ChevronRightIcon className="h-4 w-4" />
        </button>
      </div>
      <div className="grid grid-cols-7 px-1">
        {WEEKDAY_KEYS.map((w, i) => (
          <div key={w} className="py-1 text-center text-meta font-medium text-muted-foreground">
            {weekdayShort(t, i)}
          </div>
        ))}
      </div>
      <div ref={gridRef} role="grid" className="grid grid-cols-7 px-1">
        {cells.map((d) => {
          const inMonth = d.getMonth() === view.m
          const isToday = sameDay(d, today)
          const isSelected = value ? sameDay(d, value) : false
          const isFocused = sameDay(d, focused)
          const weekend = d.getDay() === 0 || d.getDay() === 6
          return (
            <button
              key={d.toDateString()}
              type="button"
              role="gridcell"
              data-date={d.toDateString()}
              tabIndex={isFocused ? 0 : -1}
              aria-selected={isSelected}
              aria-label={t("core.datePicker.dayMonthYear", { day: d.getDate(), month: monthShort(t, d.getMonth()), year: d.getFullYear() })}
              onClick={() => { setFocused(d); onSelect(d) }}
              className={cn(
                "mx-auto flex h-8 w-8 items-center justify-center rounded-md text-body tabular-nums transition-colors",
                "hover:bg-accent",
                // three roles: weekdays primary, weekends secondary, days of the next/previous month muted
                !inMonth && "text-muted-foreground",
                inMonth && weekend && "text-ink-secondary",
                isToday && !isSelected && "font-semibold text-primary ring-1 ring-inset ring-primary/40",
                isSelected && "bg-primary text-primary-foreground hover:bg-primary/90",
              )}
            >
              {d.getDate()}
            </button>
          )
        })}
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Time field (typed HH:mm + scroll list, 24h)
// ---------------------------------------------------------------------------

interface TimeFieldProps {
  value: { h: number; m: number } | null
  onChange: (t: { h: number; m: number }) => void
  step?: number
  autoFocus?: boolean
}

function TimeField({ value, onChange, step = 5, autoFocus }: TimeFieldProps) {
  const t = useT()
  const [text, setText] = React.useState(value ? `${pad(value.h)}:${pad(value.m)}` : "")
  const listRef = React.useRef<HTMLDivElement>(null)

  React.useEffect(() => {
    setText(value ? `${pad(value.h)}:${pad(value.m)}` : "")
  }, [value?.h, value?.m]) // eslint-disable-line react-hooks/exhaustive-deps

  const slots = React.useMemo(() => {
    const out: { h: number; m: number }[] = []
    for (let h = 0; h < 24; h++) for (let m = 0; m < 60; m += step) out.push({ h, m })
    return out
  }, [step])

  React.useEffect(() => {
    if (!value || !listRef.current) return
    const el = listRef.current.querySelector<HTMLElement>(`[data-time="${pad(value.h)}:${pad(value.m)}"]`)
    el?.scrollIntoView({ block: "center" })
  }, [value?.h, value?.m]) // eslint-disable-line react-hooks/exhaustive-deps

  const commit = () => {
    const parsed = parseTimeString(text)
    if (parsed) onChange(parsed)
    else setText(value ? `${pad(value.h)}:${pad(value.m)}` : "")
  }

  return (
    <div className="flex w-[104px] flex-col gap-2">
      <input
        autoFocus={autoFocus}
        inputMode="numeric"
        placeholder={t("core.datePicker.timePlaceholder")}
        value={text}
        onChange={(e) => setText(e.target.value.replace(/[^\d:.]/g, "").slice(0, 5))}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") { e.preventDefault(); commit() }
          if (e.key === "ArrowUp" || e.key === "ArrowDown") {
            e.preventDefault()
            const cur = value ?? { h: 9, m: 0 }
            let total = cur.h * 60 + cur.m + (e.key === "ArrowUp" ? step : -step)
            total = ((total % 1440) + 1440) % 1440
            onChange({ h: Math.floor(total / 60), m: total % 60 })
          }
        }}
        className="h-8 w-full rounded-sm border border-input bg-background px-2 text-center text-body tabular-nums text-foreground"
      />
      <div ref={listRef} className="h-[232px] overflow-y-auto rounded-md border border-hairline py-1">
        {slots.map((s) => {
          const label = `${pad(s.h)}:${pad(s.m)}`
          const selected = value?.h === s.h && value?.m === s.m
          return (
            <button
              key={label}
              type="button"
              data-time={label}
              onClick={() => onChange(s)}
              className={cn(
                "mx-1 flex w-[calc(100%-8px)] items-center justify-center rounded-md py-1 text-meta tabular-nums transition-colors hover:bg-accent",
                selected && "bg-primary text-primary-foreground hover:bg-primary/90",
              )}
            >
              {label}
            </button>
          )
        })}
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Presets
// ---------------------------------------------------------------------------

type Preset = { label: string; compute: () => Date }

function presetsFor(withTime: boolean, t: Translate): Preset[] {
  const at = (d: Date, h: number, m = 0) => { const r = new Date(d); r.setHours(h, m, 0, 0); return r }
  const today = new Date()
  return [
    { label: t("common.today"), compute: () => (withTime ? at(today, Math.min(23, today.getHours() + 1)) : startOfDay(today)) },
    { label: t("core.datePicker.tomorrow9"), compute: () => at(new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1), 9) },
    ...(withTime
      ? [{ label: t("core.datePicker.inAnHour"), compute: () => { const r = new Date(); r.setMinutes(Math.ceil(r.getMinutes() / 5) * 5, 0, 0); r.setHours(r.getHours() + 1); return r } }]
      : []),
    {
      label: t("core.datePicker.weekend"),
      compute: () => {
        const dow = (today.getDay() + 6) % 7 // Mon=0
        const toSat = dow >= 5 ? 7 - dow + 5 : 5 - dow
        return at(new Date(today.getFullYear(), today.getMonth(), today.getDate() + toSat), 10)
      },
    },
    { label: t("core.datePicker.inAWeek"), compute: () => at(new Date(today.getFullYear(), today.getMonth(), today.getDate() + 7), withTime ? 9 : 0) },
  ]
}

// ---------------------------------------------------------------------------
// Trigger
// ---------------------------------------------------------------------------

function CalendarGlyph(props: React.SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" {...props}>
      <rect x="2" y="3" width="12" height="11" rx="2" />
      <path d="M2 6.5h12M5.5 1.5v3M10.5 1.5v3" />
    </svg>
  )
}

function ClockGlyph(props: React.SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" {...props}>
      <circle cx="8" cy="8" r="6" />
      <path d="M8 4.5V8l2.5 1.5" />
    </svg>
  )
}

interface TriggerProps {
  label: string | null
  placeholder: string
  icon: "calendar" | "clock"
  disabled?: boolean
  clearable?: boolean
  onClear?: () => void
  className?: string
  id?: string
  size?: "sm" | "md"
}

const PickerTrigger = React.forwardRef<HTMLButtonElement, TriggerProps & React.ButtonHTMLAttributes<HTMLButtonElement>>(
  ({ label, placeholder, icon, disabled, clearable, onClear, className, size = "md", ...rest }, ref) => {
    const t = useT()
    const Icon = icon === "calendar" ? CalendarGlyph : ClockGlyph
    return (
      <button
        ref={ref}
        type="button"
        disabled={disabled}
        {...rest}
        className={cn(
          "group flex w-full items-center gap-2 rounded-sm border border-input bg-background px-3 text-start text-body text-foreground transition-colors",
          "disabled:cursor-not-allowed disabled:opacity-50 data-[state=open]:outline data-[state=open]:outline-2 data-[state=open]:outline-primary/40",
          size === "md" ? "h-9" : "h-7 text-meta px-2",
          className,
        )}
      >
        <Icon className="h-4 w-4 shrink-0 text-muted-foreground" />
        <span className={cn("min-w-0 flex-1 truncate", !label && "text-muted-foreground")}>{label ?? placeholder}</span>
        {clearable && label && !disabled && (
          <span
            role="button"
            aria-label={t("core.datePicker.clear")}
            tabIndex={-1}
            onClick={(e) => { e.stopPropagation(); e.preventDefault(); onClear?.() }}
            onPointerDown={(e) => e.stopPropagation()}
            className="-mr-1 flex h-5 w-5 items-center justify-center rounded-sm text-muted-foreground opacity-0 transition-opacity hover:bg-accent hover:text-foreground group-hover:opacity-100 group-focus-visible:opacity-100"
          >
            <Cross2Icon className="h-3 w-3" />
          </span>
        )}
      </button>
    )
  },
)
PickerTrigger.displayName = "PickerTrigger"

// ---------------------------------------------------------------------------
// Public pickers
// ---------------------------------------------------------------------------

export interface DatePickerProps {
  value: Date | null
  onChange: (value: Date | null) => void
  placeholder?: string
  disabled?: boolean
  clearable?: boolean
  className?: string
  id?: string
  size?: "sm" | "md"
  align?: "start" | "center" | "end"
}

function PickerShell({
  withTime,
  value,
  onChange,
  placeholder,
  disabled,
  clearable = true,
  className,
  id,
  size,
  align = "start",
}: DatePickerProps & { withTime: boolean }) {
  const t = useT()
  const [open, setOpen] = React.useState(false)
  const [draft, setDraft] = React.useState<Date | null>(value)

  React.useEffect(() => { if (open) setDraft(value) }, [open]) // eslint-disable-line react-hooks/exhaustive-deps

  const presets = React.useMemo(() => presetsFor(withTime, t), [withTime, open, t]) // eslint-disable-line react-hooks/exhaustive-deps

  const applyDay = (d: Date) => {
    const r = new Date(d)
    if (withTime) {
      const t = draft ?? value
      r.setHours(t ? t.getHours() : 9, t ? t.getMinutes() : 0, 0, 0)
      setDraft(r)
      onChange(r)
    } else {
      r.setHours(0, 0, 0, 0)
      onChange(r)
      setOpen(false)
    }
  }

  const applyTime = (t: { h: number; m: number }) => {
    const base = draft ?? value ?? startOfDay(new Date())
    const r = new Date(base)
    r.setHours(t.h, t.m, 0, 0)
    setDraft(r)
    onChange(r)
  }

  const applyPreset = (p: Preset) => {
    const d = p.compute()
    setDraft(d)
    onChange(d)
    setOpen(false)
  }

  const label = value ? formatHumanDate(value, { withTime }) : null
  const timeValue = draft ?? value

  return (
    <Popover open={open} onOpenChange={disabled ? undefined : setOpen}>
      <PopoverTrigger asChild>
        <PickerTrigger
          id={id}
          size={size}
          label={label}
          placeholder={placeholder ?? (withTime ? t("core.datePicker.dateTime") : t("core.datePicker.pickDate"))}
          icon="calendar"
          disabled={disabled}
          clearable={clearable}
          onClear={() => onChange(null)}
          className={className}
        />
      </PopoverTrigger>
      <PopoverContent forceDark={false} align={align} className="w-auto p-3" onOpenAutoFocus={(e) => e.preventDefault()}>
        <div className="flex gap-3">
          <div className="flex flex-col gap-1 border-r border-hairline pr-3">
            {presets.map((p) => (
              <button
                key={p.label}
                type="button"
                onClick={() => applyPreset(p)}
                className="whitespace-nowrap rounded-md px-2 py-1 text-start text-meta text-foreground transition-colors hover:bg-accent"
              >
                {p.label}
              </button>
            ))}
            <div className="mt-auto pt-1">
              <button
                type="button"
                disabled={!value}
                onClick={() => { onChange(null); setOpen(false) }}
                className="whitespace-nowrap rounded-md px-2 py-1 text-start text-meta text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40"
              >
                {t("core.datePicker.clear")}
              </button>
            </div>
          </div>
          <Calendar value={value} onSelect={applyDay} />
          {withTime && (
            <div className="border-l border-hairline pl-3">
              <TimeField
                value={timeValue ? { h: timeValue.getHours(), m: timeValue.getMinutes() } : null}
                onChange={applyTime}
              />
            </div>
          )}
        </div>
        {withTime && (
          <div className="mt-3 flex items-center justify-between border-t border-hairline pt-2">
            <span className="text-meta text-muted-foreground">{value ? formatHumanDate(value, { withTime: true }) : t("core.datePicker.notSelected")}</span>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="rounded-md bg-primary px-3 py-1 text-meta font-medium text-primary-foreground hover:bg-primary/90"
            >
              {t("common.done")}
            </button>
          </div>
        )}
      </PopoverContent>
    </Popover>
  )
}

export function DatePicker(props: DatePickerProps) {
  return <PickerShell {...props} withTime={false} />
}

export function DateTimePicker(props: DatePickerProps) {
  return <PickerShell {...props} withTime />
}

export interface TimePickerProps {
  /** "HH:mm" or null */
  value: string | null
  onChange: (value: string | null) => void
  step?: number
  placeholder?: string
  disabled?: boolean
  clearable?: boolean
  className?: string
  id?: string
  size?: "sm" | "md"
  align?: "start" | "center" | "end"
}

export function TimePicker({
  value,
  onChange,
  step = 5,
  placeholder,
  disabled,
  clearable = false,
  className,
  id,
  size,
  align = "start",
}: TimePickerProps) {
  const t = useT()
  const [open, setOpen] = React.useState(false)
  const parsed = parseTimeString(value)
  return (
    <Popover open={open} onOpenChange={disabled ? undefined : setOpen}>
      <PopoverTrigger asChild>
        <PickerTrigger
          id={id}
          size={size}
          label={parsed ? `${pad(parsed.h)}:${pad(parsed.m)}` : null}
          placeholder={placeholder ?? t("core.datePicker.time")}
          icon="clock"
          disabled={disabled}
          clearable={clearable}
          onClear={() => onChange(null)}
          className={className}
        />
      </PopoverTrigger>
      <PopoverContent forceDark={false} align={align} className="w-auto p-2">
        <TimeField
          autoFocus
          step={step}
          value={parsed}
          onChange={(t) => onChange(`${pad(t.h)}:${pad(t.m)}`)}
        />
      </PopoverContent>
    </Popover>
  )
}
