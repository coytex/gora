import { ChevronDown } from "../../icons/gora"
import { useState, type ReactNode } from "react"
import { cn } from "../../lib/utils"

export type ProviderTone = "ok" | "warn" | "off" | "busy"

/** Provider status as a dot and quiet text (the SettingsStatus look), no filled pill. */
export function ProviderStatus({ tone, children }: { tone: ProviderTone; children: ReactNode }) {
  return (
    <span
      data-tone={tone}
      className={cn(
        "provider-card-status inline-flex shrink-0 items-center gap-2 text-meta",
        tone === "off" ? "text-muted-foreground" : "text-foreground",
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          "provider-card-status-dot h-2 w-2 shrink-0 rounded-full",
          tone === "ok" && "bg-positive",
          tone === "warn" && "bg-warning",
          tone === "busy" && "bg-primary",
          tone === "off" && "bg-muted-foreground",
        )}
      />
      {children}
    </span>
  )
}

/**
 * One provider row: icon, name, live status and a body with its connect
 * options. Collapsed by default once connected so the list stays scannable.
 */
export function ProviderCard({
  icon,
  iconClassName,
  title,
  subtitle,
  tone,
  statusText,
  defaultOpen,
  bare,
  children,
}: {
  icon: ReactNode
  iconClassName?: string
  title: string
  subtitle: string
  tone: ProviderTone
  /** Omitted for a card that has no state yet (a new connection). */
  statusText?: string
  defaultOpen?: boolean
  /** Only the body, no frame or header: the provider drawer already names the provider and its status. */
  bare?: boolean
  children: ReactNode
}) {
  const [open, setOpen] = useState(defaultOpen ?? tone !== "ok")
  const [visited, setVisited] = useState(open)
  if (bare) return <div className="provider-card-body space-y-3 min-w-0">{children}</div>
  return (
    <div
      className={cn(
        "provider-card rounded-lg bg-background",
        "shadow-[0_0_0_0.5px_rgba(0,0,0,0.15),0_1px_2px_rgba(0,0,0,0.08)] dark:shadow-[0_0_0_0.5px_rgba(255,255,255,0.1),0_1px_2px_rgba(0,0,0,0.3)]",
      )}
    >
      <button
        type="button"
        onClick={() => { setVisited(true); setOpen((value) => !value) }}
        className="provider-card-header flex w-full items-center gap-3 p-3 text-left"
        aria-expanded={open}
      >
        <div
          className={cn(
            "provider-card-icon flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-muted text-foreground",
            iconClassName,
          )}
        >
          {icon}
        </div>
        <div className="provider-card-copy min-w-0 flex-1">
          <div className="provider-card-title text-caption font-medium">{title}</div>
          <div className="provider-card-subtitle truncate text-meta text-muted-foreground">{subtitle}</div>
        </div>
        {statusText && <ProviderStatus tone={tone}>{statusText}</ProviderStatus>}
        <ChevronDown
          className={cn("provider-card-chevron h-4 w-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-180")}
        />
      </button>
      {visited && <div hidden={!open} className="provider-card-body space-y-3 border-t border-hairline px-3 pb-3 pt-3">{children}</div>}
    </div>
  )
}

/** Segmented switch between a provider's connect methods. */
export function MethodTabs<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T
  options: Array<{ id: T; label: string }>
  onChange: (value: T) => void
}) {
  return (
    <div className="provider-method-tabs flex items-center rounded-md bg-muted p-1">
      {options.map((option) => (
        <button
          key={option.id}
          type="button"
          data-state={value === option.id ? "active" : "inactive"}
          onClick={() => onChange(option.id)}
          className={cn(
            "provider-method-tab h-6 flex-1 rounded-sm px-2 text-meta font-medium transition-colors",
            value === option.id
              ? "bg-background text-foreground shadow-soft"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  )
}
