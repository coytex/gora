import { useState } from "react"
import { ChevronDown, ChevronRight } from "../../../../icons/gora"
import { formatDate, useT } from "../../../../lib/i18n"
import type { DesignBrandOption } from "../../../../../shared/design"
import { brandPalettes, historyLine, rationaleOf, SWATCH_NAMES } from "./brand-model"
import { FontSpecimen, SwatchRow } from "./brand-parts"

/**
 * The brands the agent replaced, newest first (the last five are kept). View only: nothing here picks, restores or deletes one. A row opens to
 * the old brand's palettes, fonts and rationale. Entries of the earlier file format (a title and a one-line rationale) read the same way.
 */
export function BrandHistory({ entries }: { entries: readonly DesignBrandOption[] }) {
  const t = useT()
  const [open, setOpen] = useState<string | null>(null)
  if (entries.length === 0) return null
  return (
    <section className="flex min-w-0 flex-col gap-2" data-testid="brand-history" data-count={entries.length}>
      <div className="flex min-w-0 flex-col gap-0.5 border-b border-foreground/10 pb-1">
        <h3 className="text-heading font-semibold text-foreground">{t("structure.designBrand.history.title")}</h3>
        <p className="text-meta text-muted-foreground">{t("structure.designBrand.history.hint")}</p>
      </div>
      <ul className="flex min-w-0 flex-col">
        {entries.map((entry) => <Entry key={entry.key} entry={entry} open={open === entry.key} onToggle={() => setOpen(open === entry.key ? null : entry.key)} />)}
      </ul>
    </section>
  )
}

function Entry({ entry, open, onToggle }: { entry: DesignBrandOption; open: boolean; onToggle: () => void }) {
  const t = useT()
  const palettes = brandPalettes(entry)
  const line = historyLine(entry)
  const r = rationaleOf(entry)
  const when = entry.archivedAt ? t("structure.designBrand.history.replaced", { date: formatDate(entry.archivedAt, { day: "numeric", month: "short" }) }) : t("structure.designBrand.history.replacedEarlier")
  const Chevron = open ? ChevronDown : ChevronRight
  return (
    <li className="flex min-w-0 flex-col border-b border-foreground/[0.06] last:border-b-0" data-testid="brand-history-entry" data-key={entry.key} data-open={open ? "true" : "false"}>
      <button type="button" aria-expanded={open} aria-label={`${open ? t("structure.designBrand.history.close") : t("structure.designBrand.history.open")}: ${line ?? entry.key}`} onClick={onToggle} className="flex min-w-0 items-center gap-2 rounded-md px-1.5 py-1.5 text-left hover:bg-foreground/[0.04]">
        <Chevron className="h-3.5 w-3.5 flex-shrink-0 text-muted-foreground" />
        <span className="flex flex-shrink-0 gap-0.5" aria-hidden>
          {palettes ? SWATCH_NAMES.map((n) => <span key={n} className="h-3.5 w-3.5 rounded-[3px] border border-foreground/10" style={{ backgroundColor: palettes.light[n] }} />) : null}
        </span>
        <span className="min-w-0 flex-1 truncate text-body text-foreground">{line ?? t("structure.designBrand.history.untitled")}</span>
        <span className="flex-shrink-0 text-meta text-muted-foreground" data-testid="brand-history-when">{when}</span>
      </button>
      {open ? (
        <div className="flex min-w-0 flex-col gap-2.5 px-6 pb-3 pt-1" data-testid="brand-history-detail">
          {palettes ? (
            <div className="grid min-w-0 gap-2 md:grid-cols-2">
              <SwatchRow hexes={palettes.light} texts={entry.palette} size="sm" label={t("structure.designBrand.theme.lightPalette")} />
              {palettes.dark ? <SwatchRow hexes={palettes.dark} texts={entry.paletteDark} size="sm" label={t("structure.designBrand.theme.darkPalette")} /> : null}
            </div>
          ) : null}
          {entry.fonts ? <FontSpecimen fonts={entry.fonts} color={palettes?.light.fg} background={palettes?.light.bg} /> : null}
          {entry.essence ? <p className="max-w-prose break-words text-meta text-muted-foreground">{entry.essence}</p> : null}
          {r?.legacy ? <p className="max-w-prose break-words text-meta text-foreground">{r.legacy}</p> : null}
          {r?.why ? <p className="max-w-prose break-words text-meta text-foreground"><span className="font-medium">{t("structure.designBrand.rationale.why")}</span>{" · "}{r.why}</p> : null}
          {r?.projectDetail ? <p className="max-w-prose break-words text-meta text-foreground"><span className="font-medium">{t("structure.designBrand.rationale.detail")}</span>{" · "}{r.projectDetail}</p> : null}
          {r?.basedOn ? <p className="text-meta text-muted-foreground">{t("structure.designBrand.rationale.basedOn")}{" · "}{t(`structure.designBrand.rationale.based.${r.basedOn}`)}</p> : null}
        </div>
      ) : null}
    </li>
  )
}
