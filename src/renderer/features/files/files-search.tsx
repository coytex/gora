"use client"

import { memo, useState, type RefObject } from "react"
import { ListFilter, Search, X } from "../../icons/gora"
import { Popover, PopoverContent, PopoverTrigger } from "../../components/ui/popover"
import { Switch } from "../../components/ui/switch"
import { useT } from "../../lib/i18n"
import { cn } from "../../lib/utils"
import { categoryLabel, DATE_FILTERS, dateFilterLabel, EMPTY_FILTERS, hasFilters, SIZE_FILTERS, sizeFilterLabel, type FileCategory, type SearchFilters } from "./files-format"

export const CATEGORIES: FileCategory[] = ["folder", "image", "video", "audio", "pdf", "document", "spreadsheet", "presentation", "archive", "code", "text", "other"]

/** The header search: typing filters the folder, Enter searches inside it (names, or text inside files). */
export const FilesSearch = memo(function FilesSearch({ inputRef, value, searching, filters, onChange, onSubmit, onClear, onFilters }: {
  inputRef: RefObject<HTMLInputElement | null>
  value: string
  searching: boolean
  filters: SearchFilters
  onChange: (value: string) => void
  onSubmit: () => void
  onClear: () => void
  onFilters: (filters: SearchFilters) => void
}) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const count = filters.categories.length + (filters.size !== "any" ? 1 : 0) + (filters.date !== "any" ? 1 : 0) + (filters.content ? 1 : 0)
  const chip = (active: boolean, label: string, onClick: () => void) => (
    <button key={label} type="button" className={cn("files-chip", active && "is-active")} aria-pressed={active} onClick={onClick}>{label}</button>
  )
  return (
    <div className="files-search-wrap flex items-center gap-1" data-on={searching || Boolean(value) || count > 0 || open ? "" : undefined}>
      <label className="dash-header-search">
        <Search className="dash-header-search-icon" />
        <input ref={inputRef} value={value} placeholder={filters.content ? t("files.search.contentPlaceholder") : t("common.search")} aria-label={t("common.search")}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); onSubmit() } }} />
        {(searching || value) && <button type="button" aria-label={t("files.search.close")} onClick={onClear}><X className="h-4 w-4" /></button>}
      </label>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button type="button" className={cn("files-icon-btn files-filter-btn", count > 0 && "is-on")} aria-label={t("files.search.filters")} title={t("files.search.filters")}>
            <ListFilter className="h-4 w-4" />{count > 0 && <span className="files-filter-count tabular-nums">{count}</span>}
          </button>
        </PopoverTrigger>
        <PopoverContent align="end" className="w-80 space-y-4 p-4">
          <label className="flex items-center justify-between gap-3 text-body">
            <span>
              <span className="block">{t("files.search.inside")}</span>
              <span className="block text-caption text-muted-foreground">{t("files.search.insideHint")}</span>
            </span>
            <Switch checked={filters.content} onCheckedChange={(content) => onFilters({ ...filters, content })} />
          </label>
          <fieldset className="space-y-2" disabled={filters.content}>
            <legend className="text-caption text-ink-secondary">{t("files.search.kind")}</legend>
            <div className="flex flex-wrap gap-1">
              {CATEGORIES.map((category) => chip(filters.categories.includes(category), categoryLabel(category), () =>
                onFilters({ ...filters, categories: filters.categories.includes(category) ? filters.categories.filter((c) => c !== category) : [...filters.categories, category] })))}
            </div>
          </fieldset>
          <fieldset className="space-y-2" disabled={filters.content}>
            <legend className="text-caption text-ink-secondary">{t("files.search.size")}</legend>
            <div className="flex flex-wrap gap-1">
              {SIZE_FILTERS.map((size) => chip(filters.size === size, sizeFilterLabel(size), () => onFilters({ ...filters, size })))}
            </div>
          </fieldset>
          <fieldset className="space-y-2" disabled={filters.content}>
            <legend className="text-caption text-ink-secondary">{t("files.search.modified")}</legend>
            <div className="flex flex-wrap gap-1">
              {DATE_FILTERS.map((date) => chip(filters.date === date, dateFilterLabel(date), () => onFilters({ ...filters, date })))}
            </div>
          </fieldset>
          <div className="flex items-center justify-between">
            <span className="text-caption text-muted-foreground">{filters.content ? t("files.search.scopeContent") : hasFilters(filters) ? t("files.search.scopeFilters") : t("files.search.scopeName")}</span>
            {count > 0 && <button type="button" className="files-ghost-btn" onClick={() => onFilters(EMPTY_FILTERS)}>{t("files.search.reset")}</button>}
          </div>
        </PopoverContent>
      </Popover>
    </div>
  )
})
