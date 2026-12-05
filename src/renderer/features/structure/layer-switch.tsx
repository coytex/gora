"use client"

import type { KeyboardEvent } from "react"
import { LayerInterface, LayerLinks, LayerServer } from "../../icons/gora"
import { useT } from "../../lib/i18n"
import { cn } from "../../lib/utils"
import { STRUCTURE_LAYERS, type StructureLayer } from "./layers-model"
import { Tip } from "./structure-tip"

const ICONS = { server: LayerServer, interface: LayerInterface, links: LayerLinks } as const

/**
 * The layer switch of the Схема tab: «Сервер / Интерфейс / Связи». Three icon buttons in the look of the view tabs;
 * the active one shows its word (unless the header is narrow), the others are an icon with a tooltip.
 */
export function LayerSwitch({ value, onChange, counts, showLabel, ariaLabel }: { value: StructureLayer; onChange: (next: StructureLayer) => void; counts?: Partial<Record<StructureLayer, number | null>>; showLabel: boolean; ariaLabel: string }) {
  const t = useT()
  const move = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return
    const n = STRUCTURE_LAYERS.length
    const next = STRUCTURE_LAYERS[(STRUCTURE_LAYERS.indexOf(value) + (event.key === "ArrowRight" ? 1 : n - 1)) % n]
    if (!next) return
    event.preventDefault()
    onChange(next)
    event.currentTarget.querySelector<HTMLElement>(`[data-layer="${next}"]`)?.focus()
  }
  return (
    <div role="tablist" aria-label={ariaLabel} className="flex h-7 min-w-0 flex-shrink-0 items-center gap-0.5" onKeyDown={move} data-testid="structure-layer-switch">
      {STRUCTURE_LAYERS.map((layer) => {
        const active = layer === value
        const Icon = ICONS[layer]
        const name = t(`structure.layers.${layer}`)
        const count = counts?.[layer]
        return (
          <Tip key={layer} label={name}>
            <button
              type="button"
              role="tab"
              aria-selected={active}
              tabIndex={active ? 0 : -1}
              aria-label={name}
              data-layer={layer}
              data-testid={`structure-layer-${layer}`}
              onClick={() => onChange(layer)}
              className={cn(
                "flex h-7 flex-shrink-0 items-center gap-1 rounded-md px-1.5 text-meta tabular-nums transition-colors",
                active ? "bg-foreground/[0.08] text-foreground" : "text-muted-foreground hover:bg-foreground/[0.05] hover:text-foreground",
              )}
            >
              <Icon className={cn("h-3.5 w-3.5 flex-shrink-0", active ? (layer === "server" ? "text-primary" : "text-[#0034FF]") : "text-muted-foreground")} />
              {active && showLabel ? <span className="whitespace-nowrap font-medium" data-testid="structure-layer-label">{name}</span> : null}
              {count !== null && count !== undefined ? <span className={active && showLabel ? "text-muted-foreground" : undefined} data-testid="structure-layer-count">{count}</span> : null}
            </button>
          </Tip>
        )
      })}
    </div>
  )
}
