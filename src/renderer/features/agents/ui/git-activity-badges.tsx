"use client"

import { memo, useCallback, useMemo, useState } from "react"
import { GitCommit, GitPullRequest } from "../../../icons/gora"
import { useAtomValue, useSetAtom } from "jotai"
import { AnimatePresence, motion } from "motion/react"
import {
  ExpandIcon,
  CollapseIcon,
} from "../../../components/ui/icons"
import {
  extractGitActivity,
  extractChangedFiles,
  type ChangedFileInfo,
} from "../utils/git-activity"
import {
  selectedProjectAtom,
  filteredDiffFilesAtom,
  filteredSubChatIdAtom,
  selectedCommitAtom,
  agentsFocusedDiffFileAtom,
} from "../atoms"
import { useDock, useDockChatContent } from "../../dock/use-dock"
import { cn } from "../../../lib/utils"
import { getFileIconByExtension } from "../mentions/agents-file-mention"
import { useFileOpen } from "../mentions"
import { useT } from "../../../lib/i18n"

interface GitActivityBadgesProps {
  parts: any[]
  chatId: string
  subChatId: string
}

export const GitActivityBadges = memo(function GitActivityBadges({
  parts,
  chatId,
  subChatId,
}: GitActivityBadgesProps) {
  const t = useT()
  const selectedProject = useAtomValue(selectedProjectAtom)
  const setFilteredDiffFiles = useSetAtom(filteredDiffFilesAtom)
  const setFilteredSubChatId = useSetAtom(filteredSubChatIdAtom)
  const setSelectedCommit = useSetAtom(selectedCommitAtom)
  const setFocusedDiffFile = useSetAtom(agentsFocusedDiffFileAtom)
  // Rule 10: a badge opens «Изменения» with its file (or its commit in «История»)
  const { openPanel } = useDock({ chatId })
  const [, updateDockContent] = useDockChatContent(chatId)
  const onOpenFile = useFileOpen()

  const [isExpanded, setIsExpanded] = useState(false)

  const activity = useMemo(() => extractGitActivity(parts), [parts])
  const changedFiles = useMemo(() => extractChangedFiles(parts, selectedProject?.path), [parts, selectedProject?.path])

  const totals = useMemo(() => {
    let additions = 0
    let deletions = 0
    for (const file of changedFiles) {
      additions += file.additions
      deletions += file.deletions
    }
    return { additions, deletions }
  }, [changedFiles])

  const handleOpenCommit = useCallback(() => {
    if (activity?.type !== "commit") return

    // If pushed to remote — open on GitHub
    const owner = selectedProject?.gitOwner
    const repo = selectedProject?.gitRepo
    if (activity.pushed && activity.hash && owner && repo) {
      window.desktopApi.openExternal(
        `https://github.com/${owner}/${repo}/commit/${activity.hash}`,
      )
      return
    }

    // Otherwise — open local diff sidebar with History tab
    if (activity.hash) {
      setSelectedCommit({
        hash: activity.hash,
        shortHash: activity.hash.slice(0, 8),
        message: activity.message,
      })
    }
    setFilteredDiffFiles(null)
    setFilteredSubChatId(subChatId)
    updateDockContent((prev) => ({ ...prev, changes: { ...prev.changes, segment: "history" } }))
    openPanel("changes")
  }, [activity, subChatId, selectedProject, setSelectedCommit, setFilteredDiffFiles, setFilteredSubChatId, updateDockContent, openPanel])

  const filesCommitted = activity?.type === "commit" || activity?.type === "pr"

  const handleFileClick = useCallback((file: ChangedFileInfo) => {
    if (filesCommitted) {
      // Files already committed — open file preview
      onOpenFile?.(file.filePath)
    } else {
      // Files not yet committed — «Изменения» with this file selected
      setFocusedDiffFile(file.displayPath)
      setFilteredSubChatId(subChatId)
      openPanel("changes", { reveal: { kind: "change", path: file.displayPath } })
    }
  }, [filesCommitted, onOpenFile, subChatId, setFocusedDiffFile, setFilteredSubChatId, openPanel])

  if (!activity && changedFiles.length === 0) return null

  return (
    <div className="mx-2 mt-1 mb-1 flex flex-col gap-2">
      {/* Changed files block - edit tool style */}
      {changedFiles.length > 0 && (
        <div className="rounded-lg border border-border bg-muted/30 overflow-hidden">
          {/* Header */}
          <div
            onClick={() => setIsExpanded(!isExpanded)}
            className="flex items-center justify-between pl-2 pr-1 h-7 cursor-pointer hover:bg-muted/50 transition-colors duration-150"
          >
            <div className="flex items-center gap-2 text-meta text-muted-foreground min-w-0">
              <span>{t("uiMisc.misc.edited", { count: changedFiles.length })}</span>
              {(totals.additions > 0 || totals.deletions > 0) && (
                <>
                  <span className="text-positive">+{totals.additions}</span>
                  <span className="text-negative">-{totals.deletions}</span>
                </>
              )}
            </div>

            <div className="flex items-center flex-shrink-0 ml-2">

              {/* Expand/Collapse button */}
              <div className="w-6 h-6 flex items-center justify-center">
                <button
                  onClick={(e) => {
                    e.stopPropagation()
                    setIsExpanded(!isExpanded)
                  }}
                  className="p-1 rounded-md hover:bg-accent transition-colors duration-150 ease-out"
                >
                  <div className="relative w-4 h-4">
                    <ExpandIcon
                      className={cn(
                        "absolute inset-0 w-4 h-4 text-muted-foreground transition-opacity duration-200 ease-out",
                        isExpanded ? "opacity-0" : "opacity-100",
                      )}
                    />
                    <CollapseIcon
                      className={cn(
                        "absolute inset-0 w-4 h-4 text-muted-foreground transition-opacity duration-200 ease-out",
                        isExpanded ? "opacity-100" : "opacity-0",
                      )}
                    />
                  </div>
                </button>
              </div>
            </div>
          </div>

          {/* File list */}
          <AnimatePresence initial={false}>
            {isExpanded && (
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.15, ease: [0.2, 0, 0, 1] }}
                className="overflow-hidden"
              >
                <div className="border-t border-border max-h-[200px] overflow-y-auto">
                  {changedFiles.map((file) => {
                    const FileIcon = getFileIconByExtension(file.displayPath)
                    return (
                      <div
                        key={file.filePath}
                        role="button"
                        tabIndex={0}
                        onClick={() => handleFileClick(file)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault()
                            handleFileClick(file)
                          }
                        }}
                        className="flex items-center gap-2 px-2 py-1 text-meta hover:bg-muted/50 transition-colors cursor-pointer"
                      >
                        {FileIcon && (
                          <FileIcon className="w-4 h-4 flex-shrink-0 text-muted-foreground" />
                        )}
                        <span className="truncate flex-1 text-foreground">{file.displayPath}</span>
                        <span className="flex-shrink-0 text-positive">+{file.additions}</span>
                        <span className="flex-shrink-0 text-negative">-{file.deletions}</span>
                      </div>
                    )
                  })}
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      )}

      {/* Git activity badge */}
      {activity?.type === "commit" && (
        <button
          onClick={handleOpenCommit}
          className="flex items-center gap-2 px-2 py-1 rounded-md border border-border bg-muted/30 text-meta text-muted-foreground hover:bg-muted/50 hover:text-foreground transition-colors cursor-pointer overflow-hidden min-w-0"
        >
          <GitCommit className="w-4 h-4 flex-shrink-0" />
          <span className="truncate">{activity.message}</span>
        </button>
      )}

      {activity?.type === "pr" && (
        <button
          onClick={() => window.desktopApi.openExternal(activity.url)}
          className="flex items-center gap-2 px-2 py-1 rounded-md border border-border bg-muted/30 text-meta text-muted-foreground hover:bg-muted/50 hover:text-foreground transition-colors cursor-pointer overflow-hidden min-w-0"
        >
          <GitPullRequest className="w-4 h-4 flex-shrink-0 text-muted-foreground" />
          <span className="truncate">{activity.title}</span>
        </button>
      )}
    </div>
  )
})
