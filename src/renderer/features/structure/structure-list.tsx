import { useState } from "react"
import { ChevronDown, ChevronRight } from "../../icons/gora"
import { useT } from "../../lib/i18n"
import type { StructureItemView, UnitView } from "../../../shared/structure"
import { groupByResource } from "./structure-filter-model"
import { StructureCard } from "./structure-card"
import { groupByUnit } from "./structure-units-model"

export const ROWS_STEP = 150

/**
 * The list: one card per row, grouped by resource (collapsible) or flat. Link items are never rows.
 * With `units` (a project of several own services) the rows are split by service first: a header row per service,
 * then the same grouping inside it; whatever belongs to no service goes last.
 */
export function StructureList({
  items,
  grouped,
  selectedKey,
  onSelect,
  units,
}: {
  items: StructureItemView[]
  grouped: boolean
  selectedKey: string | null
  onSelect: (key: string) => void
  units?: readonly UnitView[]
}) {
  const t = useT()
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  // a big plan has thousands of cards: a group shows the first ROWS_STEP rows and grows on request
  const [shown, setShown] = useState<Record<string, number>>({})
  const rows = items.filter((i) => i.kind !== "link")
  const toggle = (id: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  // `scope` keeps the fold state of one service apart from the next («/health» lives in several of them)
  const renderGroups = (list: StructureItemView[], scope: string) => {
    const groups = grouped ? groupByResource(list) : [{ key: "__all", label: "", items: list }]
    return groups.map((group) => {
      const id = `${scope}${group.key ?? "__other"}`
      const isCollapsed = grouped && collapsed.has(id)
      return (
        <section key={id} className="flex min-w-0 flex-col gap-1.5" data-testid="structure-group">
          {grouped ? (
            <button
              type="button"
              onClick={() => toggle(id)}
              aria-expanded={!isCollapsed}
              title={t(isCollapsed ? "structure.group.expand" : "structure.group.collapse")}
              className="flex items-center gap-1 text-left text-meta font-medium text-muted-foreground hover:text-foreground"
            >
              {isCollapsed ? <ChevronRight className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
              <span className="min-w-0 truncate">{group.label}</span>
              <span className="font-normal">{group.items.length}</span>
            </button>
          ) : null}
          {isCollapsed ? null : (
            <ul className="flex min-w-0 flex-col gap-1.5">
              {group.items.slice(0, shown[id] ?? ROWS_STEP).map((item) => (
                <li key={item.id} className="min-w-0">
                  <StructureCard item={item} selected={item.key === selectedKey} onSelect={onSelect} />
                </li>
              ))}
              {group.items.length > (shown[id] ?? ROWS_STEP) ? (
                <li className="min-w-0">
                  <button
                    type="button"
                    onClick={() => setShown((prev) => ({ ...prev, [id]: (prev[id] ?? ROWS_STEP) + ROWS_STEP }))}
                    className="h-8 w-full rounded-lg bg-foreground/[0.04] px-2.5 text-meta text-muted-foreground hover:bg-foreground/[0.07]"
                    data-testid="structure-group-more"
                  >
                    {t("structure.group.showMore", { count: group.items.length - (shown[id] ?? ROWS_STEP) })}
                  </button>
                </li>
              ) : null}
            </ul>
          )}
        </section>
      )
    })
  }

  if (!units?.length) {
    return (
      <div className="flex min-w-0 flex-col gap-3" data-testid="structure-list">
        {renderGroups(rows, "")}
      </div>
    )
  }
  return (
    <div className="flex min-w-0 flex-col gap-4" data-testid="structure-list">
      {groupByUnit(rows, units).map(({ unit, items: list }) => {
        const id = `unit:${unit?.key ?? ""}`
        const isCollapsed = collapsed.has(id)
        return (
          <section key={id} className="flex min-w-0 flex-col gap-2" data-testid="structure-unit-section" data-unit={unit?.key ?? ""}>
            <button
              type="button"
              onClick={() => toggle(id)}
              aria-expanded={!isCollapsed}
              title={t(isCollapsed ? "structure.group.expand" : "structure.group.collapse")}
              className="flex h-8 min-w-0 items-center gap-2 rounded-lg bg-foreground/[0.04] px-2.5 text-left hover:bg-foreground/[0.07]"
              data-testid="structure-unit-header"
            >
              {isCollapsed ? <ChevronRight className="h-3.5 w-3.5 flex-shrink-0 text-muted-foreground" /> : <ChevronDown className="h-3.5 w-3.5 flex-shrink-0 text-muted-foreground" />}
              <span className="min-w-0 truncate text-body font-medium text-foreground">{unit ? unit.name : t("structure.units.outside")}</span>
              {unit?.dir ? <span className="min-w-0 flex-1 truncate font-mono text-meta text-muted-foreground">{unit.dir}</span> : <span className="flex-1" />}
              <span className="flex-shrink-0 text-meta text-muted-foreground">{list.length}</span>
            </button>
            {isCollapsed ? null : <div className="flex min-w-0 flex-col gap-3 pl-2.5">{renderGroups(list, `${id}/`)}</div>}
          </section>
        )
      })}
    </div>
  )
}
