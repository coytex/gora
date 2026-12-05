import { useEffect, useRef, useState } from "react"
import { toast } from "sonner"
import { trpc } from "../../lib/trpc"
import { useT } from "../../lib/i18n"
import { cn } from "../../lib/utils"
import { Popover, PopoverContent, PopoverTrigger } from "../../components/ui/popover"
import { IconAction } from "../../components/ui/icon-action"
import { confirmDialog } from "../../components/ui/confirm-dialog"
import { readableChatName } from "../../../shared/mention-title"
import { agentChatDate } from "./agent-date"
import { AGENTS_ICONS } from "./agents-icons"
import { useAgentActions } from "./use-agent-actions"

const { archive: ArchiveIcon, restore: RestoreIcon, remove: RemoveIcon, switcher: SwitcherIcon } = AGENTS_ICONS

/** An inline rename field: Enter saves, Esc or a click away leaves the name as it was. */
function RenameField({ value, onSave, onDone, className }: { value: string; onSave: (name: string) => Promise<void> | void; onDone: () => void; className?: string }) {
  const ref = useRef<HTMLInputElement>(null)
  const [text, setText] = useState(value)
  useEffect(() => { ref.current?.focus(); ref.current?.select() }, [])
  const commit = async () => {
    const name = text.trim()
    if (name && name !== value) await onSave(name)
    onDone()
  }
  return (
    <input
      ref={ref}
      value={text}
      maxLength={120}
      aria-label={value}
      onChange={(event) => setText(event.target.value)}
      onClick={(event) => event.stopPropagation()}
      onBlur={() => void commit()}
      onKeyDown={(event) => {
        if (event.key === "Enter") { event.preventDefault(); void commit() }
        if (event.key === "Escape") { event.preventDefault(); onDone() }
      }}
      className={cn("h-6 min-w-0 rounded-[8px] bg-foreground/5 px-1.5 text-body text-foreground outline-none", className)}
    />
  )
}

/**
 * «Название разговора ⌄»: a short list of the agent's conversations (newest first) with the date, put-away and delete on hover,
 * «Архив» to see the put-away ones. A double click on a title renames it.
 */
export function AgentConversationSwitcher({ agentId, chatId, title, onRenameCurrent }: {
  agentId: string
  chatId: string
  title: string
  /** The header's own rename for the open conversation (the sub-chat and the chat row together). */
  onRenameCurrent: (name: string) => Promise<void>
}) {
  const t = useT()
  const utils = trpc.useUtils()
  const { openConversation } = useAgentActions()
  const [open, setOpen] = useState(false)
  const [archived, setArchived] = useState(false)
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [renamingTitle, setRenamingTitle] = useState(false)
  const chats = trpc.goraAgents.listChats.useQuery({ id: agentId, archived }, { enabled: open, refetchInterval: open ? 15_000 : false })
  const rows = chats.data ?? []
  const refresh = () => { void utils.goraAgents.listChats.invalidate() }
  const fail = (error: { message: string; data?: { code?: string } | null }) => {
    toast.error(error.data?.code === "CONFLICT" ? t("goraAgents.chat.running") : error.message)
  }
  const archive = trpc.goraAgents.archiveChat.useMutation({ onSuccess: refresh, onError: fail })
  const remove = trpc.goraAgents.deleteChat.useMutation({ onSuccess: refresh, onError: fail })
  const rename = trpc.chats.rename.useMutation({ onSuccess: refresh, onError: fail })
  const untitled = t("goraAgents.chat.untitled")

  const confirmDelete = async (chat: { id: string; name: string | null }) => {
    const ok = await confirmDialog({
      title: t("goraAgents.page.deleteChatTitle", { name: readableChatName(chat.name) || untitled }),
      description: t("goraAgents.page.deleteChatDescription"),
      confirmText: t("goraAgents.page.deleteChat"),
      destructive: true,
    })
    if (ok) remove.mutate({ id: chat.id })
  }

  if (renamingTitle) {
    return <RenameField value={title} onSave={onRenameCurrent} onDone={() => setRenamingTitle(false)} className="w-full max-w-[320px]" />
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-no-drag=""
          aria-haspopup="dialog"
          aria-expanded={open}
          title={t("goraAgents.chat.switch")}
          onDoubleClick={(event) => { event.preventDefault(); setOpen(false); setRenamingTitle(true) }}
          className="inline-flex h-7 min-w-0 max-w-full items-center gap-1 rounded-[8px] px-1.5 text-body text-foreground transition-colors hover:bg-foreground/5 aria-expanded:bg-foreground/5"
        >
          <span className="min-w-0 truncate">{title || untitled}</span>
          <SwitcherIcon className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" sideOffset={6} aria-label={t("goraAgents.chat.switch")} className="flex w-[320px] flex-col gap-0.5 rounded-[16px] border-0 bg-secondary p-1.5 text-foreground shadow-none">
        <div role="listbox" aria-label={t("goraAgents.chat.switch")} className="flex max-h-[320px] flex-col gap-0.5 overflow-y-auto">
          {rows.length === 0 && <p className="px-2 py-1.5 text-caption text-muted-foreground">{archived ? t("goraAgents.page.archivedChatsEmpty") : t("goraAgents.page.chatsEmpty")}</p>}
          {rows.map((chat) => (
            <div
              key={chat.id}
              role="option"
              aria-selected={chat.id === chatId}
              data-chat-id={chat.id}
              className={cn("group flex h-8 w-full items-center gap-1 rounded-[10px] pl-2 pr-1 text-caption transition-colors", chat.id === chatId ? "bg-foreground/[.09] text-foreground" : "text-ink-secondary hover:bg-foreground/5 hover:text-foreground", chat.archived && "opacity-60")}
            >
              {renamingId === chat.id ? (
                <RenameField value={readableChatName(chat.name) || untitled} onSave={async (name) => { await rename.mutateAsync({ id: chat.id, name }) }} onDone={() => setRenamingId(null)} className="flex-1" />
              ) : (
                <button
                  type="button"
                  className="flex min-w-0 flex-1 items-center gap-2 text-left"
                  onClick={() => { if (chat.archived) return; setOpen(false); if (chat.id !== chatId) openConversation(agentId, chat.id) }}
                  onDoubleClick={() => setRenamingId(chat.id)}
                >
                  <span className="min-w-0 flex-1 truncate">{readableChatName(chat.name) || untitled}</span>
                  <span className="shrink-0 whitespace-nowrap text-meta tabular-nums text-muted-foreground group-hover:hidden">{agentChatDate(chat.updatedAt)}</span>
                </button>
              )}
              <span className="hidden shrink-0 items-center group-hover:flex">
                {chat.archived
                  ? <IconAction size="sm" label={t("goraAgents.page.restoreChat")} onClick={() => archive.mutate({ id: chat.id, archived: false })}><RestoreIcon /></IconAction>
                  : <IconAction size="sm" label={t("goraAgents.page.archiveChat")} onClick={() => archive.mutate({ id: chat.id })}><ArchiveIcon /></IconAction>}
                <IconAction size="sm" danger label={t("goraAgents.page.deleteChat")} onClick={() => void confirmDelete(chat)}><RemoveIcon /></IconAction>
              </span>
            </div>
          ))}
        </div>
        <button
          type="button"
          aria-pressed={archived}
          onClick={() => setArchived((value) => !value)}
          className="mt-1 flex h-7 w-full items-center rounded-[10px] px-2 text-left text-meta text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground"
        >
          {archived ? t("goraAgents.chat.backToActive") : t("goraAgents.page.showArchivedChats")}
        </button>
      </PopoverContent>
    </Popover>
  )
}
