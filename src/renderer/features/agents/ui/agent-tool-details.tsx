"use client"

import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useT } from "../../../lib/i18n"
import { Dialog, DialogContent, DialogTitle } from "../../../components/ui/dialog"
import { useFileOpen } from "../mentions"
import { buildToolDetails, isLargeText, type ToolDetailsData } from "./agent-tool-details-data"
import { ToolDiff, ToolText } from "./agent-tool-text"

interface ToolDetailsProps {
  part: any
  /** The part is an MCP call (its output is unwrapped from content blocks). */
  mcp?: boolean
  isPending: boolean
  isInterrupted: boolean
  /** The title of the row, for the full-size sheet. */
  title?: string
}

function Label({ children }: { children: React.ReactNode }) {
  return <div className="mb-0.5 text-meta text-muted-foreground">{children}</div>
}

interface BodyProps {
  data: ToolDetailsData
  isPending: boolean
  isInterrupted: boolean
  /** The sheet: taller scroll areas. */
  big?: boolean
}

/** The sections of a tool call: input, diff, output, error. The row and the full-size sheet show the same body. */
export function ToolDetailsBody({ data, isPending, isInterrupted, big }: BodyProps) {
  const t = useT()
  const height = big ? 560 : 320
  const settled = !isPending && !isInterrupted
  const hasOutput = data.outputText.length > 0 || data.stderrText.length > 0
  const failed = data.exitCode !== null && data.exitCode !== 0

  let outputNote = ""
  if (isPending) outputNote = t("chatTools.row.waiting")
  else if (isInterrupted && !hasOutput) outputNote = t("chatTools.row.interrupted")
  else if (settled && !hasOutput && !data.diff && data.links.length === 0) {
    // A tool that ran and printed nothing says so; one whose output the engine never kept says that.
    if (data.recorded) outputNote = t("chatTools.row.noOutput")
    else outputNote = t("chatTools.row.outputNotSaved")
  }

  const raw = (
    <div className="space-y-2">
      {data.family === "bash" ? (
        data.inputText && (
          <div className="font-mono text-meta">
            <span className="text-muted-foreground">$ </span>
            <span className="whitespace-pre-wrap break-all text-foreground">{data.inputText}</span>
          </div>
        )
      ) : data.family === "edit" ? (
        data.filePath && <div className="break-all font-mono text-meta text-ink-secondary">{data.filePath}</div>
      ) : (
        data.inputText && (
          <div>
            <Label>{t("chatTools.row.input")}</Label>
            <ToolText text={data.inputText} tone="normal" maxHeight={big ? 320 : 160} />
          </div>
        )
      )}

      {data.diff && (
        <div>
          <Label>{t("chatTools.row.diff")}</Label>
          <ToolDiff lines={data.diff} maxHeight={height} />
        </div>
      )}

      {data.links.length > 0 && (
        <div className="space-y-0.5">
          {data.links.map((link, index) => (
            <a key={index} href={link.url} target="_blank" rel="noopener noreferrer" className="block truncate rounded-sm text-meta text-foreground hover:bg-muted/50">
              {link.title}
            </a>
          ))}
        </div>
      )}

      {data.outputText && data.links.length === 0 && (
        <div>
          {data.family !== "bash" && <Label>{data.family === "edit" ? t("chatTools.row.result") : t("chatTools.row.output")}</Label>}
          <ToolText text={data.outputText} maxHeight={height} />
        </div>
      )}

      {data.stderrText && (
        <ToolText text={data.stderrText} tone={failed || data.family !== "bash" ? "error" : "warning"} maxHeight={height} />
      )}

      {failed && <div className="text-meta text-negative">{t("chatTools.row.exitCode", { code: data.exitCode! })}</div>}
      {data.errorText && !data.outputText && !data.stderrText && <ToolText text={data.errorText} tone="error" maxHeight={height} />}
      {outputNote && <div className="text-meta text-muted-foreground">{outputNote}</div>}
    </div>
  )
  if (!data.plain) return raw
  // A Mac-access call: plain words first, the raw call behind a quiet «Подробнее»
  return (
    <div className="space-y-1.5" data-tool-plain>
      {data.plain.error && <div className="text-meta text-negative">{data.plain.error}</div>}
      {data.plain.lines.map((line, index) => (
        <div key={index} className="break-words text-meta text-ink-secondary">{line}</div>
      ))}
      {!data.plain.error && data.plain.lines.length === 0 && outputNote && <div className="text-meta text-muted-foreground">{outputNote}</div>}
      <details data-tool-raw>
        <summary className="w-fit cursor-pointer select-none rounded-sm text-meta text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring">{t("chatTools.mac.more")}</summary>
        <div className="mt-1.5">{raw}</div>
      </details>
    </div>
  )
}

