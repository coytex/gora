"use client"

import type { ReactNode } from "react"
import { ChevronLeft, Plus, Search } from "../../icons/gora"
import { cn } from "../../lib/utils"
import { useT } from "../../lib/i18n"
import { DashboardSidebarToggle } from "./dashboard-sidebar-toggle"
import { NavigationButtons } from "../layout/dashboard-navigation"
import { usePhoneShell } from "../mobile-shell/viewport"
import { phoneNav, usePhoneTop } from "../mobile-shell/phone/phone-nav"

export type DashHeaderNavItem = {
  id: string
  label: string
  active?: boolean
  onClick: () => void
}

type DashboardHeaderProps = {
  /** Page title — plain text, no icon */
  title?: string
  /** Quiet meta to the right of title (date, counts) */
  meta?: ReactNode
  /** Optional control between toggle and title (e.g. back) */
  leading?: ReactNode
  /** Text tabs like Vault / Graph */
  nav?: DashHeaderNavItem[]
  /** Compact search in the action cluster */
  search?: {
    value: string
    onChange: (value: string) => void
    placeholder?: string
    className?: string
  }
  /** Right-side actions (prefer <DashHeaderButton>) */
  actions?: ReactNode
  className?: string
}

/**
 * Shared Dashboard top bar — matches Notes vault chrome:
 * h-10, back / forward first, no section icons, text actions, one search height.
 */
export function DashboardHeader({
  title,
  meta,
  leading,
  nav,
  search,
  actions,
  className,
}: DashboardHeaderProps) {
  const t = useT()
  // On a phone the system Back and ‹ do what the desktop arrows and the sidebar toggle did (docs/PHONE-SHELL.md)
  const phone = usePhoneShell()
  const top = usePhoneTop()
  return (
    <header className={cn("dash-header gora-drag-region", className)}>
      {phone ? (
        top.kind === "section" && <button type="button" className="gora-dh-back" aria-label={t("phoneServices.settings.back")} onClick={() => phoneNav.close()}><ChevronLeft size={24} /></button>
      ) : (
        <>
          <NavigationButtons />
          <DashboardSidebarToggle />
        </>
      )}
      {leading}

      {nav && nav.length > 0 ? (
        <nav className="dash-header-nav">
          {nav.map((item) => (
            <button
              key={item.id}
              type="button"
              className={cn(item.active && "is-active")}
              onClick={item.onClick}
            >
              {item.label}
            </button>
          ))}
        </nav>
      ) : title ? (
        <div className="dash-header-title">{title}</div>
      ) : null}

      {meta != null && meta !== false ? (
        <div className="dash-header-meta">{meta}</div>
      ) : null}

      <div className="dash-header-actions">
        {search ? (
          <label className="dash-header-search">
            <Search className="dash-header-search-icon" />
            <input
              value={search.value}
              onChange={(e) => search.onChange(e.target.value)}
              placeholder={search.placeholder ?? "Search…"}
              className={search.className}
            />
          </label>
        ) : null}
        {actions}
      </div>
    </header>
  )
}

export function DashHeaderButton({
  children,
  onClick,
  active,
  danger,
  primary,
  className,
  title,
  type = "button",
  disabled,
}: {
  children: ReactNode
  onClick?: () => void
  active?: boolean
  danger?: boolean
  /** Filled emphasis (use for primary create actions) */
  primary?: boolean
  className?: string
  title?: string
  type?: "button" | "submit"
  disabled?: boolean
}) {
  return (
    <button
      type={type}
      title={title}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "dash-header-btn",
        active && "is-active",
        danger && "is-danger",
        primary && "is-primary",
        className,
      )}
    >
      {children}
    </button>
  )
}

/** Canonical header CTA: + label on filled background */
export function DashHeaderNewButton({
  children,
  onClick,
  disabled,
  title,
}: {
  children?: ReactNode
  onClick?: () => void
  disabled?: boolean
  title?: string
}) {
  const t = useT()
  // A phone header has no room for a text button: the + stands alone and the label becomes its name
  const phone = usePhoneShell()
  const label = children ?? t("common.create")
  return (
    <DashHeaderButton
      primary
      className={phone ? "is-icon-only" : undefined}
      onClick={onClick}
      disabled={disabled}
      title={phone ? title ?? (typeof label === "string" ? label : undefined) : title}
    >
      <Plus className="h-4 w-4" strokeWidth={2.25} />
      {phone ? null : label}
    </DashHeaderButton>
  )
}
