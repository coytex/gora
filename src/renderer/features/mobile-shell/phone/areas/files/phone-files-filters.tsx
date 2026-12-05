"use client"

import { useT } from "../../../../../lib/i18n"
import { CATEGORIES } from "../../../../files/files-search"
import { categoryLabel, dateFilterLabel, DATE_FILTERS, EMPTY_FILTERS, hasFilters, SIZE_FILTERS, sizeFilterLabel, type SearchFilters } from "../../../../files/files-format"
import { PhoneSheetRow } from "../../index"

/** The search filters as the body of a sheet: chips of 40px, «искать внутри файлов» as a row. */
export function PhoneFilesFilters({ filters, onFilters }: { filters: SearchFilters; onFilters: (next: SearchFilters) => void }) {
  const t = useT()
  const chip = (active: boolean, label: string, onClick: () => void) => (
    <button key={label} type="button" className="gora-pf-chip" aria-pressed={active} onClick={onClick}>{label}</button>
  )
  return (
    <div className="gora-pf-actions">
      <PhoneSheetRow selected={filters.content} trailing={<span aria-hidden="true">{filters.content ? "✓" : ""}</span>} onClick={() => onFilters({ ...filters, content: !filters.content })}>{t("files.search.inside")}</PhoneSheetRow>
      <p className="gora-pf-sheetmeta">{t("files.search.insideHint")}</p>
      <fieldset disabled={filters.content} className="gora-pf-fieldset">
        <p className="gora-pf-heading">{t("files.search.kind")}</p>
        <div className="gora-pf-chips">
          {CATEGORIES.map((category) => chip(filters.categories.includes(category), categoryLabel(category), () =>
            onFilters({ ...filters, categories: filters.categories.includes(category) ? filters.categories.filter((c) => c !== category) : [...filters.categories, category] })))}
        </div>
        <p className="gora-pf-heading">{t("files.search.size")}</p>
        <div className="gora-pf-chips">{SIZE_FILTERS.map((size) => chip(filters.size === size, sizeFilterLabel(size), () => onFilters({ ...filters, size })))}</div>
        <p className="gora-pf-heading">{t("files.search.modified")}</p>
        <div className="gora-pf-chips">{DATE_FILTERS.map((date) => chip(filters.date === date, dateFilterLabel(date), () => onFilters({ ...filters, date })))}</div>
      </fieldset>
      {(hasFilters(filters) || filters.content) && <PhoneSheetRow onClick={() => onFilters(EMPTY_FILTERS)}>{t("files.search.reset")}</PhoneSheetRow>}
    </div>
  )
}