function useCopy(text: string) {
  const [copied, setCopied] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current) }, [])
  const copy = useCallback(() => {
    void Promise.resolve()
      .then(() => navigator.clipboard.writeText(text))
      .then(() => {
        setCopied(true)
        if (timer.current) clearTimeout(timer.current)
        timer.current = setTimeout(() => setCopied(false), 1500)
      })
      .catch(() => { /* no clipboard access: nothing to confirm */ })
  }, [text])
  return { copied, copy }
}

const actionClass = "rounded-md px-1.5 py-0.5 text-meta text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"

/** The details of a tool row: its input, its full result, a diff for file edits, and Open file / Copy / Open in full. */
export const ToolDetails = memo(function ToolDetails({ part, mcp, isPending, isInterrupted, title }: ToolDetailsProps) {
  const t = useT()
  const onOpenFile = useFileOpen()
  const data = useMemo(() => buildToolDetails(part, { mcp }), [part, mcp])
  const { copied, copy } = useCopy(data.copyText)
  const [sheetOpen, setSheetOpen] = useState(false)
  const large = isLargeText(data.outputText) || isLargeText(data.stderrText) || (data.diff !== null && data.diff.length > 40) || isLargeText(data.inputText)

  return (
    <div data-tool-details className="mx-2 mb-1 mt-0.5 overflow-hidden rounded-md border border-hairline bg-muted/30 px-2 py-1.5">
      <ToolDetailsBody data={data} isPending={isPending} isInterrupted={isInterrupted} />
      <div className="mt-1.5 flex items-center gap-1">
        {data.filePath && onOpenFile && (
          <button type="button" className={actionClass} onClick={() => onOpenFile(data.filePath)}>
            {t("chatTools.row.openFile")}
          </button>
        )}
        {data.copyText && (
          <button type="button" className={actionClass} onClick={copy}>
            {copied ? t("chatTools.row.copied") : t("chatTools.row.copy")}
          </button>
        )}
        {large && (
          <button type="button" className={actionClass} onClick={() => setSheetOpen(true)}>
            {t("chatTools.row.openFull")}
          </button>
        )}
      </div>
      {large && sheetOpen && (
        <Dialog open onOpenChange={setSheetOpen}>
          <DialogContent className="w-[min(960px,calc(100%-2rem))] gap-3 p-4">
            <DialogTitle className="truncate pr-6 text-sm font-medium">{title || data.filePath || t("chatTools.row.genericTool")}</DialogTitle>
            <div className="max-h-[calc(100vh-10rem)] overflow-y-auto">
              <ToolDetailsBody data={data} isPending={isPending} isInterrupted={isInterrupted} big />
            </div>
            <div className="flex items-center gap-1">
              {data.copyText && (
                <button type="button" className={actionClass} onClick={copy}>
                  {copied ? t("chatTools.row.copied") : t("chatTools.row.copy")}
                </button>
              )}
            </div>
          </DialogContent>
        </Dialog>
      )}
    </div>
  )
})
