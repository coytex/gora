"use client"

import { memo, useCallback, useRef, useState } from "react"
import { ChevronLeft, ChevronRight, FileDiff, Search } from "../../../icons/gora"
import { CollapseIcon, ExpandIcon } from "../../../components/ui/icons"
import { Button } from "../../../components/ui/button"
import { IconAction } from "../../../components/ui/icon-action"
import { Kbd } from "../../../components/ui/kbd"
import { Tooltip, TooltipContent, TooltipTrigger } from "../../../components/ui/tooltip"
import { useResolvedHotkeyDisplay } from "../../../lib/hotkeys"
import { cn } from "../../../lib/utils"
import { useT } from "../../../lib/i18n"
import { usePhoneShell } from "../../mobile-shell/viewport"
import { FileViewerBody } from "../../file-viewer/components/file-viewer-body"
import { AssetViewerBody } from "./asset-viewer-body"
import { FilesTab, type FilesTabHandle } from "../../details-sidebar/sections/files-tab"
import { getFileName } from "../../file-viewer/utils/file-utils"
import { applyReveal, stepFilesHistory } from "../dock-model"
import { useDock } from "../use-dock"
import { canStepBack, canStepForward, stepTarget } from "./chat-tab-store"
import { absoluteInWorktree } from "./files-model"
import { useChatContent } from "./tab-state"
import { useFocusOnRequest } from "./use-focus-on-request"
import { isSideBySide, useElementWidth } from "./use-element-width"

export interface FilesDockTabProps {
  chatId: string
  /** Null when the chat has no working copy: the tab is not applicable then */
  worktreePath: string | null
}

const SMALL_BUTTON =
  "size-6 flex-shrink-0 rounded-sm p-0 text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground disabled:opacity-30"

/**
 * «Файлы»: the tree and the open file in one tab, side by side from 640 px, stacked below. What is open, the ‹ ›
 * history and the «← Изменения» link are the chat's record in the dock (`files` of `gora:dock:chat:v1`), so
 * anything that opens a file (the tree, a chat link, ⌘P, a row of «Изменения») goes through «Открыть X» with a
 * `file` reveal and this tab only shows what the record says.
 */
