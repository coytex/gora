import { useEffect, useState, type HTMLAttributes, type ReactNode } from "react"
import { ChevronLeft, Info } from "../../icons/gora"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "../../components/ui/tooltip"
import { cn } from "../../lib/utils"

/**
 * The settings layout system. Every page is one vertical scroll of
 * `SettingsSection`s; each section holds one `SettingsGroup` of `SettingsRow`s
 * (or free content on the same grid). Embedded feature panels render inside a
 * section and must not bring their own page title or outer padding.
 */

/** A titled section of a page: the anchor search and deep links land on. */
export function SettingsSection({ id, title, description, actions, children, className, ...rest }: {
  id?: string
  title?: ReactNode
  description?: ReactNode
  /** Right-aligned header actions: icon buttons, a status, a small ghost button. */
  actions?: ReactNode
  children?: ReactNode
} & Omit<HTMLAttributes<HTMLElement>, "title">) {
  return <section className={cn("settings-section", className)} data-settings-section={id} tabIndex={id ? -1 : undefined} {...rest}>
    {(title || description || actions) && <header className="settings-section-header">
      <div className="settings-section-heading">
        {title && <h2>{title}</h2>}
        {description && <p>{description}</p>}
      </div>
      {actions && <div className="settings-section-actions">{actions}</div>}
    </header>}
    {children}
  </section>
}

/** One quiet container per section; its children are rows separated by hairlines. */
export function SettingsGroup({ children, className, ...rest }: { children: ReactNode } & HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("settings-group", className)} {...rest}>{children}</div>
}

/** Label + description on the left, the control on the right. */
export function SettingsRow({ label, description, htmlFor, children, className, stacked = false, ...rest }: {
  label?: ReactNode
  description?: ReactNode
  /** The control's id, so the label focuses it. */
  htmlFor?: string
  /** The control sits under the label (wide inputs, text areas). */
  stacked?: boolean
  children?: ReactNode
} & HTMLAttributes<HTMLDivElement>) {
  const Label = htmlFor ? "label" : "span"
  return <div className={cn("settings-row", stacked && "settings-row-stacked", className)} {...rest}>
    {(label || description) && <div className="settings-row-copy">
      {label && <Label className="settings-row-label" {...(htmlFor ? { htmlFor } : {})}>{label}</Label>}
      {description && <div className="settings-row-description">{description}</div>}
    </div>}
    {children !== undefined && children !== null && <div className="settings-row-control">{children}</div>}
  </div>
}

export type SettingsStatusTone = "neutral" | "ok" | "warning" | "error" | "busy"

/** An inline status line: dot + text, left-aligned where it describes the section. */
export function SettingsStatus({ tone = "neutral", children, className, ...rest }: { tone?: SettingsStatusTone; children: ReactNode } & HTMLAttributes<HTMLParagraphElement>) {
  return <p className={cn("settings-status", className)} data-tone={tone} role="status" {...rest}><span className="settings-status-dot" aria-hidden="true" />{children}</p>
}

/** A short muted explanation under a group or a control. */
export function SettingsCaption({ children, className, ...rest }: { children: ReactNode } & HTMLAttributes<HTMLParagraphElement>) {
  return <p className={cn("settings-caption", className)} {...rest}>{children}</p>
}

/** A left-aligned row of real buttons: the primary first, then secondaries. */
export function SettingsActions({ children, className, ...rest }: { children: ReactNode } & HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("settings-actions", className)} {...rest}>{children}</div>
}

/** A collapsed section at the bottom of a page; opens when a link or search lands on it. */
export function SettingsDisclosure({ id, title, description, info, open: requested, children }: { id: string; title: string; description?: string; info?: string; open: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(requested)
  useEffect(() => { if (requested) setOpen(true) }, [requested])
  return <section className="settings-section settings-disclosure" data-settings-section={id} tabIndex={-1}>
    {info ? <div className="settings-disclosure-head">
      <button type="button" className="settings-disclosure-toggle" aria-expanded={open} onClick={() => setOpen(value => !value)}>
        <ChevronLeft aria-hidden="true" /><span>{title}</span>
      </button>
      <SettingsInfo text={info} />
    </div> : <button type="button" className="settings-disclosure-toggle" aria-expanded={open} onClick={() => setOpen(value => !value)}>
      <ChevronLeft aria-hidden="true" /><span>{title}</span>
    </button>}
    {description && <p className="settings-disclosure-description">{description}</p>}
    {open && <div className="settings-disclosure-body">{children}</div>}
  </section>
}

/** Secondary help behind an info icon: the hint is a tooltip, not a line of text under the row. */
export function SettingsInfo({ text, className }: { text: string; className?: string }) {
  return <TooltipProvider delayDuration={150}><Tooltip>
    <TooltipTrigger asChild><button type="button" className={cn("settings-info", className)} aria-label={text}><Info aria-hidden="true" /></button></TooltipTrigger>
    <TooltipContent side="top" className="max-w-[300px]">{text}</TooltipContent>
  </Tooltip></TooltipProvider>
}
