"use client"

import {
  forwardRef,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type KeyboardEvent,
  type UIEvent,
} from "react"
import { Clock } from "../../icons/gora"
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
  PopoverTrigger,
} from "../../components/ui/popover"
import { cn } from "../../lib/utils"
import { useT } from "../../lib/i18n"
import { DatePicker } from "../../components/ui/date-picker"

type FieldProps = Omit<
  ComponentProps<"input">,
  "type" | "value" | "onChange" | "size"
> & {
  value: string
  onChange: (value: string) => void
  /** `sm` matches calendar quick-add; `md` matches standard Input. */
  size?: "sm" | "md"
}

const HOURS = Array.from({ length: 24 }, (_, i) => i)
const MINUTES = Array.from({ length: 60 }, (_, i) => i)
const ITEM_H = 32
const VISIBLE = 5
const PAD = Math.floor(VISIBLE / 2) * ITEM_H

function fieldClass(size: "sm" | "md" | undefined, className?: string) {
  return cn(
    "gora-native-field",
    size === "md" && "gora-native-field--md",
    className,
  )
}

function pad2(n: number) {
  return String(n).padStart(2, "0")
}

function formatTime(h: number, m: number) {
  return `${pad2(h)}:${pad2(m)}`
}

function parseTime(value: string): { h: number; m: number } | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim())
  if (!match) return null
  const h = Number(match[1])
  const m = Number(match[2])
  if (!Number.isInteger(h) || !Number.isInteger(m)) return null
  if (h < 0 || h > 23 || m < 0 || m > 59) return null
  return { h, m }
}

/** Accept `HHmm`, `H:mm`, `HH:mm`, with optional trailing digits while typing. */
function normalizeTypedTime(raw: string): string | null {
  const digits = raw.replace(/\D/g, "")
  if (digits.length === 0) return ""
  if (digits.length < 3) return null
  if (digits.length === 3) {
    const h = Number(digits.slice(0, 1))
    const m = Number(digits.slice(1))
    if (h > 9 || m > 59) return null
    return formatTime(h, m)
  }
  const h = Number(digits.slice(0, 2))
  const m = Number(digits.slice(2, 4))
  if (h > 23 || m > 59) return null
  return formatTime(h, m)
}

function splitDateTime(value: string): { date: string; time: string } {
  if (!value) return { date: "", time: "" }
  const [date = "", timePart = ""] = value.split("T")
  const time = timePart.slice(0, 5)
  return { date, time }
}

function joinDateTime(date: string, time: string): string {
  if (!date) return ""
  const hhmm = time || "00:00"
  return `${date}T${hhmm}`
}

function displayTime(value: string) {
  return parseTime(value) ? value : ""
}

// ─── Scroll wheel column ────────────────────────────────────────────────────

