"use client"

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react"
import { Button } from "../../../components/ui/button"
import { Console, Network, X } from "../../../icons/gora"
import { useT } from "../../../lib/i18n"
import { cn } from "../../../lib/utils"
import type { ConsoleEntry, NetworkEntry } from "../../../../shared/preview-host"
import type { PreviewFeed } from "./preview-feed"

export type DrawerTab = "console" | "network"

interface DrawerProps {
  feed: PreviewFeed
  tab: DrawerTab
  errorsOnly: boolean
  onTab: (tab: DrawerTab) => void
  onErrorsOnly: (value: boolean) => void
  onClose: () => void
  onClear: (kind: DrawerTab) => void
  onLoad: (kind: DrawerTab) => void
  className?: string
}

const levelClass: Record<ConsoleEntry["level"], string> = {
  error: "text-negative",
  exception: "text-negative",
  warn: "text-warning",
  info: "text-ink-secondary",
  log: "text-foreground",
  debug: "text-muted-foreground",
}

const isConsoleError = (entry: ConsoleEntry) => entry.level === "error" || entry.level === "exception"
const isNetworkError = (entry: NetworkEntry) => entry.failed !== undefined || (entry.status ?? 0) >= 400

function formatSize(bytes: number | undefined): string {
  if (bytes === undefined) return ""
  return bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

/**
 * Консоль и Сеть под страницей. Everything shown here came from the page, so it is rendered as plain text and
 * nothing is interpreted as markup.
 */
export function PreviewConsoleDrawer({ feed, tab, errorsOnly, onTab, onErrorsOnly, onClose, onClear, onLoad, className }: DrawerProps) {
  const t = useT()
  const consoleAll = useSyncExternalStore(feed.subscribe, () => feed.get("console"))
  const networkAll = useSyncExternalStore(feed.subscribe, () => feed.get("network"))
  const consoleEntries = useMemo(() => (errorsOnly ? consoleAll.filter(isConsoleError) : consoleAll), [consoleAll, errorsOnly])
  const networkEntries = useMemo(() => (errorsOnly ? networkAll.filter(isNetworkError) : networkAll), [networkAll, errorsOnly])
  const scroller = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const [, force] = useState(0)

  useEffect(() => onLoad(tab), [tab, onLoad])
  useEffect(() => {
    const element = scroller.current
    if (element && stick.current) element.scrollTop = element.scrollHeight
  }, [consoleEntries, networkEntries, tab])

  const empty = tab === "console" ? consoleEntries.length === 0 : networkEntries.length === 0
  return (
    <div className={cn("flex min-h-0 flex-col border-t border-hairline bg-background", className)} data-testid="preview-drawer">
      <div className="flex h-8 flex-shrink-0 items-center gap-1 px-2">
        <TabButton active={tab === "console"} onClick={() => onTab("console")} icon={<Console className="h-3.5 w-3.5" />} label={t("chat.preview.console")} />
        <TabButton active={tab === "network"} onClick={() => onTab("network")} icon={<Network className="h-3.5 w-3.5" />} label={t("chat.preview.network")} />
        <span className="flex-1" />
        <button
          type="button"
          onClick={() => onErrorsOnly(!errorsOnly)}
          aria-pressed={errorsOnly}
          className={cn("h-6 rounded-sm px-1.5 text-meta transition-colors", errorsOnly ? "bg-muted text-foreground" : "text-muted-foreground hover:text-foreground")}
        >
          {t("chat.preview.errorsOnly")}
        </button>
        <Button variant="ghost" size="sm" onClick={() => onClear(tab)} className="h-6 px-1.5 text-meta text-muted-foreground">
          {t("chat.preview.clearLog")}
        </Button>
        <button type="button" onClick={onClose} aria-label={t("chat.preview.closeDrawer")} title={t("chat.preview.closeDrawer")} className="flex h-6 w-6 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:text-foreground">
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
      <div
        ref={scroller}
        onScroll={(event) => {
          const el = event.currentTarget
          const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 24
          if (atBottom !== stick.current) {
            stick.current = atBottom
            force((n) => n + 1)
          }
        }}
        className="min-h-0 flex-1 overflow-auto px-2 pb-2 font-mono text-meta"
      >
        {empty ? (
          <p className="py-2 font-sans text-muted-foreground">{tab === "console" ? t("chat.preview.consoleEmpty") : t("chat.preview.networkEmpty")}</p>
        ) : tab === "console" ? (
          consoleEntries.map((entry) => (
            <div key={entry.id} className="flex gap-2 border-b border-hairline py-1 last:border-b-0">
              <span className={cn("min-w-0 flex-1 whitespace-pre-wrap break-words", levelClass[entry.level])}>{entry.text}</span>
              {entry.source ? <span className="max-w-[40%] flex-shrink-0 truncate text-muted-foreground" title={entry.source}>{entry.source}</span> : null}
            </div>
          ))
        ) : (
          networkEntries.map((entry) => (
            <div key={entry.id} className="flex items-baseline gap-2 border-b border-hairline py-1 last:border-b-0">
              <span className="w-9 flex-shrink-0 text-muted-foreground">{entry.method}</span>
              <span className={cn("w-9 flex-shrink-0", isNetworkError(entry) ? "text-negative" : "text-ink-secondary")}>{entry.failed !== undefined ? "×" : (entry.status ?? "…")}</span>
              <span className="min-w-0 flex-1 truncate text-foreground" title={entry.failed ? `${entry.url}\n${entry.failed}` : entry.url}>{entry.url}</span>
              <span className="flex-shrink-0 text-muted-foreground">{[entry.type, formatSize(entry.size), entry.durationMs !== undefined ? `${Math.round(entry.durationMs)} ms` : ""].filter(Boolean).join(" · ")}</span>
            </div>
          ))
        )}
      </div>
    </div>
  )
}

function TabButton({ active, onClick, icon, label }: { active: boolean; onClick: () => void; icon: React.ReactNode; label: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn("flex h-6 items-center gap-1 rounded-sm px-1.5 text-meta transition-colors", active ? "bg-muted text-foreground" : "text-muted-foreground hover:text-foreground")}
    >
      {icon}
      {label}
    </button>
  )
}
