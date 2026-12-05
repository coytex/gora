import { FileDiff, FileText, Undo2 } from "../../icons/gora"
import { Button } from "../../components/ui/button"
import { IconAction } from "../../components/ui/icon-action"
import { useT } from "../../lib/i18n"

export type DocumentReceiptCardProps = {
  title: string
  label: string
  failed: boolean
  unknownOutcome?: boolean
  undoing: boolean
  canUndo: boolean
  onOpen: () => void
  onUndo: () => void
  onShowProposal?: () => void
}

export function DocumentReceiptCard({ title, label, failed, unknownOutcome = false, undoing, canUndo, onOpen, onUndo, onShowProposal }: DocumentReceiptCardProps) {
  const t = useT()
  return <div className="flex min-w-0 max-w-full flex-wrap items-center gap-1 rounded-md">
    <Button type="button" variant="ghost" size="sm" className="h-7 min-w-0 max-w-full flex-1 basis-32 justify-start gap-2 px-2 text-meta" aria-label={t("notesEditor.receiptCard.open", { title })} title={title} onClick={onOpen}>
      <FileText className="size-4 text-muted-foreground" />
      <span className="truncate">{title}</span>
    </Button>
    <span className={`inline-flex shrink-0 items-center gap-2 px-1 text-meta leading-5 ${failed ? "text-ink-secondary" : "text-muted-foreground"}`}>{failed && !unknownOutcome && <span aria-hidden="true" className="size-2 rounded-full bg-negative" />}{unknownOutcome ? t("notesEditor.receiptCard.unknown") : failed ? t("notesEditor.receiptCard.notApplied") : label}</span>
    {!failed && !unknownOutcome && canUndo && <Button type="button" variant="ghost" size="icon" className="h-7 w-7 shrink-0 text-muted-foreground" aria-label={t("notesEditor.receiptCard.undo", { title })} title={t("notesEditor.receiptCard.undo", { title })} disabled={undoing} aria-busy={undoing || undefined} onClick={onUndo}>
      <Undo2 className="size-4" />
    </Button>}
    {(failed || unknownOutcome) && onShowProposal && <IconAction label={unknownOutcome ? t("notesEditor.receiptCard.compare") : t("notesEditor.receiptCard.proposal")} aria-label={unknownOutcome ? t("notesEditor.receiptCard.compareAria", { title }) : t("notesEditor.receiptCard.viewAria", { title })} onClick={onShowProposal}><FileDiff /></IconAction>}
    {unknownOutcome && <p className="basis-full px-2 pb-1 text-meta text-muted-foreground">{t("notesEditor.receiptCard.unknownHint")}</p>}
  </div>
}