export const FilesDockTab = memo(function FilesDockTab({ chatId, worktreePath }: FilesDockTabProps) {
  const t = useT()
  const rootRef = useRef<HTMLDivElement>(null)
  const treeRef = useRef<FilesTabHandle>(null)
  const sideBySide = isSideBySide(useElementWidth(rootRef))
  const phone = usePhoneShell()
  const [allExpanded, setAllExpanded] = useState(false)
  const fileSearchHotkey = useResolvedHotkeyDisplay("file-search")
  useFocusOnRequest("files", rootRef, { chatId })

  const [content, updateContent] = useChatContent(chatId)
  const { openPanel } = useDock({ chatId })
  const files = content.files
  const openPath = files?.openFile && worktreePath ? absoluteInWorktree(files.openFile, worktreePath) : (files?.openFile ?? null)

  const openFromTree = useCallback(
    (path: string) => updateContent((prev) => applyReveal(prev, { kind: "file", path })),
    [updateContent],
  )
  const step = useCallback((delta: -1 | 1) => updateContent((prev) => stepFilesHistory(prev, delta)), [updateContent])

  // «← Изменения» is there when the file was opened from a diff: it returns to the same selection
  const backTo = files?.backToChanges ?? null
  const backToChanges = useCallback(() => {
    if (backTo) openPanel("changes", { reveal: { kind: "change", path: backTo } })
  }, [backTo, openPanel])

  const canBack = canStepBack(content)
  const canForward = canStepForward(content)
  const backName = canBack ? getFileName(stepTarget(content, -1) ?? "") : ""
  const forwardName = canForward ? getFileName(stepTarget(content, 1) ?? "") : ""

  // On a phone an open file takes the whole screen (the tree is one tap away), instead of a stack of tree over viewer
  const closeFile = useCallback(
    () => updateContent((prev) => ({ ...prev, files: { ...prev.files, openFile: null, openAsset: null, backToChanges: null } })),
    [updateContent],
  )
  const headerStart = phone ? (
    <Button variant="ghost" size="icon" className="size-11 flex-shrink-0 rounded-md p-0 text-muted-foreground" onClick={closeFile} aria-label={t("phoneProject.sub.files")} data-phone-file-close="">
      <ChevronLeft className="size-5" />
    </Button>
  ) : (
    <>
      {backTo && (
        <IconAction label={t("macDock.files.backToChanges")} size="sm" onClick={backToChanges}>
          <FileDiff />
        </IconAction>
      )}
      <div className="flex flex-shrink-0 items-center">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button variant="ghost" size="icon" className={SMALL_BUTTON} disabled={!canBack} onClick={() => step(-1)} aria-label={t("macDock.files.stepBack")}>
              <ChevronLeft className="size-4" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom">{canBack ? t("macDock.files.backTo", { name: backName }) : t("macDock.files.back")}</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button variant="ghost" size="icon" className={SMALL_BUTTON} disabled={!canForward} onClick={() => step(1)} aria-label={t("macDock.files.stepForward")}>
              <ChevronRight className="size-4" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom">{canForward ? t("macDock.files.forwardTo", { name: forwardName }) : t("macDock.files.forward")}</TooltipContent>
        </Tooltip>
      </div>
    </>
  )

  if (!worktreePath) {
    return <div className="px-3 py-4 text-meta text-muted-foreground">{t("macDock.files.noWorktree")}</div>
  }

  const openAsset = files?.openAsset ?? null
  const closeAsset = useCallback(
    () => updateContent((prev) => ({ ...prev, files: { ...prev.files, openAsset: null } })),
    [updateContent],
  )
  const hasFile = !!openPath || !!openAsset
  return (
    <div
      ref={rootRef}
      tabIndex={-1}
      className={cn("flex h-full min-h-0 min-w-0 overflow-hidden outline-none", sideBySide ? "flex-row" : "flex-col")}
    >
      {/* Tree */}
      <div
        className={cn(
          "flex min-h-0 min-w-0 flex-col",
          sideBySide
            ? "w-[260px] flex-shrink-0 border-r border-hairline"
            : hasFile
              ? phone
                ? "hidden"
                : "h-[40%] min-h-[120px] flex-shrink-0 border-b border-hairline"
              : "flex-1",
        )}
      >
        <div className="flex h-8 flex-shrink-0 items-center justify-end gap-1 border-b border-hairline px-2">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="ghost" size="icon" className={SMALL_BUTTON} onClick={() => treeRef.current?.openSearch()} aria-label={t("macDock.files.searchFiles")}>
                <Search className="size-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">
              {t("macDock.files.searchFiles")}
              {fileSearchHotkey && <Kbd>{fileSearchHotkey}</Kbd>}
            </TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className={SMALL_BUTTON}
                onClick={() => treeRef.current?.toggleExpandCollapse()}
                aria-label={allExpanded ? t("macDock.files.collapseAll") : t("macDock.files.expandAll")}
              >
                {allExpanded ? <CollapseIcon className="size-4" /> : <ExpandIcon className="size-4" />}
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">{allExpanded ? t("macDock.files.collapseAll") : t("macDock.files.expandAll")}</TooltipContent>
          </Tooltip>
        </div>
        <div data-dock-focus tabIndex={-1} className="flex min-h-0 flex-1 flex-col outline-none">
          <FilesTab
            ref={treeRef}
            worktreePath={worktreePath}
            onSelectFile={openFromTree}
            onExpandedStateChange={setAllExpanded}
            currentViewerFilePath={openPath}
            className="min-h-0 flex-1"
          />
        </div>
      </div>

      {/* File */}
      {hasFile ? (
        <div className="min-h-0 min-w-0 flex-1 overflow-hidden">
          {openAsset ? (
            <AssetViewerBody asset={openAsset} headerStart={headerStart} onClose={closeAsset} />
          ) : (
            <FileViewerBody filePath={openPath!} projectPath={worktreePath} headerStart={headerStart} />
          )}
        </div>
      ) : (
        sideBySide && <div className="flex min-w-0 flex-1 items-center justify-center text-meta text-muted-foreground">{t("macDock.files.pickFile")}</div>
      )}
    </div>
  )
})