function TimeWheelColumn({
  label,
  values,
  value,
  onChange,
  active,
}: {
  label: string
  values: number[]
  value: number
  onChange: (next: number) => void
  active: boolean
}) {
  const scrollerRef = useRef<HTMLDivElement>(null)
  const settleTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const suppressScroll = useRef(false)

  const scrollToValue = useCallback(
    (n: number, behavior: ScrollBehavior = "auto") => {
      const el = scrollerRef.current
      if (!el) return
      suppressScroll.current = true
      el.scrollTo({ top: n * ITEM_H, behavior })
      requestAnimationFrame(() => {
        suppressScroll.current = false
      })
    },
    [],
  )

  useLayoutEffect(() => {
    if (!active) return
    scrollToValue(value, "auto")
  }, [active, value, scrollToValue])

  const onScroll = (_e: UIEvent<HTMLDivElement>) => {
    if (suppressScroll.current) return
    const el = scrollerRef.current
    if (!el) return
    if (settleTimer.current) clearTimeout(settleTimer.current)
    settleTimer.current = setTimeout(() => {
      const idx = Math.round(el.scrollTop / ITEM_H)
      const clamped = Math.max(0, Math.min(values.length - 1, idx))
      el.scrollTo({ top: clamped * ITEM_H, behavior: "smooth" })
      onChange(values[clamped]!)
    }, 80)
  }

  useEffect(() => {
    return () => {
      if (settleTimer.current) clearTimeout(settleTimer.current)
    }
  }, [])

  return (
    <div className="gora-time-wheel" role="listbox" aria-label={label}>
      <div
        ref={scrollerRef}
        className="gora-time-wheel-scroller"
        onScroll={onScroll}
        onKeyDown={(e) => {
          if (e.key === "ArrowUp" || e.key === "ArrowDown") {
            e.preventDefault()
            const delta = e.key === "ArrowUp" ? -1 : 1
            const next = Math.max(0, Math.min(values.length - 1, value + delta))
            onChange(values[next]!)
            scrollToValue(next, "smooth")
          }
        }}
        tabIndex={0}
      >
        <div style={{ height: PAD }} aria-hidden />
        {values.map((n) => {
          const selected = n === value
          return (
            <button
              key={n}
              type="button"
              role="option"
              aria-selected={selected}
              className={cn(
                "gora-time-wheel-item",
                selected && "gora-time-wheel-item--selected",
              )}
              onClick={() => {
                onChange(n)
                scrollToValue(n, "smooth")
              }}
            >
              {pad2(n)}
            </button>
          )
        })}
        <div style={{ height: PAD }} aria-hidden />
      </div>
    </div>
  )
}

function TimePickerPanel({
  value,
  onChange,
}: {
  value: string
  onChange: (next: string) => void
}) {
  const t = useT()
  const parsed = parseTime(value) ?? { h: 9, m: 0 }
  const [h, setH] = useState(parsed.h)
  const [m, setM] = useState(parsed.m)

  useEffect(() => {
    const next = parseTime(value)
    if (!next) return
    setH(next.h)
    setM(next.m)
  }, [value])

  const commit = (nextH: number, nextM: number) => {
    setH(nextH)
    setM(nextM)
    onChange(formatTime(nextH, nextM))
  }

  return (
    <div className="gora-time-picker">
      <div className="gora-time-picker-header">
        <span className="gora-time-picker-live">{formatTime(h, m)}</span>
        <span className="gora-time-picker-hint">{t("calendarBoards.timeField.hour24")}</span>
      </div>
      <div className="gora-time-picker-wheels">
        <div className="gora-time-picker-selection" aria-hidden />
        <div className="gora-time-picker-fade gora-time-picker-fade--top" aria-hidden />
        <div className="gora-time-picker-fade gora-time-picker-fade--bottom" aria-hidden />
        <TimeWheelColumn
          label={t("calendarBoards.timeField.hours")}
          values={HOURS}
          value={h}
          onChange={(next) => commit(next, m)}
          active
        />
        <div className="gora-time-picker-colon" aria-hidden>
          :
        </div>
        <TimeWheelColumn
          label={t("calendarBoards.timeField.minutes")}
          values={MINUTES}
          value={m}
          onChange={(next) => commit(h, next)}
          active
        />
      </div>
      <div className="gora-time-picker-labels">
        <span>{t("calendarBoards.timeField.hourShort")}</span>
        <span />
        <span>{t("calendarBoards.timeField.minuteShort")}</span>
      </div>
    </div>
  )
}

// ─── TimeField ──────────────────────────────────────────────────────────────

/**
 * Custom 24h time picker — glass trigger + scroll wheels (not native OS input).
 * Value format: `HH:mm` (or empty).
 */
