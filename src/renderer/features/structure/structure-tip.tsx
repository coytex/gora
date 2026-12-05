"use client"

import type { ReactNode } from "react"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "../../components/ui/tooltip"

/** The tooltip of a header icon: the app's own tooltip (short delay, shown on keyboard focus too), below the control. */
export function Tip({ label, children }: { label: string; children: ReactNode }) {
  return (
    <TooltipProvider delayDuration={250} skipDelayDuration={400}>
      <Tooltip>
        <TooltipTrigger asChild>{children}</TooltipTrigger>
        <TooltipContent side="bottom">{label}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  )
}
