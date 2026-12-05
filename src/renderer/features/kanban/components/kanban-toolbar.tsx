import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react"
import { useT } from "../../../lib/i18n"
import { cn } from "../../../lib/utils"
import { ChevronDown } from "../../../icons/gora"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "../../../components/ui/dropdown-menu"
import { ProjectIcon } from "../../../components/ui/project-icon"
import type { BoardGrouping } from "../lib/view-prefs"

export const AUTO_ARCHIVE_OPTIONS = [1, 3, 7, 14, 30] as const

export interface BoardProjectOption {
  id: string
  name: string
  project: { id: string; iconAssetId?: string | null; iconPath?: string | null; updatedAt?: string | Date | null; gitOwner?: string | null; gitProvider?: string | null } | null
}

interface KanbanToolbarProps {
  grouping: BoardGrouping
  onGroupingChange: (grouping: BoardGrouping) => void
  /** Projects that have cards, for the «Все проекты» filter of the status view. */
  projects: BoardProjectOption[]
  projectFilter: string | null
  onProjectFilterChange: (projectId: string | null) => void
  /** `null` hides the auto-archive chip (an older server does not know it). */
  autoArchive: { days: number | null; onChange: (days: number | null) => void } | null
}

const Chip = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement> & { children: ReactNode }>(function Chip({ className, children, ...props }, ref) {
  return (
    <button
      ref={ref}
      type="button"
      className={cn(
        "inline-flex h-[26px] items-center gap-1 rounded-full px-2.5 text-[12px] text-muted-foreground transition-colors",
        "hover:bg-fill-1 hover:text-foreground data-[state=open]:bg-fill-2 data-[state=open]:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2",
        className,
      )}
      {...props}
    >
      {children}
      <ChevronDown className="h-3 w-3" />
    </button>
  )
})

/** The board's header controls: grouping, the project filter (by status), the auto-archive setting. */
export function KanbanToolbar({ grouping, onGroupingChange, projects, projectFilter, onProjectFilterChange, autoArchive }: KanbanToolbarProps) {
  const t = useT()
  const selected = projects.find((project) => project.id === projectFilter)
  const options: Array<[BoardGrouping, string]> = [
    ["status", t("shell.board.grouping.status")],
    ["project", t("shell.board.grouping.project")],
  ]
  const daysLabel = (days: number) => t("shell.board.autoArchive.option.days", { count: days })

  return (
    <div className="no-drag flex items-center gap-2">
      {grouping === "status" && projects.length > 0 && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Chip aria-label={t("shell.board.filter.label")} className={cn(selected && "bg-fill-2 text-foreground")}>
              {selected?.name ?? t("shell.board.filter.all")}
            </Chip>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="max-h-80 min-w-[200px] overflow-y-auto">
            <DropdownMenuItem onSelect={() => onProjectFilterChange(null)} className={cn(!projectFilter && "text-foreground")}>
              {t("shell.board.filter.all")}
            </DropdownMenuItem>
            {projects.map((project) => (
              <DropdownMenuItem key={project.id} onSelect={() => onProjectFilterChange(project.id)} className="gap-2">
                <ProjectIcon project={project.project} className="h-4 w-4 rounded-[5px]" />
                <span className="truncate">{project.name}</span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}

      <div role="radiogroup" aria-label={t("shell.board.grouping.label")} className="inline-flex items-center rounded-[9px] bg-fill-1 p-0.5">
        {options.map(([value, label]) => (
          <button
            key={value}
            type="button"
            role="radio"
            aria-checked={grouping === value}
            onClick={() => onGroupingChange(value)}
            className={cn(
              "h-6 rounded-[7px] px-2.5 text-[12px] font-medium transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2",
              grouping === value ? "bg-fill-2 text-foreground" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {label}
          </button>
        ))}
      </div>

      {autoArchive && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Chip>{t("shell.board.autoArchive.label", { value: autoArchive.days === null ? t("shell.board.autoArchive.off") : daysLabel(autoArchive.days) })}</Chip>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-[200px]">
            <DropdownMenuLabel className="text-[12px] font-normal text-muted-foreground">{t("shell.board.autoArchive.hint")}</DropdownMenuLabel>
            <DropdownMenuItem onSelect={() => autoArchive.onChange(null)} className={cn(autoArchive.days === null && "text-foreground")}>
              {t("shell.board.autoArchive.option.off")}
            </DropdownMenuItem>
            {AUTO_ARCHIVE_OPTIONS.map((days) => (
              <DropdownMenuItem key={days} onSelect={() => autoArchive.onChange(days)} className={cn(autoArchive.days === days && "text-foreground")}>
                {daysLabel(days)}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  )
}
