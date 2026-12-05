"use client"

import { Check, ChevronRight } from "../../../icons/gora"
import { useT } from "../../../lib/i18n"
import { cn } from "../../../lib/utils"
import type { DesignOverview } from "../../../../shared/design-findings"
import type { DesignModeId } from "./registry"

export type StageId = "brand" | "screens" | "layout"
export type StageState = "done" | "review" | "changed" | "todo" | "progress"
export interface StageStatus { status: "approved" | "proposed"; changedSinceApproval: boolean; files: number }
export interface StageStep { id: StageId; state: StageState; progress?: { built: number; total: number } }

function approvalState(stage: StageStatus | undefined): StageState {
  if (!stage) return "todo"
  if (stage.changedSinceApproval) return "changed"
  if (stage.status === "approved") return "done"
  return stage.files > 0 ? "review" : "todo"
}

/** The three steps of the interface layer (Бренд → Экраны → Вёрстка) and where each stands (the last counts accepted screens of all); pure, so it is testable without React. */
export function stageBarModel(stages: Record<"brand" | "ux", StageStatus>, overview: DesignOverview, pipeline?: { accepted: number; total: number }): StageStep[] {
  // the layout pipeline counts a screen done when the owner accepted it; without the pipeline's answer, when its code exists
  const total = pipeline ? pipeline.total : overview.screens.length
  const built = pipeline ? pipeline.accepted : overview.screens.filter((s) => s.built).length
  const layout: StageStep = total === 0
    ? { id: "layout", state: "todo" }
    : { id: "layout", state: built === total ? "done" : "progress", progress: { built, total } }
  return [{ id: "brand", state: approvalState(stages.brand) }, { id: "screens", state: approvalState(stages.ux) }, layout]
}

/** The strip over the interface layer: «Бренд ✓ → Экраны · на утверждении → Вёрстка 4/12». Each step opens its mode. */
export function StageBar({ overview, stages, active, onOpen, pipeline }: { overview: DesignOverview; stages: Record<"brand" | "ux", StageStatus>; active: DesignModeId; onOpen: (mode: "brand" | "screens" | "layout") => void; pipeline?: { accepted: number; total: number } }) {
  const t = useT()
  const steps = stageBarModel(stages, overview, pipeline)
  return (
    <div role="group" aria-label={t("structure.layers.stage.label")} className="flex min-w-0 flex-wrap items-center gap-x-0.5 gap-y-1" data-testid="design-stage-bar">
      {steps.map((step, index) => {
        const isActive = active === step.id
        const word =
          step.state === "review" ? t("structure.layers.stage.proposed")
          : step.state === "changed" ? t("structure.layers.stage.changed")
          : step.progress ? t("structure.layers.stage.progress", { built: step.progress.built, total: step.progress.total })
          : null
        return (
          <div key={step.id} className="flex min-w-0 items-center gap-0.5">
            {index > 0 ? <ChevronRight className="h-3 w-3 flex-shrink-0 text-muted-foreground/60" /> : null}
            <button
              type="button"
              data-testid={`design-stage-${step.id}`}
              data-state={step.state}
              aria-current={isActive ? "step" : undefined}
              onClick={() => onOpen(step.id)}
              className={cn(
                "flex h-7 min-w-0 items-center gap-1 rounded-md px-1.5 text-meta transition-colors",
                isActive ? "bg-foreground/[0.08] text-foreground" : "text-muted-foreground hover:bg-foreground/[0.05] hover:text-foreground",
              )}
            >
              <span className="truncate font-medium">{t(`structure.layers.stage.${step.id}`)}</span>
              {step.state === "done" ? <Check className="h-3 w-3 flex-shrink-0 text-[#0034FF]" aria-label={t("structure.layers.stage.approved")} /> : null}
              {word ? <span className={cn("truncate tabular-nums", step.state === "changed" ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground")} data-testid="design-stage-status">{word}</span> : null}
            </button>
          </div>
        )
      })}
    </div>
  )
}
