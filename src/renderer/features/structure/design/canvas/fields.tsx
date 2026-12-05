"use client"

import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react"
import { createPortal } from "react-dom"
import { Check, ChevronDown } from "../../../../icons/gora"
import { cn } from "../../../../lib/utils"

/** Gives the keyboard back to the editor (a field that was just committed would otherwise leave it on the page body). */
export function focusEditor(from: EventTarget | null): void {
  (from instanceof Element ? from.closest("[data-canvas-root]") as HTMLElement | null : null)?.focus()
}
export const iconBtn = "flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-foreground/[0.08] hover:text-foreground disabled:opacity-40 disabled:hover:bg-transparent"
const numField = "h-6 w-full min-w-0 rounded bg-foreground/[0.06] px-1.5 text-meta tabular-nums text-foreground outline-none focus:ring-1 focus:ring-ring disabled:opacity-50"
export const selectField = "h-6 w-full min-w-0 rounded bg-foreground/[0.06] px-1 text-meta text-foreground outline-none focus:ring-1 focus:ring-ring disabled:opacity-50"

/** A number the owner types: committed on Enter or blur, Escape drops it, a comma is a decimal point. */
export function NumberField({ label, value, disabled, onCommit, title, testId, suffix, className }: { label: ReactNode; value: number | undefined; disabled?: boolean; onCommit: (v: number) => void; title?: string; testId?: string; suffix?: string; className?: string }) {
  const [text, setText] = useState<string | null>(null)
  const shown = value === undefined ? "" : String(Math.round(value * 100) / 100)
  const commit = () => {
    if (text === null) return
    const n = Number(text.replace(",", "."))
    if (text.trim() !== "" && Number.isFinite(n) && n !== value) onCommit(n)
    setText(null)
  }
  return (
    <label className={cn("flex min-w-0 items-center gap-1 text-meta text-muted-foreground", className)} title={title}>
      <span className="flex w-4 flex-shrink-0 items-center justify-center">{label}</span>
      <input
        className={numField}
        value={text ?? shown}
        disabled={disabled}
        inputMode="decimal"
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e: ReactKeyboardEvent<HTMLInputElement>) => { if (e.key === "Enter") { commit(); focusEditor(e.target) } else if (e.key === "Escape") { setText(null); focusEditor(e.target) } }}
        data-testid={testId ?? (typeof label === "string" ? `canvas-field-${label}` : undefined)}
      />
      {suffix ? <span className="flex-shrink-0 text-muted-foreground">{suffix}</span> : null}
    </label>
  )
}

/** A short text, committed on Enter or blur. */
export function TextField({ value, disabled, onCommit, placeholder, testId, className }: { value: string; disabled?: boolean; onCommit: (v: string) => void; placeholder?: string; testId?: string; className?: string }) {
  const [text, setText] = useState<string | null>(null)
  const commit = () => { if (text !== null && text !== value) onCommit(text); setText(null) }
  return (
    <input
      className={cn(numField, "tabular-nums", className)}
      value={text ?? value}
      disabled={disabled}
      placeholder={placeholder}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => { if (e.key === "Enter") { commit(); focusEditor(e.target) } else if (e.key === "Escape") { setText(null); focusEditor(e.target) } }}
      data-testid={testId}
    />
  )
}

export function Section({ title, action, children, testId }: { title: string; action?: ReactNode; children: ReactNode; testId?: string }) {
  return (
    <section className="flex flex-col gap-1.5 border-t border-border pt-2" data-testid={testId}>
      <div className="flex h-5 items-center justify-between gap-1">
        <h3 className="text-meta font-medium text-foreground">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  )
}

