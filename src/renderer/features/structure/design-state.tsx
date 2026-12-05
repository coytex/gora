"use client"

import { useT } from "../../lib/i18n"

/** The design layers while the design is being read, and when it could not be read: neither is «there is no interface yet». */
export function DesignState({ kind, onRetry }: { kind: "loading" | "error"; onRetry?: () => void }) {
  const t = useT()
  return (
    <div className="flex h-full min-h-0 flex-1 items-center justify-center px-6 py-8" data-testid={kind === "loading" ? "structure-design-loading" : "structure-design-error"} role={kind === "error" ? "alert" : "status"}>
      {kind === "loading" ? (
        <p className="text-meta text-muted-foreground">{t("structure.designState.loading")}</p>
      ) : (
        <div className="flex max-w-sm flex-col items-center gap-2 text-center">
          <div className="text-body font-medium text-foreground">{t("structure.designState.errorTitle")}</div>
          <p className="text-meta text-muted-foreground">{t("structure.designState.errorHint")}</p>
          <button type="button" onClick={onRetry} data-testid="structure-design-retry" className="mt-1 h-7 rounded-md bg-foreground/[0.08] px-2.5 text-meta font-medium text-foreground transition-colors hover:bg-foreground/[0.12]">
            {t("structure.designState.retry")}
          </button>
        </div>
      )}
    </div>
  )
}
