"use client"

import { memo, useEffect, useState } from "react"
import { IconSpinner } from "../../../components/ui/icons"
import { FileWarning } from "../../../icons/gora"
import { useT } from "../../../lib/i18n"
import { cn } from "../../../lib/utils"
import { trpc } from "../../../lib/trpc"
import type { ChatFileRef } from "../../../../shared/chat-files"

/**
 * Preview of a Word, Excel or PowerPoint file in the «Файлы» viewer. The server turns the file into HTML pages (or a
 * PDF when LibreOffice is installed); every page is drawn in `<iframe sandbox="">` (no scripts, no network: the page
 * carries its own CSP). Sheets get tabs along the bottom like Excel.
 */
export const OfficeViewerBody = memo(function OfficeViewerBody({ asset }: { asset: ChatFileRef }) {
  const t = useT()
  const query = trpc.chatFiles.officePreview.useQuery({ assetId: asset.assetId }, { staleTime: Infinity, retry: false })
  const [sheet, setSheet] = useState(0)
  useEffect(() => setSheet(0), [asset.assetId])

  if (query.isLoading) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center gap-2 text-meta text-muted-foreground">
        <IconSpinner className="size-4" />
        {t("chatTools.chatFile.officeLoading")}
      </div>
    )
  }
  const data = query.data
  if (query.isError || !data || "error" in data) {
    const message = data && "error" in data ? data.message : null
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center p-4" data-office-error>
        <div className="flex max-w-[320px] flex-col items-center gap-2 text-center">
          <FileWarning className="size-8 text-muted-foreground" />
          <p className="text-body text-foreground">{t("chatTools.chatFile.officeFailed")}</p>
          {message && <p className="text-meta text-muted-foreground">{message}</p>}
        </div>
      </div>
    )
  }

  const notes = [...(data.simplified && data.kind === "slides" ? [t("chatTools.chatFile.officeSimplified")] : []), ...data.warnings.filter((w) => !(data.kind === "slides" && w.startsWith("Simplified view")))]
  const banner = notes.length > 0 && (
    <div className="flex h-6 flex-shrink-0 items-center border-b border-hairline px-3 text-meta text-muted-foreground" data-office-notice title={notes.join(" · ")}>
      <span className="truncate">{notes.join(" · ")}</span>
    </div>
  )

  if (data.kind === "pdf" && data.pdfBase64) {
    return <embed src={`data:application/pdf;base64,${data.pdfBase64}`} type="application/pdf" className="min-h-0 w-full flex-1" />
  }
  if (data.kind === "sheets") {
    const sheets = data.sheets ?? []
    if (!sheets.length) return <div className="flex flex-1 items-center justify-center text-meta text-muted-foreground">{t("chatTools.chatFile.officeEmpty")}</div>
    const current = sheets[Math.min(sheet, sheets.length - 1)]!
    return (
      <div className="flex min-h-0 flex-1 flex-col" data-office-kind="sheets">
        {banner}
        <iframe title={current.name} srcDoc={current.html} sandbox="" className="min-h-0 w-full flex-1 border-0 bg-white" />
        <div className="flex h-7 flex-shrink-0 items-center gap-0.5 overflow-x-auto border-t border-hairline px-1.5" role="tablist" data-office-sheets>
          {sheets.map((s, i) => (
            <button
              key={`${s.name}-${i}`}
              type="button"
              role="tab"
              aria-selected={i === sheet}
              className={cn("h-5 shrink-0 rounded px-2 text-meta transition-colors", i === sheet ? "bg-foreground/[0.08] text-foreground" : "text-muted-foreground hover:text-foreground")}
              onClick={() => setSheet(i)}
            >
              {s.name}
            </button>
          ))}
        </div>
      </div>
    )
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-office-kind={data.kind}>
      {banner}
      <iframe title={asset.name} srcDoc={data.html ?? ""} sandbox="" className="min-h-0 w-full flex-1 border-0 bg-white" />
    </div>
  )
})
