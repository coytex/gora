import { useEffect, useRef, useState } from "react"
import { toast } from "sonner"
import { cn } from "../../lib/utils"
import { Loader2 } from "../../icons/gora"
import { IconAction } from "../../components/ui/icon-action"
import { Button } from "../../components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "../../components/ui/dropdown-menu"
import { confirmDialog, promptDialog } from "../../components/ui/confirm-dialog"
import { useIntlLocale, useT } from "../../lib/i18n"
import { trpc, trpcClient } from "../../lib/trpc"
import { agentIconComponent } from "../gora-agents/agent-glyph"
import { documentChatSessions } from "./document-chat-session"
import { SpacesIcon } from "./spaces-icons"

export type ChatListState = "active" | "archived" | "trash"
const PAGE = 50

/** The icon of a chat in a list: the answering agent's own, or the assistant's mark. */
export function ChatAgentIcon({ agentId, className = "size-4" }: { agentId?: string | null; className?: string }) {
  const agents = trpc.goraAgents.list.useQuery({ includeArchived: true }, { staleTime: 60_000 })
  const agent = agentId ? agents.data?.find(item => item.id === agentId) : undefined
  const Icon = agent ? agentIconComponent(agent.icon) : SpacesIcon.assistant
  return <Icon className={cn(className, "shrink-0 text-muted-foreground")} aria-hidden="true" />
}


type ChatRef = { id: string; spaceId: string | null }
/** Archive, trash, restore, rename and permanent delete of one chat: the same code for the list and for the dock header. */
export function useChatActions(onDone?: (action: "archived" | "trash" | "active" | "deleted", chat: ChatRef) => void) {
  const t = useT()
  const utils = trpc.useUtils()
  const profile = trpc.diary.draftScope.useQuery(undefined, { staleTime: 30000 })
  const locked = useRef(false)
  const act = async (run: () => Promise<unknown>) => {
    if (locked.current) return
    locked.current = true
    try { await run(); await utils.documentChat.invalidate() }
    catch (error) { toast.error(error instanceof Error ? error.message : String(error)) }
    finally { locked.current = false }
  }
  const move = (item: ChatRef, to: ChatListState) => void act(async () => {
    const input = { chatId: item.id, spaceId: item.spaceId ?? "" }
    if (profile.data) await documentChatSessions.cancelChat(profile.data, item.id)
    if (to === "trash") await trpcClient.documentChat.trash.mutate(input)
    else if (to === "archived") await trpcClient.documentChat.archive.mutate(input)
    else await trpcClient.documentChat.restore.mutate(input)
    onDone?.(to, item)
    if (to === "active") return
    toast(to === "trash" ? t("notesEditor.dock.toastTrash") : t("notesEditor.dock.toastArchive"), {
      action: { label: t("notesEditor.dock.undo"), onClick: () => void act(async () => { await trpcClient.documentChat.restore.mutate(input) }) },
    })
  })
  const rename = async (item: ChatRef & { name: string | null }) => {
    const name = (await promptDialog({ title: t("notesEditor.chat.chatName"), defaultValue: item.name ?? "", confirmText: t("common.save") }))?.trim()
    if (name && name !== item.name) void act(() => trpcClient.documentChat.rename.mutate({ chatId: item.id, spaceId: item.spaceId ?? "", name }))
  }
  const deleteForever = async (item: ChatRef) => {
    const ok = await confirmDialog({ title: t("notesEditor.dock.deleteForeverQuestion"), description: t("notesEditor.dock.deleteForeverBody"), confirmText: t("notesEditor.dock.deleteConfirm"), destructive: true })
    if (ok) void act(async () => { await trpcClient.documentChat.deleteForever.mutate({ chatId: item.id, spaceId: item.spaceId ?? "" }); onDone?.("deleted", item) })
  }
  return { move, rename, deleteForever }
}

/**
 * The one list of a space's chats: the dock shows it in place of the conversation, the space page shows it full width.
 * Active, archive and trash; search over titles and messages on the server; permanent delete only from the trash.
 */
