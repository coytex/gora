"use client"

import { useState } from "react"
import type { MadeUpItem } from "../../../shared/passport"
import { Button } from "../../components/ui/button"
import { useT } from "../../lib/i18n"
import { cn } from "../../lib/utils"
import { canConfirmItem } from "./results-lib"

export type MadeUpAction = "confirm" | "replace" | "keep"

/**
 * «В этой версии придумано:» — the real-world facts the version holds that the project does not know. Each one is
 * confirmed (true: it goes to the passport), replaced (the owner types the real value) or kept as is.
 */
export function MadeUpList({ items, busy, onResolve }: { items: MadeUpItem[]; busy: boolean; onResolve: (item: MadeUpItem, action: MadeUpAction, replacement?: string) => void }) {
  const t = useT()
  const [replacing, setReplacing] = useState<string | null>(null)
  const [text, setText] = useState("")
  if (items.length === 0) return null
  const pending = items.filter((item) => !item.resolution).length

  const submitReplace = (item: MadeUpItem) => {
    const value = text.trim()
    if (!value) return
    onResolve(item, "replace", value)
    setReplacing(null)
    setText("")
  }

  return (
    <div className="flex min-w-0 flex-col gap-1.5 rounded-sm border border-hairline bg-muted/40 p-2" data-testid="result-madeup" data-pending={pending}>
      <div className="text-meta font-medium text-foreground">{pending > 0 ? t("chat.preview.results.madeUpTitle") : t("chat.preview.results.madeUpAllChecked")}</div>
      {items.map((item) => (
        <div key={item.key} className="flex min-w-0 flex-col gap-1 border-t border-hairline pt-1.5 first:border-t-0 first:pt-0" data-testid="result-madeup-item" data-resolved={item.resolution ?? undefined}>
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
            <span className="flex-shrink-0 rounded-sm bg-accent px-1 text-meta text-muted-foreground">{item.source === "declared" ? (item.label ?? t("chat.preview.results.madeUpDeclared")) : t(`chat.preview.results.kind.${item.kind === "other" ? "misc" : item.kind}`)}</span>
            <span className={cn("min-w-0 break-all text-body text-foreground", item.resolution && "text-muted-foreground line-through")}>{item.value}</span>
          </div>
          {item.where ? <div className="text-meta text-muted-foreground">{t("chat.preview.results.madeUpWhere", { where: item.where })}</div> : null}
          {item.resolution ? (
            <div className="text-meta text-muted-foreground">
              {item.resolution === "confirmed"
                ? t("chat.preview.results.resolvedConfirmed")
                : item.resolution === "replaced"
                  ? t("chat.preview.results.resolvedReplaced", { value: item.replacement ?? "" })
                  : t("chat.preview.results.resolvedKept")}
            </div>
          ) : replacing === item.key ? (
            <div className="flex items-center gap-1">
              <input
                autoFocus
                value={text}
                onChange={(event) => setText(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                    event.preventDefault()
                    submitReplace(item)
                  } else if (event.key === "Escape") setReplacing(null)
                }}
                placeholder={t("chat.preview.results.replaceInput")}
                className="h-7 min-w-0 flex-1 rounded-md border border-input bg-background px-2 text-body outline-none focus:border-primary"
                data-testid="result-madeup-input"
              />
              <Button size="sm" className="h-7 px-2 text-meta" disabled={busy || text.trim() === ""} onClick={() => submitReplace(item)}>
                {t("chat.preview.results.replaceSave")}
              </Button>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-1">
              {canConfirmItem(item) ? (
                <Button variant="outline" size="sm" className="h-6 px-2 text-meta" disabled={busy} onClick={() => onResolve(item, "confirm")}>
                  {t("chat.preview.results.confirm")}
                </Button>
              ) : null}
              <Button
                variant="outline"
                size="sm"
                className="h-6 px-2 text-meta"
                disabled={busy}
                onClick={() => {
                  setReplacing(item.key)
                  setText("")
                }}
              >
                {t("chat.preview.results.replace")}
              </Button>
              <Button variant="ghost" size="sm" className="h-6 px-2 text-meta" disabled={busy} onClick={() => onResolve(item, "keep")}>
                {t("chat.preview.results.keep")}
              </Button>
            </div>
          )}
        </div>
      ))}
    </div>
  )
}