/** A row of exclusive choices drawn as small buttons. */
export function Seg<T extends string>({ value, options, onPick, disabled, label, testId }: { value: T | undefined; options: ReadonlyArray<{ value: T; label: ReactNode; title: string }>; onPick: (v: T) => void; disabled?: boolean; label?: string; testId?: string }) {
  return (
    <div className="flex min-w-0 rounded bg-foreground/[0.06] p-0.5" role="group" aria-label={label} data-testid={testId}>
      {options.map((o) => (
        <button key={o.value} type="button" disabled={disabled} title={o.title} aria-label={o.title} aria-pressed={o.value === value} onClick={() => onPick(o.value)} className={cn("flex h-5 min-w-0 flex-1 items-center justify-center rounded-sm px-1 text-meta disabled:opacity-50", o.value === value ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground")} data-value={o.value}>
          {o.label}
        </button>
      ))}
    </div>
  )
}

export interface SelectOption<T extends string = string> { value: T; label: string; group?: string }

/**
 * A short list of choices in Gora's own popup (not the system one): a compact trigger, a list under it (above when there is no room),
 * closed by a pick, Escape or a press outside. The list is drawn in the body so a scrolling panel never clips it.
 */
export function Select<T extends string>({ value, options, onChange, disabled, label, testId, className, placeholder }: { value: T | undefined; options: ReadonlyArray<SelectOption<T>>; onChange: (v: T) => void; disabled?: boolean; label?: string; testId?: string; className?: string; placeholder?: string }) {
  const [open, setOpen] = useState(false)
  const [at, setAt] = useState<{ left: number; top?: number; bottom?: number; width: number } | null>(null)
  const btn = useRef<HTMLButtonElement | null>(null)
  const list = useRef<HTMLDivElement | null>(null)
  const cur = options.find((o) => o.value === value)
  useEffect(() => {
    if (!open) return
    const down = (e: Event) => { if (e.target instanceof Node && (btn.current?.contains(e.target) || list.current?.contains(e.target))) return; setOpen(false) }
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); setOpen(false); btn.current?.focus() } }
    document.addEventListener("pointerdown", down, true)
    document.addEventListener("keydown", key, true)
    return () => { document.removeEventListener("pointerdown", down, true); document.removeEventListener("keydown", key, true) }
  }, [open])
  const toggle = () => {
    if (open) { setOpen(false); return }
    const r = btn.current?.getBoundingClientRect()
    if (r) {
      const room = window.innerHeight - r.bottom
      const width = Math.max(r.width, 132)
      const left = Math.max(4, Math.min(r.left, window.innerWidth - width - 4))
      setAt(room < 180 && r.top > room ? { left, bottom: window.innerHeight - r.top + 2, width } : { left, top: r.bottom + 2, width })
    }
    setOpen(true)
  }
  let lastGroup: string | undefined
  return (
    <>
      <button ref={btn} type="button" disabled={disabled} onClick={(e) => { e.stopPropagation(); toggle() }} aria-label={label} aria-haspopup="listbox" aria-expanded={open} title={cur?.label ?? label} className={cn("flex h-6 w-full min-w-0 items-center justify-between gap-1 rounded bg-foreground/[0.06] pl-1.5 pr-1 text-left text-meta text-foreground outline-none hover:bg-foreground/[0.1] focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50 disabled:hover:bg-foreground/[0.06]", className)} data-testid={testId} data-value={value ?? ""}>
        <span className={cn("min-w-0 flex-1 truncate", !cur && "text-muted-foreground")}>{cur?.label ?? placeholder ?? ""}</span>
        <ChevronDown className="h-3 w-3 flex-shrink-0 text-muted-foreground" aria-hidden />
      </button>
      {open && at && typeof document !== "undefined" ? createPortal(
        <div ref={list} role="listbox" aria-label={label} className="fixed z-[200] max-h-[220px] overflow-y-auto rounded-md bg-popover p-0.5 text-popover-foreground shadow-md ring-1 ring-border" style={{ left: at.left, top: at.top, bottom: at.bottom, width: at.width }} data-testid="canvas-select-list">
          {options.map((o) => {
            const head = o.group && o.group !== lastGroup ? <p key={`g:${o.group}`} className="px-1.5 pb-0.5 pt-1 text-meta text-muted-foreground">{o.group}</p> : null
            lastGroup = o.group
            return (
              <div key={`${o.group ?? ""}|${o.value}`}>
                {head}
                <button type="button" role="option" aria-selected={o.value === value} data-value={o.value} className={cn("flex h-6 w-full items-center gap-1 rounded px-1.5 text-left text-meta hover:bg-foreground/[0.08]", o.value === value ? "text-foreground" : "text-foreground/85")} onClick={(e) => { e.stopPropagation(); setOpen(false); onChange(o.value); focusEditor(btn.current) }}>
                  <span className="min-w-0 flex-1 truncate">{o.label}</span>
                  {o.value === value ? <Check className="h-3 w-3 flex-shrink-0 text-muted-foreground" aria-hidden /> : null}
                </button>
              </div>
            )
          })}
        </div>,
        document.body,
      ) : null}
    </>
  )
}
