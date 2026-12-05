"use client"

import { useEffect, useRef } from "react"
import { toast } from "sonner"
import { Button } from "../../components/ui/button"
import { Loader2 } from "../../icons/gora"
import { useT } from "../../lib/i18n"
import { trpc } from "../../lib/trpc"
import { formatSize } from "../files/files-format"
import { MIRROR_MAX_ARCHIVE_BYTES } from "../../../shared/mac-mirror"
import { requestPhase, SECRETS_SHOWN } from "./mac-mirror-lib"

/**
 * The approval card of a Mac folder the main chat asked to work on. It names the folder, how much would be copied and which
 * secret-like files stay on the Mac (by name); nothing is copied until «Скопировать». The count comes from the desktop,
 * which looks at the folder; the request itself lives on the server.
 */
export function MacMirrorRequestCard({ requestId }: { requestId: string }) {
  const t = useT()
  const utils = trpc.useUtils()
  const request = trpc.macMirror.request.useQuery(
    { requestId },
    { retry: false, refetchInterval: (q) => (q.state.data && (q.state.data.status === "awaiting" || q.state.data.status === "working") ? 3_000 : false) },
  )
  const scan = trpc.macMirror.scan.useMutation()
  const approve = trpc.macMirror.approve.useMutation()
  const decline = trpc.macMirror.decline.useMutation()
  const view = request.data
  const scanned = useRef(false)
  const startScan = () => {
    scanned.current = true
    scan.mutate({ requestId }, { onSuccess: () => void utils.macMirror.request.invalidate({ requestId }) })
  }
  useEffect(() => {
    if (!view || view.status !== "awaiting" || view.scan || scanned.current) return
    startScan()
  }, [view, requestId])
  if (!view) return null
  // A folder that cannot be read (missing, no permission, empty) shows its reason and can be tried again or declined
  const scanFailed = scan.isError && !view.scan && view.status === "awaiting"
  const phase = scanFailed ? "scan-failed" : requestPhase(view)
  const done = async () => {
    await Promise.all([utils.macMirror.request.invalidate({ requestId }), utils.macMirror.projects.invalidate(), utils.projects.list.invalidate()])
  }
  const onApprove = async () => {
    try {
      await approve.mutateAsync({ requestId })
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    } finally {
      await done()
    }
  }
  const secrets = view.scan?.skippedSecrets ?? []
  return (
    <div className="my-1 flex min-w-0 flex-col gap-1.5 rounded-md border border-hairline bg-background p-3" data-testid="mac-mirror-request" data-phase={phase}>
      <p className="text-body text-foreground">{t("chat.macMirror.request.title")}</p>
      <p className="truncate text-meta text-muted-foreground" title={view.macRoot}>{t("chat.macMirror.request.folder", { root: view.macRoot })}</p>
      {phase === "scanning" ? (
        <p className="flex items-center gap-1 text-meta text-muted-foreground"><Loader2 className="h-3 w-3 animate-spin" />{t("chat.macMirror.request.scanning")}</p>
      ) : null}
      {scanFailed ? (
        <div className="flex min-w-0 items-center gap-1" data-testid="mac-mirror-scan-error">
          <p className="min-w-0 text-meta text-foreground" role="alert">{t("chat.macMirror.request.scanFailed", { error: scan.error?.message ?? "" })}</p>
          <Button variant="outline" size="sm" className="h-6 px-2 text-meta" data-testid="mac-mirror-rescan" onClick={() => { scan.reset(); startScan() }}>{t("chat.macMirror.request.rescan")}</Button>
        </div>
      ) : null}
      {view.scan ? <p className="text-meta text-foreground" data-testid="mac-mirror-summary">{t("chat.macMirror.request.summary", { files: view.scan.files, size: formatSize(view.scan.bytes) })}</p> : null}
      {view.scan && view.scan.bytes > MIRROR_MAX_ARCHIVE_BYTES ? <p className="text-meta text-foreground" role="alert" data-testid="mac-mirror-too-big">{t("chat.macMirror.request.tooBig", { limit: formatSize(MIRROR_MAX_ARCHIVE_BYTES) })}</p> : null}
      <p className="text-meta text-muted-foreground">{t("chat.macMirror.request.notCopied")}</p>
      {secrets.length > 0 ? (
        <div className="flex min-w-0 flex-col text-meta text-muted-foreground" data-testid="mac-mirror-secrets">
          <span>{t("chat.macMirror.request.secretsTitle", { count: secrets.length })}</span>
          {secrets.slice(0, SECRETS_SHOWN).map((name) => <span key={name} className="truncate font-mono" title={name}>{name}</span>)}
          {secrets.length > SECRETS_SHOWN ? <span>{t("chat.macMirror.request.secretsMore", { count: secrets.length - SECRETS_SHOWN })}</span> : null}
        </div>
      ) : null}
      {view.scan && view.scan.skippedOther > 0 ? <p className="text-meta text-muted-foreground">{t("chat.macMirror.request.otherSkipped", { count: view.scan.skippedOther })}</p> : null}
      <p className="text-meta text-muted-foreground">{t("chat.macMirror.request.writeBack")}</p>
      {phase === "ready" || phase === "scanning" || phase === "scan-failed" ? (
        <div className="flex items-center gap-1">
          <Button size="sm" className="h-7 px-3 text-meta" disabled={phase !== "ready" || approve.isPending} data-testid="mac-mirror-approve" onClick={() => void onApprove()}>
            {t("chat.macMirror.request.approve")}
          </Button>
          <Button variant="outline" size="sm" className="h-7 px-3 text-meta" disabled={approve.isPending} data-testid="mac-mirror-decline" onClick={() => void decline.mutateAsync({ requestId }).finally(done)}>
            {t("chat.macMirror.request.decline")}
          </Button>
        </div>
      ) : null}
      {phase === "working" ? <p className="flex items-center gap-1 text-meta text-muted-foreground"><Loader2 className="h-3 w-3 animate-spin" />{t("chat.macMirror.request.working")}</p> : null}
      {phase === "done" ? <p className="text-meta text-foreground">{t("chat.macMirror.request.done")}</p> : null}
      {phase === "declined" ? <p className="text-meta text-muted-foreground">{t("chat.macMirror.request.declined")}</p> : null}
      {phase === "failed" ? <p className="text-meta text-foreground" role="alert">{t("chat.macMirror.request.failed", { error: view.error ?? "" })}</p> : null}
    </div>
  )
}
