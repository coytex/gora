"use client"

import { useEffect, useRef, type ReactNode, type RefObject } from "react"
import { ChevronDown, ChevronLeft, ChevronRight, ListFilter, Plus, Search, X } from "../../../../../icons/gora"
import { useT } from "../../../../../lib/i18n"
import { cn } from "../../../../../lib/utils"
import type { Crumb } from "../../../../files/files-format"

export interface PhoneFilesHeaderProps {
  /** Selection mode: the header becomes «✕ N выбрано» + the selection's actions. */
  selectedCount: number
  onClearSelection: () => void
  selectionActions: ReactNode
  onBack: () => void
  searchOpen: boolean
  /** null where search is not offered (the trash). */
  onToggleSearch: (() => void) | null
  /** The «+» (upload / new); null where nothing can be added (the trash, starred, recent). */
  onAdd: (() => void) | null
}

/** ‹ Файлы        🔍  ＋ : the whole header, 44px targets, fits 360px. */
export function PhoneFilesHeader(p: PhoneFilesHeaderProps) {
  const t = useT()
  if (p.selectedCount > 0) {
    return (
      <header className="gora-pf-head is-selecting" role="toolbar" aria-label={t("files.workspace.selectionActions")}>
        <button type="button" className="gora-pf-ib" aria-label={t("files.workspace.clearSelection")} onClick={p.onClearSelection}><X size={22} /></button>
        <span className="gora-pf-count">{t("phoneFiles.selected", { count: p.selectedCount })}</span>
        {p.selectionActions}
      </header>
    )
  }
  return (
    <header className="gora-pf-head">
      <button type="button" className="gora-pf-ib" aria-label={t("phoneFiles.back")} onClick={p.onBack}><ChevronLeft size={24} /></button>
      <h1 className="gora-pf-title">{t("phoneFiles.title")}</h1>
      {p.onToggleSearch && <button type="button" className={cn("gora-pf-ib", p.searchOpen && "is-on")} aria-label={t("common.search")} aria-pressed={p.searchOpen} onClick={p.onToggleSearch}><Search size={22} /></button>}
      {p.onAdd && <button type="button" className="gora-pf-ib" aria-label={t("phoneFiles.add")} onClick={p.onAdd}><Plus size={22} /></button>}
    </header>
  )
}

/** «Все файлы › Документы        Список · по дате ⌄». The crumbs scroll sideways; the last one is the folder you are in. */
export function PhoneCrumbRow({ crumbs, onCrumb, onPlaces, viewLabel, onView }: {
  crumbs: Crumb[]
  onCrumb: (path: string) => void
  onPlaces: () => void
  viewLabel: string
  onView: (() => void) | null
}) {
  const t = useT()
  const scroller = useRef<HTMLDivElement>(null)
  useEffect(() => { const el = scroller.current; if (el) el.scrollLeft = el.scrollWidth }, [crumbs.length, crumbs[crumbs.length - 1]?.path])
  return (
    <div className="gora-pf-crumbrow">
      <div ref={scroller} className="gora-pf-crumbs" role="navigation" aria-label={t("phoneFiles.path")}>
        {crumbs.map((crumb, index) => {
          const lastOne = index === crumbs.length - 1
          return (
            <span key={`${index}:${crumb.path}`} className="gora-pf-crumbwrap">
              {index > 0 && <ChevronRight size={14} className="gora-pf-sep" />}
              <button type="button" className={cn("gora-pf-crumb", lastOne && "is-last")} aria-current={lastOne ? "location" : undefined}
                onClick={index === 0 ? onPlaces : lastOne ? undefined : () => onCrumb(crumb.path)}>
                <span className="gora-pf-ell">{crumb.label}</span>
                {index === 0 && lastOne && <ChevronDown size={14} />}
              </button>
            </span>
          )
        })}
      </div>
      {onView && <button type="button" className="gora-pf-viewbtn" aria-label={t("phoneFiles.viewAndSort")} onClick={onView}><span className="gora-pf-ell">{viewLabel}</span><ChevronDown size={14} /></button>}
    </div>
  )
}

/** The search field under the header: typing filters the folder, the return key searches inside it; ⏷ opens the filters. */
export function PhoneSearchRow({ inputRef, value, placeholder, filterCount, onChange, onSubmit, onClear, onFilters }: {
  inputRef: RefObject<HTMLInputElement | null>
  value: string
  placeholder: string
  filterCount: number
  onChange: (value: string) => void
  onSubmit: () => void
  onClear: () => void
  onFilters: () => void
}) {
  const t = useT()
  useEffect(() => { inputRef.current?.focus({ preventScroll: true }) }, [inputRef])
  return (
    <div className="gora-pf-searchrow">
      <label className="gora-pf-search">
        <Search size={18} />
        <input ref={inputRef} value={value} placeholder={placeholder} aria-label={t("common.search")} enterKeyHint="search" autoComplete="off" autoCorrect="off" spellCheck={false}
          onChange={(e) => onChange(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); onSubmit(); inputRef.current?.blur() } }} />
        {value && <button type="button" aria-label={t("files.search.close")} onClick={onClear}><X size={18} /></button>}
      </label>
      <button type="button" className={cn("gora-pf-ib", filterCount > 0 && "is-on")} aria-label={t("files.search.filters")} onClick={onFilters}>
        <ListFilter size={20} />{filterCount > 0 && <span className="gora-pf-badge">{filterCount}</span>}
      </button>
    </div>
  )
}
