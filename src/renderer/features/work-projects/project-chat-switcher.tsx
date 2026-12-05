/**
 * The chat title of a project chat is a switcher: «<Проект> / <Название чата> ⌄» (the main chat reads «<Проект> ⌄»). A click drops a short list of the
 * project's chats (waiting ones first) with a search, «Новый чат» and «Настройки проекта» (the quick panel); nothing takes a column. The sidebar's «Ещё N»
 * opens the same list through `chatSwitcherOpenAtom`.
 */
import { readableChatName } from "../../../shared/mention-title"
import { useAtom, useSetAtom } from "jotai"
import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react"
import { ChevronDown, Pencil, Plus, Search, Settings2 } from "../../icons/gora"
import { AgentsRenameSubChatDialog } from "../agents/components/agents-rename-subchat-dialog"
import { Popover, PopoverContent, PopoverTrigger } from "../../components/ui/popover"
import { cn } from "../../lib/utils"
import { useT } from "../../lib/i18n"
import { chatSwitcherOpenAtom } from "../layout/sidebar-atoms"
import { projectQuickSettingsAtom } from "./project-quick-settings-state"
import { useProjectNavigation } from "./use-project-navigation"
import { useWorkProjectsData } from "./use-work-projects-data"
import { formatAgo, switcherChats } from "./work-projects-model"
import { StateLabel } from "./state-label"

export interface ProjectChatSwitcherProps {
  /** The open chat. */
  chatId: string
  project: { id: string; name: string; path?: string }
  /** The open chat is the project's main chat: the title is the project's name alone. */
  main?: boolean
  /** The open chat's title; empty reads as «Новый чат». */
  title: string
  /** Rename the open chat (the header's own rename: the title and the lists follow); absent for a chat that keeps its name. */
  onRename?: (name: string) => Promise<void>
}

