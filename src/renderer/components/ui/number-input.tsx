/**
 * NumberInput — text field with − / + steppers, locale-friendly parsing (accepts "1,5"),
 * min/max/step clamping and an optional suffix (unit / currency).
 *
 *   <NumberInput value={number|null} onChange={(n: number|null) => …}
 *                min? max? step? precision? suffix="₽" placeholder? disabled? size="sm"|"md" allowEmpty? />
 *
 * `onChange(null)` fires only when `allowEmpty` is true and the field is cleared;
 * otherwise clearing re-commits the last valid (or min) value on blur.
 */
import * as React from "react"
import { useT } from "../../lib/i18n"
import { MinusIcon, PlusIcon } from "@radix-ui/react-icons"
import { cn } from "../../lib/utils"

export interface NumberInputProps {
  value: number | null
  onChange: (value: number | null) => void
  min?: number
  max?: number
  step?: number
  /** Decimal places shown after commit. Defaults to the step's precision. */
  precision?: number
  suffix?: React.ReactNode
  prefix?: React.ReactNode
  placeholder?: string
  disabled?: boolean
  readOnly?: boolean
  allowEmpty?: boolean
  size?: "sm" | "md"
  className?: string
  inputClassName?: string
  id?: string
  name?: string
  "aria-label"?: string
  /** Hide the − / + buttons (keyboard ↑/↓ still work). */
  hideSteppers?: boolean
  onBlur?: () => void
}

function precisionOf(step: number): number {
  const s = String(step)
  const i = s.indexOf(".")
  return i === -1 ? 0 : s.length - i - 1
}

export function parseLocaleNumber(raw: string): number | null {
  const cleaned = raw.replace(/\s/g, "").replace(",", ".")
  if (cleaned === "" || cleaned === "-" || cleaned === ".") return null
  const n = Number(cleaned)
  return Number.isFinite(n) ? n : null
}

export const NumberInput = React.forwardRef<HTMLInputElement, NumberInputProps>(function NumberInput(
  {
    value,
    onChange,
    min,
    max,
    step = 1,
    precision,
    suffix,
    prefix,
    placeholder,
    disabled,
    readOnly,
    allowEmpty,
    size = "md",
    className,
    inputClassName,
    id,
    name,
    hideSteppers,
    onBlur,
    "aria-label": ariaLabel,
  },
  ref,
) {
  const t = useT()
  const digits = precision ?? precisionOf(step)
  const format = React.useCallback(
    (n: number | null) => (n === null || Number.isNaN(n) ? "" : n.toFixed(digits).replace(".", ",")),
    [digits],
  )
  const [text, setText] = React.useState(() => format(value))
  const [focused, setFocused] = React.useState(false)

  React.useEffect(() => {
    if (!focused) setText(format(value))
  }, [value, focused, format])

  const clamp = (n: number) => {
    let r = n
    if (min !== undefined) r = Math.max(min, r)
    if (max !== undefined) r = Math.min(max, r)
    return Number(r.toFixed(digits))
  }

  const commit = (raw: string) => {
    const parsed = parseLocaleNumber(raw)
    if (parsed === null) {
      if (allowEmpty) { onChange(null); setText(""); return }
      const fallback = value ?? min ?? 0
      setText(format(fallback))
      if (value !== fallback) onChange(fallback)
      return
    }
    const next = clamp(parsed)
    setText(format(next))
    if (next !== value) onChange(next)
  }

  const nudge = (dir: 1 | -1) => {
    if (disabled || readOnly) return
    const base = parseLocaleNumber(text) ?? value ?? (min ?? 0)
    const next = clamp(base + dir * step)
    setText(format(next))
    onChange(next)
  }

  const atMin = min !== undefined && value !== null && value <= min
  const atMax = max !== undefined && value !== null && value >= max
  const h = size === "sm" ? "h-7" : "h-9"

  const stepperBtn = "flex h-full w-7 shrink-0 items-center justify-center text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-30 disabled:hover:bg-transparent disabled:cursor-not-allowed outline-none focus-visible:bg-accent"

  return (
    <div
      className={cn(
        "group inline-flex items-stretch overflow-hidden rounded-sm border border-input bg-background text-foreground transition-colors",
        "focus-within:outline focus-within:outline-2 focus-within:outline-primary/40",
        disabled && "cursor-not-allowed opacity-50",
        h,
        className,
      )}
    >
      {!hideSteppers && (
        <button type="button" tabIndex={-1} aria-label={t("core.numberInput.decrease")} disabled={disabled || readOnly || atMin} onClick={() => nudge(-1)} className={cn(stepperBtn, "border-r border-hairline")}>
          <MinusIcon className="h-4 w-4" />
        </button>
      )}
      {prefix && <span className="flex items-center pl-2 text-meta text-muted-foreground">{prefix}</span>}
      <input
        ref={ref}
        id={id}
        name={name}
        type="text"
        inputMode="decimal"
        aria-label={ariaLabel}
        value={text}
        placeholder={placeholder}
        disabled={disabled}
        readOnly={readOnly}
        onFocus={() => setFocused(true)}
        onBlur={() => { setFocused(false); commit(text); onBlur?.() }}
        onChange={(e) => setText(e.target.value.replace(/[^\d.,\-\s]/g, ""))}
        onKeyDown={(e) => {
          if (e.key === "ArrowUp") { e.preventDefault(); nudge(1) }
          else if (e.key === "ArrowDown") { e.preventDefault(); nudge(-1) }
          else if (e.key === "Enter") { commit(text) }
        }}
        className={cn(
          "min-w-0 flex-1 bg-transparent px-2 text-center tabular-nums outline-none placeholder:text-muted-foreground",
          size === "sm" ? "text-meta" : "text-body",
          inputClassName,
        )}
      />
      {suffix && <span className={cn("flex select-none items-center pr-2 text-muted-foreground", "text-meta")}>{suffix}</span>}
      {!hideSteppers && (
        <button type="button" tabIndex={-1} aria-label={t("core.numberInput.increase")} disabled={disabled || readOnly || atMax} onClick={() => nudge(1)} className={cn(stepperBtn, "border-l border-hairline")}>
          <PlusIcon className="h-4 w-4" />
        </button>
      )}
    </div>
  )
})
