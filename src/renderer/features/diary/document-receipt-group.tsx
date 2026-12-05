import type { ReactNode } from "react"
import { ChevronRight } from "../../icons/gora"
import { Button } from "../../components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../../components/ui/collapsible"
import { useT } from "../../lib/i18n"
import type { DocumentReceiptData } from "./document-chat-messages"

export type DocumentReceiptGroupProps = {
  receipts: readonly DocumentReceiptData[]
  renderReceipt: (receipt: DocumentReceiptData) => ReactNode
  defaultOpen?: boolean
}

const actionKeys = { create: "created", patch: "changed", append: "appended", move: "moved" } as const

function ReceiptList({ receipts, renderReceipt, label }: Pick<DocumentReceiptGroupProps, "receipts" | "renderReceipt"> & { label: string }) {
  return <div role="list" aria-label={label} tabIndex={0} className="max-h-56 min-w-0 overflow-y-auto overscroll-contain rounded-md px-1">
    {receipts.map(receipt => <div role="listitem" key={receipt.key} className="min-w-0 border-b border-hairline last:border-0">{renderReceipt(receipt)}</div>)}
  </div>
}

export function DocumentReceiptGroup({ receipts, renderReceipt, defaultOpen = false }: DocumentReceiptGroupProps) {
  const t = useT()
  if (!receipts.length) return null
  const attention = receipts.filter(receipt => receipt.failed || receipt.result.proposedMarkdown !== undefined)
  const changed = receipts.filter(receipt => !receipt.failed && receipt.result.proposedMarkdown === undefined)
  const counts = (Object.keys(actionKeys) as Array<keyof typeof actionKeys>)
    .map(action => ({ action, count: changed.filter(receipt => receipt.action === action).length }))
    .filter(item => item.count > 0)
    .map(item => t("notesEditor.receiptGroup.actionCount", { action: t(`notesEditor.receiptGroup.actions.${actionKeys[item.action]}`), count: item.count })).join(" · ")
  return <div className="my-1 min-w-0 space-y-1">
    {attention.length > 0 && <ReceiptList receipts={attention} renderReceipt={renderReceipt} label={t("notesEditor.receiptGroup.attention")} />}
    {changed.length > 0 && <Collapsible defaultOpen={defaultOpen} className="group/receipts min-w-0">
      <CollapsibleTrigger asChild>
        <Button type="button" variant="ghost" size="sm" className="h-auto min-h-7 w-full justify-start gap-2 whitespace-normal rounded-md bg-muted/25 px-2 py-1 text-left text-meta text-muted-foreground">
          <ChevronRight className="size-4 shrink-0 transition-transform duration-150 group-data-[state=open]/receipts:rotate-90 motion-reduce:transition-none" />
          <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 gap-y-1"><span className="text-foreground">{t("notesEditor.receiptGroup.summary", { count: changed.length })}</span><span className="text-meta font-normal">{counts}</span></span>
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent className="pt-1">
        <ReceiptList receipts={changed} renderReceipt={renderReceipt} label={t("notesEditor.receiptGroup.changed")} />
      </CollapsibleContent>
    </Collapsible>}
  </div>
}
