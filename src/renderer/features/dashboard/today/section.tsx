"use client"

import type { ReactNode } from "react"
import { ArrowUpRight } from "../../../icons/gora"
import { cn } from "../../../lib/utils"
import { useT } from "../../../lib/i18n"

/**
 * A running head: a sentence-case label, optional meta on the right. The label is
 * the link to the full section — no «Все» buttons, no icons.
 */
export function RunningHead({ title, meta, onOpen }: { title: string; meta?: ReactNode; onOpen?: () => void }) {
  const t = useT()
  return (
    <header className="today-runhead">
      <h2 className="today-runhead-title">
        {onOpen ? (
          <button type="button" className="today-runhead-link" onClick={onOpen} title={t("hub.section.open", { title })}>
            {title}
            <ArrowUpRight aria-hidden="true" />
          </button>
        ) : (
          title
        )}
      </h2>
      {meta ? <span className="today-runhead-meta">{meta}</span> : null}
    </header>
  )
}

/**
 * A block of either column, separated from its neighbours by a hairline.
 * Both columns use the same block, so their labels share one top edge and
 * one label→content gap.
 */
export function TodaySection({
  title,
  meta,
  onOpen,
  children,
  className,
}: {
  title: string
  meta?: ReactNode
  onOpen?: () => void
  children: ReactNode
  className?: string
}) {
  return (
    <section className={cn("today-section", className)}>
      <RunningHead title={title} meta={meta} onOpen={onOpen} />
      {children}
    </section>
  )
}

/** A plain underlined text link in the page's voice. */
export function TextLink({ children, onClick, disabled, className }: { children: ReactNode; onClick: () => void; disabled?: boolean; className?: string }) {
  return (
    <button type="button" className={cn("today-link", className)} onClick={onClick} disabled={disabled}>
      {children}
    </button>
  )
}

export function Skeleton({ className }: { className?: string }) {
  return <div className={cn("today-skeleton", className)} aria-hidden="true" />
}
