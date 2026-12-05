import { useState, useCallback, useEffect, useRef } from "react"
import type { SearchAddon } from "@xterm/addon-search"
import { X, ChevronUp, ChevronDown } from "../../icons/gora"
import { IconAction } from "../../components/ui/icon-action"
import { useT } from "../../lib/i18n"

interface TerminalSearchProps {
  searchAddon: SearchAddon | null
  isOpen: boolean
  onClose: () => void
}

export function TerminalSearch({
  searchAddon,
  isOpen,
  onClose,
}: TerminalSearchProps) {
  const t = useT()
  const [query, setQuery] = useState("")
  const [matchCount, setMatchCount] = useState<number | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  // Focus input when opened
  useEffect(() => {
    if (isOpen && inputRef.current) {
      inputRef.current.focus()
      inputRef.current.select()
    }
  }, [isOpen])

  // Handle search
  const handleSearch = useCallback(
    (direction: "next" | "prev") => {
      if (!searchAddon || !query) return

      if (direction === "next") {
        searchAddon.findNext(query, { caseSensitive: false, regex: false })
      } else {
        searchAddon.findPrevious(query, { caseSensitive: false, regex: false })
      }
    },
    [searchAddon, query]
  )

  // Search on query change
  useEffect(() => {
    if (!searchAddon || !query) {
      setMatchCount(null)
      return
    }

    // Trigger search
    searchAddon.findNext(query, { caseSensitive: false, regex: false })
  }, [searchAddon, query])

  // Handle keyboard shortcuts
  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose()
      } else if (e.key === "Enter") {
        e.preventDefault()
        if (e.shiftKey) {
          handleSearch("prev")
        } else {
          handleSearch("next")
        }
      }
    },
    [onClose, handleSearch]
  )

  // Clear search when closed
  useEffect(() => {
    if (!isOpen && searchAddon) {
      searchAddon.clearDecorations()
    }
  }, [isOpen, searchAddon])

  if (!isOpen) return null

  return (
    <div className="absolute top-2 right-2 z-10 flex items-center gap-1 rounded-md border border-border bg-background p-1 shadow-float">
      <input
        ref={inputRef}
        type="text"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={handleKeyDown}
        placeholder={t("shell.terminal.search.placeholder")}
        className="w-40 bg-transparent px-2 py-1 text-body outline-none placeholder:text-muted-foreground"
      />
      {matchCount !== null && (
        <span className="px-1 text-meta text-muted-foreground">
          {t("shell.terminal.search.matches", { count: matchCount })}
        </span>
      )}
      <IconAction label={t("shell.terminal.search.prev")} shortcut="⇧↵" size="sm" onClick={() => handleSearch("prev")}>
        <ChevronUp />
      </IconAction>
      <IconAction label={t("shell.terminal.search.next")} shortcut="↵" size="sm" onClick={() => handleSearch("next")}>
        <ChevronDown />
      </IconAction>
      <IconAction label={t("shell.terminal.search.close")} shortcut="Esc" size="sm" onClick={onClose}>
        <X />
      </IconAction>
    </div>
  )
}