export function ProjectChatSwitcher({ chatId, project, main = false, title, onRename }: ProjectChatSwitcherProps) {
  const t = useT()
  const [open, setOpen] = useAtom(chatSwitcherOpenAtom)
  const openQuickSettings = useSetAtom(projectQuickSettingsAtom)
  const [renaming, setRenaming] = useState(false)
  const [savingName, setSavingName] = useState(false)
  const saveName = async (name: string) => {
    if (!onRename) return
    setSavingName(true)
    try {
      await onRename(name)
      setRenaming(false)
    } finally {
      setSavingName(false)
    }
  }
  const [query, setQuery] = useState("")
  const [active, setActive] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const { projects } = useWorkProjectsData()
  const { openChat, newChatIn } = useProjectNavigation()
  const untitled = t("macDock.chatRow.newChat")
  const wp = projects.find((item) => item.project.id === project.id)
  const chats = useMemo(() => switcherChats(wp?.chats ?? [], query, untitled), [wp, query, untitled])

  // Each opening starts clean, on the current chat
  useEffect(() => {
    if (!open) return
    setQuery("")
  }, [open])
  useEffect(() => {
    const current = chats.findIndex((chat) => chat.id === chatId)
    setActive(query ? 0 : Math.max(current, 0))
    // the list is re-pointed when the search or the opening changes, not on every data refresh
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, open])

  const close = () => setOpen(false)
  const pick = (id: string) => {
    close()
    if (id !== chatId) void openChat(id)
  }
  const onKeyDown = (event: ReactKeyboardEvent) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault()
      if (chats.length === 0) return
      setActive((index) => (index + (event.key === "ArrowDown" ? 1 : -1) + chats.length) % chats.length)
    } else if (event.key === "Enter" && event.target === inputRef.current) {
      event.preventDefault()
      const chat = chats[active]
      if (chat) pick(chat.id)
    }
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-haspopup="dialog"
          aria-expanded={open}
          title={t("macDock.chatSwitcher.title", { name: project.name })}
          // a double click on the title renames the chat, as the title used to
          onDoubleClick={onRename ? (event) => { event.preventDefault(); close(); setRenaming(true) } : undefined}
          className="inline-flex h-8 min-w-0 max-w-full items-center gap-1.5 rounded-[10px] px-2.5 text-lead transition-colors duration-150 hover:bg-foreground/5 aria-expanded:bg-foreground/5"
        >
          {main ? (
            <span className="min-w-0 truncate font-semibold text-foreground">{project.name}</span>
          ) : (
            <>
              <span className="shrink-0 font-medium text-muted-foreground">{project.name}</span>
              <span aria-hidden className="shrink-0 text-muted-foreground/60">/</span>
              <span className="min-w-0 truncate font-semibold text-foreground">{title || untitled}</span>
            </>
          )}
          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        sideOffset={6}
        forceDark={false}
        aria-label={t("macDock.chatSwitcher.title", { name: project.name })}
        onOpenAutoFocus={(event) => { event.preventDefault(); inputRef.current?.focus() }}
        onKeyDown={onKeyDown}
        className="flex w-[360px] flex-col gap-0.5 rounded-[16px] border-0 bg-secondary p-1.5 py-1.5 text-foreground shadow-none"
      >
        <label className="relative mb-1 block">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <input
            ref={inputRef}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t("macDock.chatSwitcher.searchPlaceholder", { name: project.name })}
            aria-label={t("macDock.chatSwitcher.searchAria")}
            className="h-8 w-full rounded-[10px] bg-foreground/5 pl-8 pr-2 text-caption text-foreground outline-none placeholder:text-muted-foreground"
          />
        </label>
        <div role="listbox" aria-label={t("macDock.chatSwitcher.title", { name: project.name })} className="flex max-h-[320px] flex-col gap-0.5 overflow-y-auto">
          {chats.length === 0 && <p className="px-2 py-1.5 text-caption text-muted-foreground">{t("macDock.workProjects.noMatches")}</p>}
          {chats.map((chat, index) => (
            <button
              key={chat.id}
              type="button"
              role="option"
              aria-selected={chat.id === chatId}
              data-chat-id={chat.id}
              onClick={() => pick(chat.id)}
              onMouseEnter={() => setActive(index)}
              className={cn(
                "flex h-8 w-full items-center gap-2.5 rounded-[10px] px-2 text-left text-caption transition-colors duration-150",
                chat.id === chatId ? "bg-foreground/[.09] text-foreground" : index === active ? "bg-foreground/5 text-foreground" : "text-ink-secondary",
              )}
            >
              <span className="min-w-0 flex-1 truncate">{readableChatName(chat.name) || untitled}</span>
              <StateLabel state={chat.state} />
              <span className="shrink-0 whitespace-nowrap text-meta tabular-nums text-muted-foreground">{formatAgo(chat.updatedAt, t)}</span>
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={() => { close(); newChatIn({ id: project.id, name: project.name, path: wp?.project.path ?? project.path ?? "" }) }}
          className="mt-1 flex h-8 w-full items-center gap-2 rounded-[10px] px-2 text-left text-caption text-ink-secondary transition-colors duration-150 hover:bg-foreground/5 hover:text-foreground"
        >
          <Plus className="h-4 w-4" />{t("macDock.chatSwitcher.newChat")}
        </button>
        {onRename ? (
          <button
            type="button"
            onClick={() => { close(); setRenaming(true) }}
            className="flex h-8 w-full items-center gap-2 rounded-[10px] px-2 text-left text-caption text-ink-secondary transition-colors duration-150 hover:bg-foreground/5 hover:text-foreground"
          >
            <Pencil className="h-4 w-4" />{t("macDock.chatSwitcher.rename")}
          </button>
        ) : null}
        {/* The project's most used settings («Структура бэкенда» among them), in place */}
        <button
          type="button"
          data-project-settings=""
          onClick={() => { close(); openQuickSettings(project.id) }}
          className="flex h-8 w-full items-center gap-2 rounded-[10px] px-2 text-left text-caption text-ink-secondary transition-colors duration-150 hover:bg-foreground/5 hover:text-foreground"
        >
          <Settings2 className="h-4 w-4" />{t("shell.mainSidebar.projectSettings")}
        </button>
      </PopoverContent>
      {onRename ? <AgentsRenameSubChatDialog isOpen={renaming} onClose={() => setRenaming(false)} onSave={saveName} currentName={title} isLoading={savingName} /> : null}
    </Popover>
  )
}