export const TimeField = forwardRef<HTMLInputElement, FieldProps>(
  function TimeField(
    {
      value,
      onChange,
      className,
      size = "sm",
      disabled,
      placeholder = "--:--",
      "aria-label": ariaLabelProp,
      id,
      name,
      onBlur,
      onFocus,
      onKeyDown,
      ...props
    },
    ref,
  ) {
    const t = useT()
    const ariaLabel = ariaLabelProp ?? t("calendarBoards.timeField.time")
    const autoId = useId()
    const inputId = id ?? autoId
    const [open, setOpen] = useState(false)
    const [draft, setDraft] = useState(displayTime(value))
    const [editing, setEditing] = useState(false)
    const inputRef = useRef<HTMLInputElement | null>(null)

    useEffect(() => {
      if (!editing) setDraft(displayTime(value))
    }, [value, editing])

    const setInputRef = useCallback(
      (node: HTMLInputElement | null) => {
        inputRef.current = node
        if (typeof ref === "function") ref(node)
        else if (ref) ref.current = node
      },
      [ref],
    )

    const commitDraft = (raw: string) => {
      const trimmed = raw.trim()
      if (!trimmed) {
        onChange("")
        setDraft("")
        return
      }
      const normalized =
        normalizeTypedTime(trimmed) ??
        (parseTime(trimmed) ? trimmed : null)
      if (normalized !== null) {
        onChange(normalized)
        setDraft(normalized)
      } else {
        setDraft(displayTime(value))
      }
    }

    const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
      onKeyDown?.(e)
      if (e.defaultPrevented) return

      if (e.key === "Enter") {
        e.preventDefault()
        commitDraft(draft)
        setEditing(false)
        setOpen(false)
        inputRef.current?.blur()
        return
      }
      if (e.key === "Escape") {
        e.preventDefault()
        setDraft(displayTime(value))
        setEditing(false)
        setOpen(false)
        return
      }
      if (e.key === "ArrowUp" || e.key === "ArrowDown") {
        e.preventDefault()
        const parsed = parseTime(draft || value) ?? { h: 9, m: 0 }
        const delta = e.key === "ArrowUp" ? 1 : -1
        if (e.shiftKey) {
          const nextM = (parsed.m + delta + 60) % 60
          const next = formatTime(parsed.h, nextM)
          onChange(next)
          setDraft(next)
        } else {
          const nextH = (parsed.h + delta + 24) % 24
          const next = formatTime(nextH, parsed.m)
          onChange(next)
          setDraft(next)
        }
        setOpen(true)
      }
    }

    return (
      <Popover
        open={open && !disabled}
        onOpenChange={(next) => {
          if (disabled) return
          setOpen(next)
          if (!next) {
            commitDraft(draft)
            setEditing(false)
          }
        }}
      >
        <PopoverAnchor asChild>
          <div
            className={cn(
              fieldClass(size, className),
              "gora-time-field gora-time-field--custom",
              open && "gora-time-field--open",
              disabled && "gora-time-field--disabled",
            )}
          >
            <input
              {...props}
              ref={setInputRef}
              id={inputId}
              name={name}
              type="text"
              inputMode="numeric"
              autoComplete="off"
              spellCheck={false}
              disabled={disabled}
              aria-label={ariaLabel}
              aria-haspopup="dialog"
              aria-expanded={open}
              placeholder={placeholder}
              value={draft}
              className="gora-time-field-input"
              onFocus={(e) => {
                setEditing(true)
                onFocus?.(e)
              }}
              onBlur={(e) => {
                const related = e.relatedTarget as Node | null
                const root = e.currentTarget.closest(".gora-time-field")
                if (related && root?.contains(related)) return
                if (!open) {
                  commitDraft(draft)
                  setEditing(false)
                }
                onBlur?.(e)
              }}
              onChange={(e) => {
                const next = e.target.value
                setDraft(next)
                setEditing(true)
                const normalized = normalizeTypedTime(next)
                if (normalized !== null && normalized !== "") {
                  onChange(normalized)
                } else if (next.trim() === "") {
                  onChange("")
                }
              }}
              onKeyDown={handleKeyDown}
              onClick={() => {
                if (!disabled) setOpen(true)
              }}
            />
            <PopoverTrigger asChild>
              <button
                type="button"
                tabIndex={-1}
                disabled={disabled}
                className="gora-time-field-affix"
                aria-label={t("calendarBoards.timeField.openPicker", { label: ariaLabel.toLowerCase() })}
              >
                <Clock className="size-4" strokeWidth={2} />
              </button>
            </PopoverTrigger>
          </div>
        </PopoverAnchor>
        <PopoverContent
          align="start"
          sideOffset={6}
          className="gora-time-picker-popover w-auto min-w-0 overflow-hidden p-0"
          onOpenAutoFocus={(e) => e.preventDefault()}
          onCloseAutoFocus={(e) => e.preventDefault()}
        >
          <TimePickerPanel
            value={
              parseTime(value)
                ? value
                : draft && parseTime(draft)
                  ? draft
                  : "09:00"
            }
            onChange={(next) => {
              onChange(next)
              setDraft(next)
            }}
          />
        </PopoverContent>
      </Popover>
    )
  },
)

