"use client"

import { memo, useState } from "react"
import { useT } from "../../../lib/i18n"
import { cn } from "../../../lib/utils"
import { IconAction } from "../../../components/ui/icon-action"
import { Popover, PopoverClose, PopoverContent, PopoverTrigger } from "../../../components/ui/popover"
import { Eye, MessageHidden, Trash2 } from "../../../icons/gora"
import { deleteMessage, setMessageInContext } from "../lib/chat-history-client"
import { useIsHubChat } from "../main/hub-chat-context"

interface MessageHistoryButtonsProps {
  subChatId: string
  messageId: string
  /** Whose message it is: decides what «вместе с…» names. */
  role: "user" | "assistant"
  excluded: boolean
  className?: string
  size?: "sm" | "md"
}

/**
 * The two hover actions of a message: keep it out of the agent's context (it stays in the chat, dimmed) and delete it
 * (a small confirm: this message alone, or together with its answer / its question).
 */
export const MessageHistoryButtons = memo(function MessageHistoryButtons({ subChatId, messageId, role, excluded, className, size = "md" }: MessageHistoryButtonsProps) {
  const t = useT()
  const hub = useIsHubChat()
  const [open, setOpen] = useState(false)
  const go = (scope: "message" | "pair") => {
    setOpen(false)
    void deleteMessage(subChatId, messageId, scope)
  }
  return (
    <div className={cn("flex items-center gap-0.5", className)} data-message-history="">
      <IconAction
        size={size}
        side="top"
        label={excluded ? t("chat.history.backToContext") : t("chat.history.hideFromContext")}
        onClick={() => void setMessageInContext(subChatId, messageId, excluded)}
      >
        {excluded ? <Eye /> : <MessageHidden />}
      </IconAction>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <IconAction size={size} side="top" danger label={t("chat.history.delete")}>
            <Trash2 />
          </IconAction>
        </PopoverTrigger>
        <PopoverContent align="end" className="w-60 p-2" data-message-delete-confirm="">
          <p className="px-1 pb-2 text-body font-medium text-foreground">{t("chat.history.confirmDelete")}</p>
          <div className="flex flex-col gap-0.5">
            <button
              type="button"
              onClick={() => go("message")}
              className="flex h-8 items-center rounded-sm px-2 text-left text-body text-negative transition-colors hover:bg-foreground/[0.06] focus-visible:bg-foreground/[0.06] focus-visible:outline-none"
            >
              {t("chat.history.deleteOnly")}
            </button>
            <button
              type="button"
              onClick={() => go("pair")}
              className="flex h-8 items-center rounded-sm px-2 text-left text-body text-negative transition-colors hover:bg-foreground/[0.06] focus-visible:bg-foreground/[0.06] focus-visible:outline-none"
            >
              {role === "user" ? t("chat.history.deleteWithAnswer") : t("chat.history.deleteWithQuestion")}
            </button>
            <PopoverClose asChild>
              <button
                type="button"
                className="flex h-8 items-center rounded-sm px-2 text-left text-body text-muted-foreground transition-colors hover:bg-foreground/[0.06] focus-visible:bg-foreground/[0.06] focus-visible:outline-none"
              >
                {t("chat.history.cancel")}
              </button>
            </PopoverClose>
          </div>
          {hub && <p className="px-1 pt-2 text-meta text-muted-foreground">{t("chat.history.memoryKept")}</p>}
        </PopoverContent>
      </Popover>
    </div>
  )
})

/** One quiet line under a message the owner took out of the context. */
export const NotInContextRow = memo(function NotInContextRow({ subChatId, messageId }: { subChatId: string; messageId: string }) {
  const t = useT()
  return (
    <div className="mt-1 flex h-6 items-center gap-1.5 px-0.5 text-meta text-muted-foreground" data-not-in-context="">
      <MessageHidden className="size-3.5 shrink-0" aria-hidden />
      <span>{t("chat.history.notInContext")}</span>
      <button
        type="button"
        onClick={() => void setMessageInContext(subChatId, messageId, true)}
        className="rounded-sm px-1 text-foreground/80 underline-offset-2 transition-colors hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {t("chat.history.restore")}
      </button>
    </div>
  )
})
