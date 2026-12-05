"use client"

import { useT } from "../../../lib/i18n"
import { useMemo } from "react"
import { subChatDisplayName } from "../utils/sub-chat-name"
import { AnimatePresence } from "motion/react"
import { createPortal } from "react-dom"
import { useAtomValue } from "jotai"
import { cn } from "../../../lib/utils"
import {
  loadingSubChatsAtom,
  agentsSubChatUnseenChangesAtom,
  subChatFilesAtom,
  type SubChatFileChange,
} from "../atoms"
import { IconSpinner, PlanIcon, AgentIcon } from "../../../components/ui/icons"
import type { SubChatMeta } from "../lib/sub-chat-state"
import { formatTimeAgo } from "../utils/format-time-ago"

interface SubChatsQuickSwitchDialogProps {
  isOpen: boolean
  subChats: SubChatMeta[]
  selectedIndex: number
  onHover?: (index: number) => void
}

// Sub-chat card for quick switch
function SubChatCard({
  subChat,
  isSelected,
  isLoading,
  hasUnseenChanges,
  fileChanges,
  onMouseEnter,
}: {
  subChat: SubChatMeta
  isSelected: boolean
  isLoading: boolean
  hasUnseenChanges: boolean
  fileChanges: SubChatFileChange[]
  onMouseEnter?: () => void
}) {
  const mode = subChat.mode || "agent"
  const timeAgo = formatTimeAgo(subChat.updated_at || subChat.created_at)

  // Calculate totals from file changes
  const stats = useMemo(() => {
    if (!fileChanges || fileChanges.length === 0) return null
    let additions = 0
    let deletions = 0
    for (const file of fileChanges) {
      additions += file.additions
      deletions += file.deletions
    }
    return { fileCount: fileChanges.length, additions, deletions }
  }, [fileChanges])

  return (
    <div
      onMouseEnter={onMouseEnter}
      className={cn(
        "relative rounded-lg overflow-hidden min-w-[160px] max-w-[180px] p-2 cursor-pointer",
        isSelected ? "bg-primary shadow-float" : "bg-transparent",
      )}
    >
      <div className="flex items-start gap-3">
        {/* Mode icon with badge */}
        <div className="pt-0.5 relative flex-shrink-0 h-4 w-4">
          {mode === "plan" ? (
            <PlanIcon
              className={cn(
                "w-4 h-4",
                isSelected
                  ? "text-primary-foreground"
                  : "text-muted-foreground",
              )}
            />
          ) : (
            <AgentIcon
              className={cn(
                "w-4 h-4",
                isSelected
                  ? "text-primary-foreground"
                  : "text-muted-foreground",
              )}
            />
          )}
          {/* Badge in bottom-right corner */}
          {(isLoading || hasUnseenChanges) && (
            <div
              className={cn(
                "absolute -bottom-1 -right-1 w-3 h-3 rounded-full flex items-center justify-center",
                isSelected ? "bg-primary" : "bg-background",
              )}
            >
              {isLoading ? (
                <IconSpinner
                  className={cn(
                    "w-3 h-3",
                    isSelected
                      ? "text-primary-foreground"
                      : "text-muted-foreground",
                  )}
                />
              ) : (
                <div className="w-2 h-2 rounded-full bg-[#307BD0]" />
              )}
            </div>
          )}
        </div>
        <div className="flex-1 min-w-0 flex flex-col gap-1">
          {/* Sub-chat name */}
          <span
            className={cn(
              "truncate block text-body",
              isSelected ? "text-primary-foreground" : "text-foreground",
            )}
          >
            {subChatDisplayName(subChat.name)}
          </span>
          {/* Time and stats */}
          <div className="flex items-center gap-2 text-meta">
            <span
              className={cn(
                isSelected
                  ? "text-primary-foreground/60"
                  : "text-muted-foreground",
              )}
            >
              {timeAgo}
            </span>
            {stats && (
              <>
                <span
                  className={cn(
                    isSelected
                      ? "text-primary-foreground/40"
                      : "text-muted-foreground",
                  )}
                >
                  ·
                </span>
                <span
                  className={cn(
                    isSelected
                      ? "text-primary-foreground/60"
                      : "text-muted-foreground",
                  )}
                >
                  {stats.fileCount} {stats.fileCount === 1 ? "file" : "files"}
                </span>
                {(stats.additions > 0 || stats.deletions > 0) && (
                  <>
                    <span
                      className={cn(
                        isSelected
                          ? "text-primary-foreground/80"
                          : "text-positive",
                      )}
                    >
                      +{stats.additions}
                    </span>
                    <span
                      className={cn(
                        isSelected
                          ? "text-primary-foreground/80"
                          : "text-negative",
                      )}
                    >
                      -{stats.deletions}
                    </span>
                  </>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

export function SubChatsQuickSwitchDialog({
  isOpen,
  subChats,
  selectedIndex,
  onHover,
}: SubChatsQuickSwitchDialogProps) {
  const t = useT()
  if (typeof window === "undefined") return null

  // Derive loading sub-chat IDs
  const loadingSubChats = useAtomValue(loadingSubChatsAtom)
  const loadingSubChatIds = useMemo(
    () => new Set([...loadingSubChats.keys()]),
    [loadingSubChats],
  )

  // Unseen changes
  const unseenChanges = useAtomValue(agentsSubChatUnseenChangesAtom)

  // File changes per sub-chat
  const subChatFiles = useAtomValue(subChatFilesAtom)

  return createPortal(
    <AnimatePresence>
      {isOpen && (
        <>
          {/* Backdrop */}
          <div className="fixed inset-0 z-[10000]" />

          {/* Dialog */}
          <div className="fixed inset-0 flex items-center justify-center z-[10001] p-4 pointer-events-none">
            <div className="pointer-events-auto">
              <div className="max-w-5xl mx-auto">
                {/* Sub-chat List or Empty State */}
                {subChats.length === 0 ? (
                  <div className="px-4 py-12 text-center bg-background rounded-lg border-[0.5px]">
                    <p className="text-body text-muted-foreground">
                      {t("chat.quickSwitch.noChats")}
                    </p>
                  </div>
                ) : (
                  <div
                    className="flex gap-3 overflow-x-auto p-3 bg-background rounded-xl border-[0.5px]"
                    style={{
                      boxShadow:
                        "var(--shadow-float)",
                    }}
                  >
                    {subChats.map((subChat, index) => {
                      const isSelected = index === selectedIndex
                      const isLoading = loadingSubChatIds.has(subChat.id)
                      const hasUnseenChanges = unseenChanges.has(subChat.id)
                      const fileChanges = subChatFiles.get(subChat.id) || []

                      return (
                        <SubChatCard
                          key={subChat.id}
                          subChat={subChat}
                          isSelected={isSelected}
                          isLoading={isLoading}
                          hasUnseenChanges={hasUnseenChanges}
                          fileChanges={fileChanges}
                          onMouseEnter={() => onHover?.(index)}
                        />
                      )
                    })}
                  </div>
                )}
              </div>
            </div>
          </div>
        </>
      )}
    </AnimatePresence>,
    document.body,
  )
}