// ─── DateField ──────────────────────────────────────────────────────────────

function ymdToDate(value: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!m) return null
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  return Number.isNaN(d.getTime()) ? null : d
}

function dateToYmd(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
}

type DateFieldProps = {
  /** `YYYY-MM-DD` (local) or "" for none. */
  value: string
  onChange: (value: string) => void
  size?: "sm" | "md"
  className?: string
  disabled?: boolean
  id?: string
  placeholder?: string
  /** Show the clear (×) control. Default true. */
  clearable?: boolean
  "aria-label"?: string
}

/**
 * Date-only field on the shared DatePicker (ru presets + calendar popover).
 * String in / string out so existing `YYYY-MM-DD` forms keep working.
 */
export function DateField({ value, onChange, className, size = "md", disabled, id, placeholder, clearable = true, "aria-label": ariaLabel }: DateFieldProps) {
  return (
    <span className={cn("inline-flex", className)} aria-label={ariaLabel}>
      <DatePicker
        id={id}
        value={ymdToDate(value)}
        onChange={(d) => onChange(d ? dateToYmd(d) : "")}
        size={size}
        disabled={disabled}
        placeholder={placeholder}
        clearable={clearable}
        className="w-full"
      />
    </span>
  )
}

type DateTimeFieldProps = Omit<FieldProps, "size"> & {
  /** Hide the time control (e.g. all-day events). */
  dateOnly?: boolean
  size?: "sm" | "md"
}

/**
 * Date + custom time. Value format: `YYYY-MM-DDTHH:mm` (local).
 */
export const DateTimeField = forwardRef<HTMLDivElement, DateTimeFieldProps>(
  function DateTimeField(
    {
      value,
      onChange,
      className,
      dateOnly = false,
      disabled,
      size = "md",
      "aria-label": ariaLabelProp,
    },
    ref,
  ) {
    const t = useT()
    const ariaLabel = ariaLabelProp ?? t("calendarBoards.timeField.dateTime")
    const { date, time } = splitDateTime(value)

    return (
      <div
        ref={ref}
        role="group"
        aria-label={ariaLabel}
        className={cn("gora-datetime-field min-w-0", className)}
      >
        {/* The date takes the remaining width and may shrink; the time keeps its own width. */}
        <DateField
          className="min-w-0 flex-1"
          value={date}
          onChange={(nextDate) =>
            onChange(joinDateTime(nextDate, time || "09:00"))
          }
          disabled={disabled}
          size={size}
          aria-label={t("calendarBoards.timeField.dateOf", { label: ariaLabel })}
        />
        {!dateOnly ? (
          <TimeField
            value={time || "09:00"}
            onChange={(nextTime) =>
              onChange(date ? joinDateTime(date, nextTime) : "")
            }
            disabled={disabled || !date}
            size={size}
            aria-label={t("calendarBoards.timeField.timeOf", { label: ariaLabel })}
          />
        ) : null}
      </div>
    )
  },
)
