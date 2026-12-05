import type { ReactNode } from "react"
import { Key } from "../../icons/gora"
import { useT } from "../../lib/i18n"

const glyph = "inline-block flex-shrink-0"

function Full({ mark, text }: { mark: ReactNode; text: string }) {
  return (
    <li className="flex min-w-0 items-start gap-2 text-meta text-foreground" data-testid="structure-legend-full-entry">
      <span className="flex h-4 w-5 flex-shrink-0 items-center justify-center" aria-hidden="true">{mark}</span>
      <span className="min-w-0">{text}</span>
    </li>
  )
}

/**
 * The full sentences of what every mark of a drawing means, each with its glyph. The map and the data view each get their
 * own; the tab shows them inside its one info panel.
 */
export function LegendEntries({ view, frames }: { view: "map" | "data"; /** The data view draws frames (a big schema, or several services). */ frames?: boolean }) {
  const t = useT()
  const tile = <span className={`${glyph} h-2 w-3.5 rounded-sm bg-foreground/25`} />
  const line = <span className={`${glyph} h-px w-3.5 bg-foreground/50`} />
  const frame = <span className={`${glyph} h-2.5 w-4 rounded-sm bg-foreground/10 ring-1 ring-foreground/15`} />
  const planned = <span className={`${glyph} h-2 w-3.5 rounded-sm border border-dashed border-foreground/50`} />
  const diverged = <span className={`${glyph} h-1.5 w-1.5 rounded-full bg-amber-500`} />
  const card = <span className="font-mono text-[10px] leading-none">1N</span>
  const key = <Key className="h-3 w-3" />
  return (
    <ul className="flex flex-col gap-1.5" aria-label={t("structure.legend.title")}>
      {view === "map" ? (
        <>
          <Full mark={tile} text={t("structure.legendMap.tile")} />
          <Full mark={line} text={t("structure.legendMap.line")} />
          <Full mark={frame} text={t("structure.legendMap.frame")} />
          <Full mark={planned} text={t("structure.legendMap.planned")} />
          <Full mark={diverged} text={t("structure.legendMap.diverged")} />
        </>
      ) : (
        <>
          <Full mark={tile} text={t("structure.legendData.tile")} />
          <Full mark={line} text={t("structure.legendData.line")} />
          {frames ? <Full mark={frame} text={t("structure.legendData.frame")} /> : null}
          <Full mark={card} text={t("structure.legendData.card")} />
          <Full mark={key} text={t("structure.legendData.key")} />
        </>
      )}
    </ul>
  )
}
