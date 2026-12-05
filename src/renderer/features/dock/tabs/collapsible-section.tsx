"use client"

import { useAtom } from "jotai"
import type { ReactNode } from "react"
import { ChevronRight } from "../../../icons/gora"
import { cn } from "../../../lib/utils"
import { WidgetSection } from "../../details-sidebar/widget-section"
import { overviewCollapsedAtom } from "./tab-state"

/**
 * A section of «Сведения» that folds. Folding is the only setting a section has (the visibility and order
 * settings are gone), and it is remembered. `whenCollapsed` is the one quiet line kept under a folded title.
 */
export function CollapsibleSection({
  id,
  title,
  meta,
  defaultOpen = true,
  whenCollapsed,
  children,
}: {
  id: string
  title: string
  /** Quiet text on the right of the title, like «3/7» */
  meta?: ReactNode
  defaultOpen?: boolean
  whenCollapsed?: ReactNode
  children: ReactNode
}) {
  const [collapsed, setCollapsed] = useAtom(overviewCollapsedAtom)
  const open = !(collapsed[id] ?? !defaultOpen)
  const toggle = () => setCollapsed({ ...collapsed, [id]: open })

  return (
    <WidgetSection>
      <button
        type="button"
        aria-expanded={open}
        onClick={toggle}
        className="flex h-6 w-full select-none items-center gap-2 rounded-sm text-left"
      >
        <span className="shrink-0 text-meta font-medium text-ink-secondary">{title}</span>
        <span className="flex-1" />
        {meta && <span className="text-meta tabular-nums text-muted-foreground">{meta}</span>}
        <ChevronRight className={cn("size-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-90")} />
      </button>
      {open ? <div className="mt-1">{children}</div> : whenCollapsed ? <div className="mt-1">{whenCollapsed}</div> : null}
    </WidgetSection>
  )
}
