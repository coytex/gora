"use client"

import { Dialog, DialogContent, DialogHeader, DialogTitle } from "../../components/ui/dialog"
import { useT } from "../../lib/i18n"
import { trpc } from "../../lib/trpc"

const pct = (v: number | null | undefined): string => (v === null || v === undefined ? "–" : String(Math.round(v * 100)))
/** The tone of a score: the report is read at a glance, so three steps and no more. */
const tone = (n: number | null): string => (n === null ? "bg-foreground/[0.08] text-muted-foreground" : n >= 95 ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300" : n >= 80 ? "bg-amber-500/15 text-amber-700 dark:text-amber-300" : "bg-red-500/15 text-red-700 dark:text-red-300")

/** The fidelity report of the last import: per frame Gora's picture, Figma's and the difference, the pixel and node scores, the nodes that moved most. */
export function FigmaReportDialog({ projectId, open, onOpenChange }: { projectId: string; open: boolean; onOpenChange: (open: boolean) => void }) {
  const t = useT()
  const q = trpc.designFigma.report.useQuery({ projectId }, { enabled: open, staleTime: 0, retry: false })
  const data = q.data
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex h-[min(760px,calc(100%-2rem))] w-[920px] max-w-[calc(100%-2rem)] flex-col gap-3 p-5" data-testid="figma-report">
        <DialogHeader className="gap-0.5 pr-6">
          <DialogTitle className="text-base font-semibold">{t("structure.figmaImport.report.title")}</DialogTitle>
          <p className="text-meta text-muted-foreground">{t("structure.figmaImport.report.subtitle")}</p>
        </DialogHeader>
        {!data ? (
          <p className="text-meta text-muted-foreground" data-testid="figma-report-empty">{t("structure.figmaImport.report.empty")}</p>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className={`rounded-md px-2 py-0.5 text-meta font-medium ${tone(data.report.score)}`} data-testid="figma-report-score">{t("structure.figmaImport.report.score", { n: data.report.score ?? "–" })}</span>
              {data.report.fontsMissing.length ? <span className="text-meta text-muted-foreground">{t("structure.figmaImport.report.fontsMissing", { list: data.report.fontsMissing.join(", ") })}</span> : null}
            </div>
            <ul className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pr-1">
              {data.report.frames.map((f) => {
                const pics = data.pictures[f.id]
                return (
                  <li key={f.id} className="flex flex-col gap-2 rounded-lg border border-hairline p-3" data-testid="figma-report-frame">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <span className="text-meta font-medium text-foreground">{f.name}</span>
                      <span className="text-meta text-muted-foreground">{t("structure.figmaImport.flow.frameMeta", { w: String(f.w), h: String(f.h) })}</span>
                      <span className={`rounded-md px-1.5 py-0.5 text-meta font-medium ${tone(f.score)}`}>{f.score ?? "–"}</span>
                      {f.status === "ok" || f.boxMatch !== null ? (
                        <span className="text-meta text-muted-foreground">{f.pixelMatch !== null ? `${t("structure.figmaImport.report.pixels", { n: pct(f.pixelMatch) })} · ` : ""}{t("structure.figmaImport.report.boxes", { n: pct(f.boxMatch) })}</span>
                      ) : null}
                    </div>
                    {f.status === "noReference" ? <p className="text-meta text-muted-foreground">{t("structure.figmaImport.report.noReference")}</p> : null}
                    {f.status === "error" ? <p className="text-meta text-destructive">{t("structure.figmaImport.report.error")}{f.message ? `: ${f.message}` : ""}</p> : null}
                    {f.sizeMismatch ? <p className="text-meta text-amber-700 dark:text-amber-300">{t("structure.figmaImport.report.sizeMismatch", { a: f.sizeMismatch.gora.join("×"), b: f.sizeMismatch.figma.join("×") })}</p> : null}
                    {pics ? (
                      <div className="grid grid-cols-3 gap-2">
                        {(["gora", "figma", "diff"] as const).map((k) => (
                          <figure key={k} className="flex min-w-0 flex-col gap-1">
                            <div className="flex max-h-56 items-start justify-center overflow-hidden rounded-md bg-foreground/[0.04]">
                              {pics[k] ? <img src={pics[k]!} alt={t(`structure.figmaImport.report.${k}`)} className="max-h-56 w-auto max-w-full object-contain" /> : null}
                            </div>
                            <figcaption className="text-center text-meta text-muted-foreground">{t(`structure.figmaImport.report.${k}`)}</figcaption>
                          </figure>
                        ))}
                      </div>
                    ) : null}
                    {f.worstBoxes.length ? (
                      <div className="text-meta text-muted-foreground">
                        <span className="text-foreground">{t("structure.figmaImport.report.worst")}: </span>
                        {f.worstBoxes.slice(0, 3).map((b) => `${b.name} (${b.dx >= 0 ? "+" : ""}${b.dx}, ${b.dy >= 0 ? "+" : ""}${b.dy}, ${b.dw >= 0 ? "+" : ""}${b.dw}×${b.dh >= 0 ? "+" : ""}${b.dh})`).join("; ")}
                      </div>
                    ) : null}
                  </li>
                )
              })}
            </ul>
            {data.report.notes.length ? (
              <details className="text-meta text-muted-foreground">
                <summary className="cursor-pointer select-none hover:text-foreground">{t("structure.figmaImport.report.notes")} ({data.report.notes.length})</summary>
                <ul className="mt-1 list-disc pl-4">{data.report.notes.map((n, i) => <li key={i}>{n}</li>)}</ul>
              </details>
            ) : null}
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
