/**
 * ColorPicker — swatch popover (12 curated accents + custom hex), replaces `<input type="color">`.
 *
 *   <ColorPicker value="#3b82f6" onChange={(hex) => …} disabled? size="sm"|"md" className? aria-label? />
 *   `value` may be null → shows an empty swatch. `onChange` always receives a lower-case "#rrggbb".
 *
 * Exported: ACCENT_COLORS (the curated palette), normalizeHex().
 */
import * as React from "react"
import { CheckIcon } from "@radix-ui/react-icons"
import { cn } from "../../lib/utils"
import { translate, useT } from "../../lib/i18n"
import { Popover, PopoverContent, PopoverTrigger } from "./popover"

const accent = (value: string, key: string) => ({ value, get name() { return translate(`core.colorPicker.colors.${key}`) } })
/** `name` is read in the current language at access time. */
export const ACCENT_COLORS: { value: string; name: string }[] = [
  accent("#ef4444", "red"),
  accent("#f97316", "orange"),
  accent("#f59e0b", "amber"),
  accent("#eab308", "yellow"),
  accent("#22c55e", "green"),
  accent("#14b8a6", "teal"),
  accent("#0ea5e9", "sky"),
  accent("#3b82f6", "blue"),
  accent("#6366f1", "indigo"),
  accent("#a855f7", "purple"),
  accent("#ec4899", "pink"),
  accent("#64748b", "gray"),
]

export function normalizeHex(raw: string): string | null {
  let s = raw.trim().replace(/^#/, "").toLowerCase()
  if (/^[0-9a-f]{3}$/.test(s)) s = s.split("").map((c) => c + c).join("")
  return /^[0-9a-f]{6}$/.test(s) ? `#${s}` : null
}

export interface ColorPickerProps {
  value: string | null
  onChange: (hex: string) => void
  disabled?: boolean
  size?: "sm" | "md"
  className?: string
  "aria-label"?: string
  /** Show the hex value next to the swatch in the trigger. */
  showValue?: boolean
  align?: "start" | "center" | "end"
}

export function ColorPicker({
  value,
  onChange,
  disabled,
  size = "md",
  className,
  showValue,
  align = "start",
  "aria-label": ariaLabel,
}: ColorPickerProps) {
  const t = useT()
  const [open, setOpen] = React.useState(false)
  const normalized = value ? normalizeHex(value) : null
  const [hex, setHex] = React.useState(normalized ?? "")

  React.useEffect(() => { if (open) setHex(normalized ?? "") }, [open, normalized])

  const commitHex = () => {
    const n = normalizeHex(hex)
    if (n) { onChange(n); setHex(n) }
    else setHex(normalized ?? "")
  }

  const swatch = size === "sm" ? "h-4 w-4" : "h-5 w-5"

  return (
    <Popover open={open} onOpenChange={disabled ? undefined : setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={ariaLabel ?? t("core.colorPicker.color")}
          disabled={disabled}
          className={cn(
            "inline-flex items-center gap-2 rounded-sm border border-input bg-background text-body text-foreground transition-colors",
            "data-[state=open]:outline data-[state=open]:outline-2 data-[state=open]:outline-primary/40",
            "disabled:cursor-not-allowed disabled:opacity-50",
            size === "sm" ? "h-7 px-1" : "h-9 px-2",
            className,
          )}
        >
          <span
            className={cn(swatch, "shrink-0 rounded-full ring-1 ring-inset ring-black/10 dark:ring-white/15")}
            style={normalized ? { backgroundColor: normalized } : { backgroundImage: "linear-gradient(135deg, transparent 45%, hsl(var(--muted-foreground)) 45%, hsl(var(--muted-foreground)) 55%, transparent 55%)" }}
          />
          {showValue && <span className="font-mono text-meta text-muted-foreground">{normalized ?? "—"}</span>}
        </button>
      </PopoverTrigger>
      <PopoverContent forceDark={false} align={align} className="w-auto min-w-0 p-3">
        <div className="grid grid-cols-6 gap-2">
          {ACCENT_COLORS.map((c) => {
            const active = c.value === normalized
            return (
              <button
                key={c.value}
                type="button"
                title={c.name}
                aria-label={c.name}
                aria-pressed={active}
                onClick={() => { onChange(c.value); setOpen(false) }}
                style={{ backgroundColor: c.value }}
                className={cn(
                  "flex h-7 w-7 items-center justify-center rounded-full text-white transition-shadow",
                  "ring-1 ring-inset ring-black/10 hover:ring-foreground/30",
                  active && "ring-2 ring-offset-2 ring-offset-popover ring-foreground/60",
                )}
              >
                {active && <CheckIcon className="h-4 w-4 drop-shadow" />}
              </button>
            )
          })}
        </div>
        <form
          className="mt-3 flex items-center gap-2 border-t border-hairline pt-3"
          onSubmit={(e) => { e.preventDefault(); commitHex(); if (normalizeHex(hex)) setOpen(false) }}
        >
          <span
            className="h-6 w-6 shrink-0 rounded-sm ring-1 ring-inset ring-black/10 dark:ring-white/15"
            style={{ backgroundColor: normalizeHex(hex) ?? normalized ?? "transparent" }}
          />
          <input
            value={hex}
            onChange={(e) => setHex(e.target.value.replace(/[^#0-9a-fA-F]/g, "").slice(0, 7))}
            onBlur={commitHex}
            placeholder="#rrggbb"
            spellCheck={false}
            aria-label={t("core.colorPicker.customHex")}
            className="h-7 w-[108px] rounded-sm border border-input bg-background px-2 font-mono text-meta text-foreground"
          />
          <button
            type="submit"
            disabled={!normalizeHex(hex)}
            className="h-7 rounded-md bg-primary px-2 text-meta font-medium text-primary-foreground hover:bg-primary/90 disabled:bg-muted disabled:text-muted-foreground disabled:shadow-[inset_0_0_0_1px_theme(colors.hairline.DEFAULT)]"
          >
            {t("core.colorPicker.ok")}
          </button>
        </form>
      </PopoverContent>
    </Popover>
  )
}
