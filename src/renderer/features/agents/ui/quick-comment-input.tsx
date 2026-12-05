"use client"

import { useT } from "../../../lib/i18n"
import { useState, useEffect, useRef, useCallback } from "react"
import { createPortal } from "react-dom"
import { type TextSelectionSource } from "../context/text-selection-context"
import { cn } from "../../../lib/utils"
import { IconAction } from "../../../components/ui/icon-action"
import { ArrowUp } from "../../../icons/gora"

interface QuickCommentInputProps {
  selectedText: string
  source: TextSelectionSource
  rect: DOMRect
  onSubmit: (comment: string, selectedText: string, source: TextSelectionSource) => void
  onCancel: () => void
}

export function QuickCommentInput({
  selectedText,
  source,
  rect,
  onSubmit,
  onCancel,
}: QuickCommentInputProps) {
  const t = useT()
  const [comment, setComment] = useState("")
  const inputRef = useRef<HTMLInputElement>(null)
  const containerRef = useRef<HTMLDivElement>(null)

  // Auto-focus on mount
  useEffect(() => {
    // Small delay to ensure portal is mounted
    const timer = setTimeout(() => {
      inputRef.current?.focus()
    }, 10)
    return () => clearTimeout(timer)
  }, [])

  // Handle click outside
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        onCancel()
      }
    }

    // Add with slight delay to prevent immediate trigger from the button click
    const timer = setTimeout(() => {
      document.addEventListener("mousedown", handleClickOutside)
    }, 100)

    return () => {
      clearTimeout(timer)
      document.removeEventListener("mousedown", handleClickOutside)
    }
  }, [onCancel])

  const handleSubmit = useCallback(() => {
    const trimmed = comment.trim()
    if (trimmed) {
      onSubmit(trimmed, selectedText, source)
    }
  }, [comment, selectedText, source, onSubmit])

  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault()
      handleSubmit()
    }
    if (e.key === "Escape") {
      e.preventDefault()
      onCancel()
    }
  }, [handleSubmit, onCancel])

  // Calculate position - below the selection by default, above if not enough space
  const viewportWidth = window.innerWidth
  const viewportHeight = window.innerHeight
  const inputWidth = 320
  const inputHeight = 90

  // Center horizontally on the selection
  let left = rect.left + rect.width / 2
  left = Math.max(inputWidth / 2 + 16, Math.min(left, viewportWidth - inputWidth / 2 - 16))
  const centeredLeft = left - inputWidth / 2

  // Position below by default, above if not enough space below
  const spaceBelow = viewportHeight - rect.bottom
  const showBelow = spaceBelow > inputHeight + 8

  const top = showBelow
    ? rect.bottom + 4
    : rect.top - inputHeight - 4

  const style: React.CSSProperties = {
    position: "fixed",
    top,
    left: centeredLeft,
    width: inputWidth,
    zIndex: 100001, // Above popover
  }

  // Create preview text
  const preview = selectedText.length > 60
    ? selectedText.slice(0, 60) + "..."
    : selectedText

  // Get source label
  const sourceLabel = source.type === "diff" || source.type === "tool-edit"
    ? `${source.filePath.split("/").pop()}${source.type === "diff" && source.lineNumber ? `:${source.lineNumber}` : ""}`
    : "from chat"

  // Animation: fade in
  const animationClass = "animate-in fade-in-0 duration-150 ease-out"

  const content = (
    <div
      ref={containerRef}
      style={style}
      className={animationClass}
    >
      <div className="rounded-lg bg-popover border border-[hsl(var(--popover-border))] shadow-float overflow-hidden">
        {/* Preview of selected text */}
        <div className="px-2 py-1 border-b border-border bg-muted/30">
          <div className="flex items-center gap-1 text-meta text-muted-foreground mb-1">
            <span>{t("chat.quickComment.replyTo")}</span>
            <span className="font-medium text-ink-secondary">{sourceLabel}</span>
          </div>
          <div className="text-meta text-muted-foreground font-mono line-clamp-2">
            {preview}
          </div>
        </div>

        {/* Input area */}
        <div className="p-1">
          <div className="flex items-center gap-2">
            <input
              ref={inputRef}
              type="text"
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder={t("chat.quickComment.placeholder")}
              className="flex-1 text-meta bg-transparent outline-none text-foreground placeholder:text-muted-foreground px-1"
            />
            <IconAction
              label={t("chat.quickComment.send")}
              shortcut="↵"
              // Below: the tooltip (z-50) would sit under this popup (z 100001) above the button
              side="bottom"
              size="sm"
              onClick={handleSubmit}
              disabled={!comment.trim()}
              className={cn(
                "size-5 [&_svg]:size-3.5",
                comment.trim()
                  ? "bg-primary text-primary-foreground hover:bg-primary/90 hover:text-primary-foreground"
                  : "bg-muted"
              )}
            >
              <ArrowUp />
            </IconAction>
          </div>
        </div>
      </div>
    </div>
  )

  return createPortal(content, document.body)
}
