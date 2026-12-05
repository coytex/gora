"use client"

import { useT } from "../../../lib/i18n"
import { useState } from "react"
import { GitBranch } from "../../../icons/gora"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "../../../components/ui/popover"
import { IconChevronDown, CheckIcon, LaptopIcon } from "../../../components/ui/icons"
import { cn } from "../../../lib/utils"
import type { WorkMode } from "../atoms"

interface WorkModeSelectorProps {
  value: WorkMode
  onChange: (mode: WorkMode) => void
  disabled?: boolean
}

const workModeOptions = [
  {
    id: "local" as const,
    labelKey: "chat.workMode.local",
    icon: LaptopIcon,
  },
  {
    id: "worktree" as const,
    labelKey: "chat.workMode.worktree",
    icon: GitBranch,
  },
]

export function WorkModeSelector({
  value,
  onChange,
  disabled,
}: WorkModeSelectorProps) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const selectedOption = workModeOptions.find((opt) => opt.id === value) || workModeOptions[1]
  const Icon = selectedOption.icon

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className={cn(
            "flex items-center gap-2 px-2 py-1 text-body text-muted-foreground hover:text-foreground transition-colors duration-150 ease-out rounded-md hover:bg-muted/50 outline-offset-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring/70",
            disabled && "opacity-50 pointer-events-none",
          )}
          disabled={disabled}
        >
          <Icon className="w-4 h-4" />
          <span>{t(selectedOption.labelKey)}</span>
          <IconChevronDown className="h-3 w-3 shrink-0 text-muted-foreground" />
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-[160px] min-w-[160px]" align="start">
        {workModeOptions.map((option) => {
          const OptionIcon = option.icon
          const isSelected = value === option.id
          return (
            <button
              key={option.id}
              onClick={() => {
                onChange(option.id)
                setOpen(false)
              }}
              className={cn(
                "flex items-center gap-2 h-8 px-2 mx-1 w-[calc(100%-8px)] text-body text-left rounded-md cursor-default select-none outline-none transition-colors",
                isSelected
                  ? "bg-muted text-foreground"
                  : "hover:bg-muted hover:text-foreground"
              )}
            >
              <OptionIcon className="h-4 w-4 text-muted-foreground shrink-0" />
              <span className="flex-1">{t(option.labelKey)}</span>
              {isSelected && <CheckIcon className="h-4 w-4 shrink-0" />}
            </button>
          )
        })}
      </PopoverContent>
    </Popover>
  )
}
