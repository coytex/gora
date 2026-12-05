"use client"

import React, { useState, useMemo } from "react"
import { Popover, PopoverContent, PopoverTrigger } from "./popover"
import {
  Command,
  CommandInput,
  CommandList,
  CommandEmpty,
  CommandGroup,
  CommandItem,
} from "./command"

interface SearchComboboxProps<T> {
  isOpen: boolean
  onOpenChange: (open: boolean) => void
  trigger: React.ReactNode
  items: T[]
  onSelect: (item: T) => void
  placeholder?: string
  emptyMessage?: string
  getItemValue: (item: T) => string
  renderItem: (item: T) => React.ReactNode
  width?: string
  align?: "start" | "center" | "end"
  side?: "top" | "right" | "bottom" | "left"
  sideOffset?: number
  alignOffset?: number
  collisionPadding?:
    | number
    | { top?: number; right?: number; bottom?: number; left?: number }
  maxHeight?: string
}

export function SearchCombobox<T>({
  isOpen,
  onOpenChange,
  trigger,
  items,
  onSelect,
  placeholder,
  emptyMessage,
  getItemValue,
  renderItem,
  width = "w-64",
  align = "end",
  side = "bottom",
  sideOffset = 4,
  alignOffset,
  collisionPadding = 8,
  maxHeight = "max-h-[300px]",
}: SearchComboboxProps<T>) {
  const t = useT()
  placeholder ??= t("common.search")
  emptyMessage ??= t("core.searchCombobox.empty")
  const [search, setSearch] = useState("")

  // Filter items ourselves instead of relying on cmdk's built-in filter
  const filteredItems = useMemo(() => {
    if (!search.trim()) return items
    const lowerSearch = search.toLowerCase()
    return items.filter((item) =>
      getItemValue(item).toLowerCase().includes(lowerSearch),
    )
  }, [items, search, getItemValue])

  // Reset search when popover closes
  const handleOpenChange = (open: boolean) => {
    if (!open) setSearch("")
    onOpenChange(open)
  }

  return (
    <Popover open={isOpen} onOpenChange={handleOpenChange}>
      {trigger}
      <PopoverContent
        className={`${width} p-0`}
        align={align}
        side={side}
        sideOffset={sideOffset}
        alignOffset={alignOffset}
        collisionPadding={collisionPadding}
      >
        <Command shouldFilter={false}>
          <CommandInput
            placeholder={placeholder}
            value={search}
            onValueChange={setSearch}
          />
          <CommandList className={`${maxHeight} overflow-y-auto`}>
            {filteredItems.length === 0 && (
              <CommandEmpty>{emptyMessage}</CommandEmpty>
            )}
            <CommandGroup>
              {filteredItems.map((item, index) => (
                <CommandItem
                  key={index}
                  value={getItemValue(item)}
                  onSelect={() => onSelect(item)}
                >
                  {renderItem(item)}
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}

// ---------------------------------------------------------------------------
// SearchableSelect — a value/onChange select with a search box (for long lists:
// models, currencies, people). Trigger matches SelectTrigger from select.tsx.
//
//   <SearchableSelect
//     value={id|null} onChange={(id) => …}
//     options={[{ value, label, description?, icon?, disabled?, keywords? }]}
//     placeholder? searchPlaceholder? emptyMessage? disabled? className? size="sm"|"md"
//   />
// ---------------------------------------------------------------------------

import { CheckIcon, ChevronDownIcon } from "@radix-ui/react-icons"
import { cn } from "../../lib/utils"
import { useT } from "../../lib/i18n"

export interface SearchableSelectOption<T extends string = string> {
  value: T
  label: string
  description?: string
  icon?: React.ReactNode
  disabled?: boolean
  /** Extra search terms. */
  keywords?: string[]
}

export interface SearchableSelectProps<T extends string = string> {
  value: T | null
  onChange: (value: T) => void
  options: SearchableSelectOption<T>[]
  placeholder?: string
  searchPlaceholder?: string
  emptyMessage?: string
  disabled?: boolean
  className?: string
  size?: "sm" | "md"
  width?: string
  align?: "start" | "center" | "end"
  id?: string
  "aria-label"?: string
}

export function SearchableSelect<T extends string = string>({
  value,
  onChange,
  options,
  placeholder,
  searchPlaceholder,
  emptyMessage,
  disabled,
  className,
  size = "md",
  width = "w-[var(--radix-popover-trigger-width)] min-w-[220px]",
  align = "start",
  id,
  "aria-label": ariaLabel,
}: SearchableSelectProps<T>) {
  const t = useT()
  placeholder ??= t("core.searchCombobox.select")
  const [open, setOpen] = useState(false)
  const selected = options.find((o) => o.value === value) ?? null
  const getItemValue = (o: SearchableSelectOption<T>) =>
    [o.label, o.description, ...(o.keywords ?? [])].filter(Boolean).join(" ")

  return (
    <SearchCombobox
      isOpen={open}
      onOpenChange={disabled ? () => {} : setOpen}
      items={options}
      getItemValue={getItemValue}
      placeholder={searchPlaceholder}
      emptyMessage={emptyMessage}
      width={width}
      align={align}
      onSelect={(o) => { if (o.disabled) return; onChange(o.value); setOpen(false) }}
      renderItem={(o) => (
        <div className={cn("flex w-full items-center gap-2", o.disabled && "opacity-50")}>
          {o.icon && <span className="flex shrink-0 items-center [&>svg]:h-4 [&>svg]:w-4">{o.icon}</span>}
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="truncate">{o.label}</span>
            {o.description && <span className="truncate text-meta text-muted-foreground">{o.description}</span>}
          </div>
          {o.value === value && <CheckIcon className="h-4 w-4 shrink-0 text-muted-foreground" />}
        </div>
      )}
      trigger={
        <PopoverTrigger asChild>
          <button
            id={id}
            type="button"
            role="combobox"
            aria-expanded={open}
            aria-label={ariaLabel}
            disabled={disabled}
            className={cn(
              "flex w-full items-center justify-between gap-2 rounded-sm border border-input bg-background px-3 text-start text-body text-foreground shadow-soft",
              "disabled:cursor-not-allowed disabled:opacity-50",
              "data-[state=open]:outline data-[state=open]:outline-2 data-[state=open]:outline-primary/40",
              size === "sm" ? "h-7 text-meta" : "h-9",
              className,
            )}
          >
            <span className={cn("flex min-w-0 flex-1 items-center gap-2", !selected && "text-muted-foreground")}>
              {selected?.icon && <span className="flex shrink-0 items-center [&>svg]:h-4 [&>svg]:w-4">{selected.icon}</span>}
              <span className="truncate">{selected ? selected.label : placeholder}</span>
            </span>
            <ChevronDownIcon width={16} height={16} className="shrink-0 text-muted-foreground" />
          </button>
        </PopoverTrigger>
      }
    />
  )
}
