"use client"

import { memo } from "react"
import { Eye } from "../../../icons/gora"
import { Checkbox } from "@/components/ui/checkbox"
import { Kbd } from "@/components/ui/kbd"
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu"
import { cn } from "@/lib/utils"
import { useT } from "../../../lib/i18n"
import { getStatusIndicator } from "../utils/status"
import type { FileStatus } from "../../../../shared/changes-types"

export interface FileListItemProps {
  /** File path (relative) */
  filePath: string
  /** File name (last part of path) */
  fileName: string
  /** Directory path (without file name) */
  dirPath: string
  /** File status for the mono letter */
  status: FileStatus
  /** Whether file is selected (highlighted) */
  isSelected?: boolean
  /** Whether checkbox is checked */
  isChecked: boolean
  /** Whether file is marked as viewed */
  isViewed: boolean
  /** Whether file is untracked (affects context menu text) */
  isUntracked: boolean
  /** Click handler */
  onSelect: () => void
  /** Double click handler */
  onDoubleClick?: () => void
  /** Checkbox change handler */
  onCheckboxChange: () => void
  /** Copy absolute path */
  onCopyPath?: () => void
  /** Copy relative path */
  onCopyRelativePath?: () => void
  /** Open in Finder/Explorer */
  onRevealInFinder?: () => void
  /** Open in file preview sidebar */
  onOpenInFilePreview?: () => void
  /** Open in preferred editor */
  onOpenInEditor?: () => void
  /** Label for the preferred editor (e.g. "Cursor", "VS Code") */
  editorLabel?: string
  /** Toggle viewed state */
  onToggleViewed?: () => void
  /** Discard changes */
  onDiscard?: () => void
  /** Whether to show context menu (default true) */
  showContextMenu?: boolean
  /**
   * Hide the checkbox column until the list is hovered (it keeps its width).
   * Used when everything is selected, so "checked" does not shout. The list needs `group/list`.
   */
  quietCheckbox?: boolean
}

/**
 * Shared file list item component used in both changes-view and changes-widget
 * Memoized to prevent re-renders
 */
export const FileListItem = memo(function FileListItem({
  filePath,
  fileName,
  dirPath,
  status,
  isSelected = false,
  isChecked,
  isViewed,
  isUntracked,
  onSelect,
  onDoubleClick,
  onCheckboxChange,
  onCopyPath,
  onCopyRelativePath,
  onRevealInFinder,
  onOpenInFilePreview,
  onOpenInEditor,
  editorLabel,
  onToggleViewed,
  onDiscard,
  showContextMenu = true,
  quietCheckbox = false,
}: FileListItemProps) {
  const t = useT()
  const isDeleted = status === "deleted"
  const content = (
    <div
      data-file-item
      title={filePath}
      className={cn(
        "flex h-7 items-center gap-2 px-3 cursor-pointer",
        "hover:bg-foreground/[0.04] transition-colors",
        isSelected && "bg-foreground/[0.06]",
      )}
      onClick={onSelect}
      onDoubleClick={onDoubleClick}
    >
      <span
        className={cn(
          "flex w-4 shrink-0 items-center justify-center transition-opacity",
          quietCheckbox &&
            "opacity-0 group-hover/list:opacity-100 focus-within:opacity-100",
        )}
      >
        <Checkbox
          tone="quiet"
          checked={isChecked}
          onCheckedChange={onCheckboxChange}
          onClick={(e) => e.stopPropagation()}
          aria-label={t("shell.changes.file.select", { name: fileName })}
          className="size-3.5"
        />
      </span>
      <div className="flex-1 min-w-0 flex items-baseline gap-2">
        <span
          className={cn(
            "text-caption truncate shrink-0 max-w-full",
            isDeleted
              ? "line-through text-muted-foreground"
              : isViewed
                ? "text-muted-foreground"
                : "text-foreground",
          )}
        >
          {fileName}
        </span>
        {dirPath && (
          <span className="text-meta text-muted-foreground truncate min-w-0">
            {dirPath}
          </span>
        )}
      </div>
      <div className="shrink-0 flex items-center gap-2">
        {isViewed && (
          <span title={t("shell.changes.file.viewed")} className="flex">
            <Eye className="size-4 text-muted-foreground" />
          </span>
        )}
        {getStatusIndicator(status)}
      </div>
    </div>
  )

  if (!showContextMenu) {
    return content
  }

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{content}</ContextMenuTrigger>
      <ContextMenuContent className="w-52">
        {onCopyPath && (
          <ContextMenuItem onClick={onCopyPath}>{t("shell.changes.file.copyPath")}</ContextMenuItem>
        )}
        {onCopyRelativePath && (
          <ContextMenuItem onClick={onCopyRelativePath}>
            {t("shell.changes.file.copyRelativePath")}
          </ContextMenuItem>
        )}
        {(onCopyPath || onCopyRelativePath) && onRevealInFinder && (
          <ContextMenuSeparator />
        )}
        {onRevealInFinder && (
          <ContextMenuItem onClick={onRevealInFinder}>
            {t("shell.changes.file.reveal")}
          </ContextMenuItem>
        )}
        {(onOpenInFilePreview || onOpenInEditor) && (
          <ContextMenuSeparator />
        )}
        {onOpenInFilePreview && (
          <ContextMenuItem onClick={onOpenInFilePreview}>
            {t("shell.changes.file.openInPreview")}
          </ContextMenuItem>
        )}
        {onOpenInEditor && (
          <ContextMenuItem onClick={onOpenInEditor}>
            {t("shell.changes.file.openInEditor", { editor: editorLabel || t("shell.changes.file.editor") })}
          </ContextMenuItem>
        )}
        {onToggleViewed && (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem onClick={onToggleViewed} className="justify-between">
              {isViewed ? t("shell.changes.file.unmarkViewed") : t("shell.changes.file.markViewed")}
              <Kbd>V</Kbd>
            </ContextMenuItem>
          </>
        )}
        {onDiscard && (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem
              onClick={onDiscard}
              className="data-[highlighted]:bg-negative/10 data-[highlighted]:text-negative"
            >
              {isUntracked ? t("shell.changes.file.deleteFile") : t("shell.changes.file.discard")}
            </ContextMenuItem>
          </>
        )}
      </ContextMenuContent>
    </ContextMenu>
  )
})

/**
 * Helper to extract file name from path
 */
export function getFileName(path: string): string {
  const parts = path.split("/")
  return parts[parts.length - 1] || path
}

/**
 * Helper to extract directory from path
 */
export function getFileDir(path: string): string {
  const parts = path.split("/")
  if (parts.length <= 1) return ""
  return parts.slice(0, -1).join("/")
}
