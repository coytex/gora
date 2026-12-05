"use client"

/**
 * The one-time hint after the saved layouts were reset to the new default: a quiet line at the top of the chat column,
 * not a toast, so nothing covers the chat or the dock. It stays until the owner dismisses it, then never again.
 */
import { useAtom } from "jotai"
import { dockHintAtom } from "./dock-atoms"
import { translate, useT } from "../../lib/i18n"

export function dockHintText(): string {
  return translate("macDock.dock.hint.text")
}

export function DockHint() {
  const t = useT()
  const [state, setState] = useAtom(dockHintAtom)
  if (state !== "pending") return null
  return (
    <div
      role="status"
      data-dock-hint=""
      className="flex h-8 flex-shrink-0 items-center gap-3 border-b border-hairline px-3 text-meta text-ink-secondary"
    >
      <span className="min-w-0 flex-1 truncate">{dockHintText()}</span>
      <button
        type="button"
        onClick={() => setState("shown")}
        className="flex-shrink-0 rounded-sm px-2 py-0.5 text-meta text-foreground transition-colors hover:bg-foreground/[0.06]"
      >
        {t("macDock.dock.hint.gotIt")}
      </button>
    </div>
  )
}
