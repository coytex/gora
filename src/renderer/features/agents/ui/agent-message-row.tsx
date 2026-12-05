"use client"

import { memo, useState } from "react"
import { useT } from "../../../lib/i18n"
import { cn } from "../../../lib/utils"
import { AlertCircle, Bot, Check, ChevronRight, HelpCircle } from "../../../icons/gora"
import { ChatMarkdownRenderer } from "../../../components/chat-markdown-renderer"
import type { AgentMessageInfo, AgentOriginStatus } from "../../../../shared/agent-origin"

interface AgentMessageRowProps {
  messageId: string
  info: AgentMessageInfo
  /** The full text of the message (shown as markdown when expanded). */
  text: string
}

const STATUS_STYLE: Record<Exclude<AgentOriginStatus, "info">, string> = {
  done: "text-emerald-600 dark:text-emerald-400",
  failed: "text-destructive",
  needs_input: "text-yellow-600 dark:text-yellow-500",
}

function StatusIcon({ status }: { status: Exclude<AgentOriginStatus, "info"> }) {
  const Icon = status === "done" ? Check : status === "failed" ? AlertCircle : HelpCircle
  return <Icon className="size-3.5 shrink-0" aria-hidden />
}

/**
 * A message that an agent or Gora wrote (a task's report to the main chat, a correction sent to a task,
 * a scheduled wake-up) is not the owner's words: one calm row, collapsed, instead of a bubble that looks
 * like something the owner typed. Click opens the full text as markdown.
 */
export const AgentMessageRow = memo(function AgentMessageRow({ messageId, info, text }: AgentMessageRowProps) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const { origin } = info
  const merged = info.kind === "task-update" && info.updates > 1
  const sender = merged
    ? t("chatTools.agentMessage.updates", { count: info.updates })
    : origin.from === "main chat"
      ? t("chatTools.agentMessage.sender.mainChat")
      : origin.from === "lead"
        ? t("chatTools.agentMessage.sender.lead")
        : origin.from || t(`chatTools.agentMessage.sender.${info.kind}`)
  const status = origin.status && origin.status !== "info" ? origin.status : null
  const statusLabel = status ? t(`chatTools.agentMessage.status.${status}`) : ""
  return (
    <div className="min-w-0 max-w-full" data-agent-message data-message-id={messageId} data-agent-kind={info.kind}>
      <button
        type="button"
        aria-expanded={open}
        title={open ? t("chatTools.agentMessage.collapse") : t("chatTools.agentMessage.expand")}
        onClick={() => setOpen((value) => !value)}
        className="flex h-7 w-full min-w-0 items-center gap-2 rounded-md px-2 text-left text-body transition-colors hover:bg-foreground/[0.06] focus-visible:bg-foreground/[0.06] focus-visible:outline-none"
      >
        <Bot className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        <span className="max-w-[40%] shrink-0 truncate font-medium text-foreground/80">{sender}</span>
        {!open && info.summary && <span className="min-w-0 flex-1 truncate text-muted-foreground">{info.summary}</span>}
        {open && <span className="flex-1" />}
        {status && (
          <span className={cn("flex shrink-0 items-center gap-1 text-xs", STATUS_STYLE[status])} data-agent-status={status}>
            <StatusIcon status={status} />
            {statusLabel}
          </span>
        )}
        <ChevronRight className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform duration-150", open && "rotate-90")} aria-hidden />
      </button>
      {open && (
        <div className="ml-[15px] mt-1 min-w-0 max-w-full border-l border-border pl-3 text-muted-foreground [overflow-wrap:anywhere]" data-agent-message-body>
          <ChatMarkdownRenderer content={text} size="sm" />
        </div>
      )}
    </div>
  )
})
