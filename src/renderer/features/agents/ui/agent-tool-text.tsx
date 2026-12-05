"use client"

import { useVirtualizer } from "@tanstack/react-virtual"
import { memo, useMemo, useRef } from "react"
import { cn } from "../../../lib/utils"
import type { DiffLine } from "./agent-tool-details-data"

const LINE_HEIGHT = 16
/** A text longer than this many lines or characters is windowed: only the lines on screen are in the DOM. */
export const VIRTUALIZE_LINES = 300
export const VIRTUALIZE_CHARS = 20_000
/** A single line is cut here when windowed (a minified file is one multi-megabyte line). */
const MAX_LINE_CHARS = 4000

export function shouldVirtualize(text: string): boolean {
  if (text.length > VIRTUALIZE_CHARS) return true
  let lines = 1
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10 && ++lines > VIRTUALIZE_LINES) return true
  return false
}

interface VirtualListProps {
  count: number
  renderRow: (index: number) => React.ReactNode
  maxHeight: number
  testId?: string
}

/** A fixed-row-height list of which only the rows in view (and a few around them) are rendered. */
function VirtualList({ count, renderRow, maxHeight, testId }: VirtualListProps) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const virtualizer = useVirtualizer({
    count,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => LINE_HEIGHT,
    overscan: 24,
    initialRect: { width: 640, height: maxHeight },
  })
  const height = Math.min(maxHeight, count * LINE_HEIGHT)
  return (
    <div ref={scrollRef} data-virtual-list={testId ?? "true"} data-rows={count} className="overflow-auto font-mono text-meta" style={{ height }}>
      <div className="relative min-w-full w-max" style={{ height: virtualizer.getTotalSize() }}>
        {virtualizer.getVirtualItems().map((item) => (
          <div key={item.index} className="absolute left-0 top-0 whitespace-pre" style={{ height: LINE_HEIGHT, lineHeight: `${LINE_HEIGHT}px`, transform: `translateY(${item.start}px)` }}>
            {renderRow(item.index)}
          </div>
        ))}
      </div>
    </div>
  )
}

const TONE: Record<string, string> = {
  muted: "text-muted-foreground",
  normal: "text-ink-secondary",
  error: "text-negative",
  warning: "text-warning",
}

interface ToolTextProps {
  text: string
  tone?: "muted" | "normal" | "error" | "warning"
  /** Height of the scroll area in px. */
  maxHeight?: number
}

/** Tool output: plain wrapped text while it is small, a windowed list of lines when it is large. */
export const ToolText = memo(function ToolText({ text, tone = "muted", maxHeight = 320 }: ToolTextProps) {
  const virtual = shouldVirtualize(text)
  const lines = useMemo(() => (virtual ? text.split("\n") : []), [text, virtual])
  if (!virtual) {
    return (
      <pre data-tool-text className={cn("overflow-y-auto whitespace-pre-wrap break-all font-mono text-meta", TONE[tone])} style={{ maxHeight }}>
        {text}
      </pre>
    )
  }
  return (
    <div className={TONE[tone]}>
      <VirtualList
        count={lines.length}
        maxHeight={maxHeight}
        testId="text"
        renderRow={(index) => {
          const line = lines[index] ?? ""
          return line.length > MAX_LINE_CHARS ? `${line.slice(0, MAX_LINE_CHARS)}…` : line || " "
        }}
      />
    </div>
  )
})

const DIFF_TONE: Record<DiffLine["type"], string> = {
  added: "text-positive",
  removed: "text-negative",
  context: "text-muted-foreground",
  meta: "text-muted-foreground opacity-70",
}
const DIFF_MARK: Record<DiffLine["type"], string> = { added: "+", removed: "−", context: " ", meta: " " }

/** A diff: every line marked + / −, windowed when long. */
export const ToolDiff = memo(function ToolDiff({ lines, maxHeight = 320 }: { lines: DiffLine[]; maxHeight?: number }) {
  const row = (line: DiffLine) => {
    const text = line.text.length > MAX_LINE_CHARS ? `${line.text.slice(0, MAX_LINE_CHARS)}…` : line.text
    return (
      <>
        <span aria-hidden className="mr-2 inline-block w-2 select-none">{DIFF_MARK[line.type]}</span>
        {text || " "}
      </>
    )
  }
  if (lines.length > VIRTUALIZE_LINES) {
    return (
      <div className="font-mono text-meta">
        <VirtualList
          count={lines.length}
          maxHeight={maxHeight}
          testId="diff"
          renderRow={(index) => {
            const line = lines[index]!
            return <span className={DIFF_TONE[line.type]}>{row(line)}</span>
          }}
        />
      </div>
    )
  }
  return (
    <div data-tool-diff className="overflow-auto font-mono text-meta" style={{ maxHeight }}>
      {lines.map((line, index) => (
        <div key={index} className={cn("whitespace-pre-wrap break-all", DIFF_TONE[line.type])}>
          {row(line)}
        </div>
      ))}
    </div>
  )
})
