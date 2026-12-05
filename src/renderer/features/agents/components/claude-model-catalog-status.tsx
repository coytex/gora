import { useT } from "../../../lib/i18n"
import React from "react"
import { Loader2 } from "../../../icons/gora"

export function ClaudeModelCatalogStatus({ catalog }: {
  catalog: { isLoading: boolean; isFetching: boolean; error: string | null; retry: () => Promise<unknown> }
}) {
  const t = useT()
  if (catalog.error) return (
    <div role="alert" className="px-3 py-2 text-meta text-muted-foreground">
      <p>{t("chat.claudeCatalog.loadFailed")}</p>
      <p className="mt-1 break-words">{catalog.error}</p>
      <button type="button" disabled={catalog.isFetching} onClick={() => void catalog.retry()} className="mt-2 rounded-sm text-foreground underline underline-offset-2 disabled:opacity-50">
        {catalog.isFetching ? t("chat.codexCatalog.retrying") : t("common.retry")}
      </button>
    </div>
  )
  if (catalog.isLoading || catalog.isFetching) return (
    <div role="status" className="flex items-center gap-2 px-3 py-2 text-meta text-muted-foreground">
      <Loader2 className="h-3 w-3 animate-spin motion-reduce:animate-none" />{t("uiMisc.misc.loadingClaudeModels")}
    </div>
  )
  return null
}