export function SpaceChatList({ spaceId, selectedId, onOpen, autoFocusSearch }: {
  /** Undefined = the chats of every space («Обзор»). */
  spaceId?: string
  selectedId?: string | null
  onOpen: (chat: { id: string; spaceId: string | null }) => void
  autoFocusSearch?: boolean
}) {
  const t = useT()
  const locale = useIntlLocale()
  const utils = trpc.useUtils()
  const [state, setState] = useState<ChatListState>("active")
  const [search, setSearch] = useState(""), [query, setQuery] = useState(""), [limit, setLimit] = useState(PAGE)
  const spaces = trpc.diary.spacesList.useQuery(undefined, { enabled: !spaceId, staleTime: 30000 })
  useEffect(() => { const timer = setTimeout(() => { setQuery(search); setLimit(PAGE) }, 250); return () => clearTimeout(timer) }, [search])
  const chats = trpc.documentChat.list.useQuery({ spaceId, state, search: query || undefined, limit })
  const items = chats.data ?? []
  const anyRunning = items.some(item => item.running)
  // A turn in progress changes the row (its spinner, its title): look again while one runs.
  useEffect(() => {
    if (!anyRunning) return
    const timer = setInterval(() => void utils.documentChat.list.invalidate(), 4000)
    return () => clearInterval(timer)
  }, [anyRunning, utils])

  const { move, rename, deleteForever } = useChatActions()
  const tabs: Array<{ id: ChatListState; label: string; Icon: typeof SpacesIcon.chatList }> = [
    { id: "active", label: t("notesEditor.dock.tabChats"), Icon: SpacesIcon.chatList },
    { id: "archived", label: t("notesEditor.dock.tabArchive"), Icon: SpacesIcon.archive },
    { id: "trash", label: t("notesEditor.dock.tabTrash"), Icon: SpacesIcon.trash },
  ]
  const emptyText = query ? t("notesEditor.dock.emptySearch") : state === "trash" ? t("notesEditor.dock.emptyTrash") : state === "archived" ? t("notesEditor.dock.emptyArchive") : t("notesEditor.dock.emptyChats")
  return <div className="diary-chat-list-view">
    <div className="diary-chat-search">
      <SpacesIcon.search className="size-4 shrink-0" aria-hidden="true" />
      <input autoFocus={autoFocusSearch} aria-label={t("notesEditor.chat.searchLabel")} placeholder={t("notesEditor.dock.searchPlaceholder")} value={search} onChange={event => setSearch(event.target.value)} />
      {search && <IconAction label={t("notesEditor.chat.clearSearch")} size="sm" onClick={() => setSearch("")}><SpacesIcon.close /></IconAction>}
    </div>
    <div className="diary-chat-filters" role="tablist" aria-label={t("notesEditor.chat.stateLabel")}>
      {tabs.map(({ id, label, Icon }) => <button key={id} type="button" role="tab" aria-selected={state === id} aria-label={label} title={label} onClick={() => { setState(id); setLimit(PAGE) }}>
        <Icon className="size-4" aria-hidden="true" />{state === id && <span>{label}</span>}
      </button>)}
    </div>
    <div className="diary-chat-list" aria-label={t("notesEditor.chat.listLabel")} aria-busy={chats.isFetching}>
      {chats.isLoading ? <div role="status" className="px-3 py-4 text-meta text-muted-foreground">{t("notesEditor.chat.loadingList")}</div>
        : chats.isError ? <div className="px-3 py-4 text-meta text-muted-foreground"><p role="alert">{t("notesEditor.chat.loadListFailed")}</p><Button variant="ghost" size="sm" className="mt-1" onClick={() => void chats.refetch()}>{t("common.retry")}</Button></div>
        : items.map(item => {
          const date = new Date(item.updatedAt ?? item.createdAt ?? Date.now()).toLocaleDateString(locale, { day: "numeric", month: "short" })
          const title = item.name || t("notesEditor.chat.newChat")
          const space = !spaceId ? spaces.data?.find(entry => entry.id === item.spaceId)?.name : undefined
          return <div className={cn("diary-chat-row", selectedId === item.id && "is-selected")} key={item.id}>
            <button type="button" className="diary-chat-open" aria-current={selectedId === item.id ? true : undefined} title={space ? `${space} · ${title}` : title} onClick={() => onOpen({ id: item.id, spaceId: item.spaceId })}>
              <ChatAgentIcon agentId={item.agentId} />
              <span className="diary-chat-row-title">{title}</span>
              {space && <span className="diary-chat-row-space">{space}</span>}
              {item.running ? <Loader2 className="size-3 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none" aria-label={t("notesEditor.chat.aiWorking")} /> : <span className="diary-chat-row-meta">{date}</span>}
            </button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild><IconAction bare label={t("notesEditor.dock.actions")} className="diary-chat-row-menu"><SpacesIcon.menu className="size-4" /></IconAction></DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {state !== "trash" && <DropdownMenuItem onSelect={() => void rename(item)}><SpacesIcon.rename className="size-4" />{t("notesEditor.chat.rename")}</DropdownMenuItem>}
                {state === "active" && <DropdownMenuItem onSelect={() => move(item, "archived")}><SpacesIcon.archive className="size-4" />{t("notesEditor.dock.archive")}</DropdownMenuItem>}
                {state !== "active" && <DropdownMenuItem onSelect={() => move(item, "active")}><SpacesIcon.restore className="size-4" />{state === "trash" ? t("notesEditor.dock.restoreFromTrash") : t("notesEditor.dock.restoreFromArchive")}</DropdownMenuItem>}
                {state !== "trash" && <><DropdownMenuSeparator /><DropdownMenuItem className="text-destructive" onSelect={() => move(item, "trash")}><SpacesIcon.trash className="size-4" />{t("notesEditor.dock.toTrash")}</DropdownMenuItem></>}
                {state === "trash" && <><DropdownMenuSeparator /><DropdownMenuItem className="text-destructive" onSelect={() => void deleteForever(item)}><SpacesIcon.deleteForever className="size-4" />{t("notesEditor.dock.deleteForever")}</DropdownMenuItem></>}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        })}
      {!chats.isLoading && !chats.isError && !items.length && <p className="diary-chat-empty-text">{emptyText}</p>}
      {items.length >= limit && <Button variant="ghost" size="sm" className="mx-1 mt-1 justify-start text-muted-foreground" onClick={() => setLimit(value => value + PAGE)}>{t("notesEditor.dock.showMore")}</Button>}
    </div>
  </div>
}
