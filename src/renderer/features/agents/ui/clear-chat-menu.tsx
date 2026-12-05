"use client"

import { memo, useState } from "react"
import { useAtomValue } from "jotai"
import { useT } from "../../../lib/i18n"
import { IconAction } from "../../../components/ui/icon-action"
import { Popover, PopoverContent, PopoverTrigger } from "../../../components/ui/popover"
import { History, Trash2 } from "../../../icons/gora"
import { clearChatHistory } from "../lib/chat-history-client"
import { subChatStatusAtomFamily } from "../stores/sub-chat-status"

/**
 * «Очистить чат» in the chat's header: one compact confirm with the two ways to empty it. «Начать заново» keeps the
 * history on screen and the agent forgets it; «Удалить всю историю» removes it. Both can be taken back from the toast.
 */
export const ClearChatMenu = memo(function ClearChatMenu({ subChatId, className, size }: { subChatId: string | null | undefined; className?: string; size?: "sm" | "md" }) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const status = useAtomValue(subChatStatusAtomFamily(subChatId ?? ""))
  const running = status === "streaming" || status === "submitted"
  if (!subChatId) return null
  const go = (mode: "restart" | "delete") => {
    setOpen(false)
    void clearChatHistory(subChatId, mode)
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <IconAction label={running ? t("chat.history.running") : t("chat.history.clearChat")} disabled={running} size={size} className={className} data-clear-chat="">
          <Trash2 />
        </IconAction>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72 p-1" data-clear-chat-confirm="">
        <button
          type="button"
          onClick={() => go("restart")}
          className="flex w-full items-start gap-2.5 rounded-sm px-2 py-2 text-left transition-colors hover:bg-foreground/[0.06] focus-visible:bg-foreground/[0.06] focus-visible:outline-none"
        >
          <History className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
          <span className="min-w-0">
            <span className="block text-body font-medium text-foreground">{t("chat.history.clearRestart")}</span>
            <span className="block text-meta text-muted-foreground">{t("chat.history.clearRestartHint")}</span>
          </span>
        </button>
        <button
          type="button"
          onClick={() => go("delete")}
          className="flex w-full items-start gap-2.5 rounded-sm px-2 py-2 text-left transition-colors hover:bg-foreground/[0.06] focus-visible:bg-foreground/[0.06] focus-visible:outline-none"
        >
          <Trash2 className="mt-0.5 size-4 shrink-0 text-negative" aria-hidden />
          <span className="min-w-0">
            <span className="block text-body font-medium text-negative">{t("chat.history.clearDelete")}</span>
            <span className="block text-meta text-muted-foreground">{t("chat.history.clearDeleteHint")}</span>
          </span>
        </button>
      </PopoverContent>
    </Popover>
  )
})
