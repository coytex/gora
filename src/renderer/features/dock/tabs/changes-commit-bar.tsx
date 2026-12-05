"use client"

import { memo, useEffect, useLayoutEffect, useRef } from "react"
import { Button } from "../../../components/ui/button"
import { IconSpinner } from "../../../components/ui/icons"
import { Tooltip, TooltipContent, TooltipTrigger } from "../../../components/ui/tooltip"
import { cn } from "../../../lib/utils"
import { useT } from "../../../lib/i18n"
import { commitButtonState, type SyncKind } from "./changes-model"

export interface ChangesCommitBarProps {
  message: string
  onMessageChange: (message: string) => void
  selectedCount: number
  syncKind: SyncKind
  /** A commit (or commit and push) is running; `generating` while the agent writes the message */
  isBusy: boolean
  isGenerating: boolean
  onCommit: () => void
  onCommitAndPush: () => void
}

const MAX_HEIGHT = 120

/**
 * The foot of «Изменения»: «Описание версии», «Сохранить версию» and «Сохранить и отправить». With an empty message the agent
 * writes one, as before. ⌘↵ in the field commits.
 */
export const ChangesCommitBar = memo(function ChangesCommitBar({
  message,
  onMessageChange,
  selectedCount,
  syncKind,
  isBusy,
  isGenerating,
  onCommit,
  onCommitAndPush,
}: ChangesCommitBarProps) {
  const t = useT()
  const fieldRef = useRef<HTMLTextAreaElement>(null)
  const state = commitButtonState({ selectedCount, isBusy, syncKind, messageEmpty: !message.trim() })

  // The field grows with its text up to a few lines
  useLayoutEffect(() => {
    const field = fieldRef.current
    if (!field) return
    field.style.height = "auto"
    field.style.height = `${Math.min(field.scrollHeight, MAX_HEIGHT)}px`
  }, [message])

  // A commit clears the draft from outside; keep the field's scroll at the top then
  useEffect(() => {
    if (!message && fieldRef.current) fieldRef.current.scrollTop = 0
  }, [message])

  const busyLabel = isGenerating ? t("macDock.changes.commit.writingMessage") : t("macDock.changes.commit.committing")

  return (
    <div className="flex flex-shrink-0 flex-col gap-2 border-t border-hairline bg-tl-background px-3 py-2">
      <textarea
        ref={fieldRef}
        value={message}
        rows={2}
        onChange={(e) => onMessageChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !state.commit.disabled) {
            e.preventDefault()
            onCommit()
          }
        }}
        placeholder={t("macDock.changes.commit.message")}
        aria-label={t("macDock.changes.commit.message")}
        className={cn(
          "w-full resize-none rounded-md border border-hairline-strong bg-input-background px-2 py-1 text-caption text-foreground",
          "placeholder:text-muted-foreground transition-colors focus:border-foreground/30 focus:outline-none",
        )}
      />
      <div className="flex gap-2">
        <Tooltip>
          <TooltipTrigger asChild>
            <span className="flex flex-1">
              <Button
                variant="outline"
                size="sm"
                className="h-8 flex-1 text-caption tabular-nums"
                onClick={onCommit}
                disabled={state.commit.disabled}
              >
                {isBusy ? (
                  <>
                    <IconSpinner className="mr-2 size-3" />
                    {busyLabel}
                  </>
                ) : (
                  t("macDock.changes.commit.commit")
                )}
              </Button>
            </span>
          </TooltipTrigger>
          {state.commit.hint && <TooltipContent side="top">{state.commit.hint}</TooltipContent>}
        </Tooltip>
        <Tooltip>
          <TooltipTrigger asChild>
            <span className="flex flex-1">
              <Button
                variant="default"
                size="sm"
                className="h-8 flex-1 text-caption tabular-nums"
                onClick={onCommitAndPush}
                disabled={state.commitAndPush.disabled}
              >
                {t("macDock.changes.commit.commitAndPush")}
              </Button>
            </span>
          </TooltipTrigger>
          {state.commitAndPush.hint && <TooltipContent side="top">{state.commitAndPush.hint}</TooltipContent>}
        </Tooltip>
      </div>
    </div>
  )
})
