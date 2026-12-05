"use client"

import { toast } from "sonner"
import { Loader2, RefreshCw } from "../../../../icons/gora"
import { formatDate, useT } from "../../../../lib/i18n"
import { trpc } from "../../../../lib/trpc"
import { useDesignScan } from "../use-design-scan"

/**
 * The statuses of the grid read the STORED scan of the project's main copy, not the code as it is this minute: this line says so,
 * says when that scan was made, and has «Пересканировать» (design.rescan), which reads the code now and stores a new scan.
 * While it runs the button shows progress; a failure is said, and the old scan stays.
 */
export function RescanBar({ projectId }: { projectId: string }) {
  const t = useT()
  const utils = trpc.useUtils()
  const rescan = trpc.design.rescan.useMutation()
  const { scan, empty, isError } = useDesignScan(projectId)
  const run = async () => {
    try {
      await rescan.mutateAsync({ projectId })
      toast.success(t("structure.designBuild.rescan.done"))
    } catch (error) {
      toast.error(error instanceof Error && error.message ? error.message : t("structure.designBuild.rescan.failed"))
    } finally {
      void utils.design.get.invalidate()
      void utils.design.scan.invalidate()
    }
  }
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-meta text-muted-foreground" data-testid="build-rescan">
      <span className="min-w-0" data-testid="build-rescan-text" data-scanned={empty ? "false" : "true"}>
        {isError ? t("structure.designBuild.rescan.unknown")
          : empty ? t("structure.designBuild.rescan.never")
          : t("structure.designBuild.rescan.last", { date: formatDate(scan.scannedAt, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) })}
      </span>
      <button type="button" disabled={rescan.isPending} onClick={() => void run()} className="flex h-6 flex-shrink-0 items-center gap-1 rounded-md bg-foreground/[0.07] px-2 text-meta text-foreground hover:bg-foreground/[0.12] disabled:pointer-events-none disabled:opacity-60" data-testid="build-rescan-button" aria-busy={rescan.isPending}>
        {rescan.isPending ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3" />}
        {t(rescan.isPending ? "structure.designBuild.rescan.running" : "structure.designBuild.rescan.button")}
      </button>
    </div>
  )
}
