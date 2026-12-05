import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { atom, useAtom } from "jotai"
import { toast } from "sonner"
import { trpc } from "../../lib/trpc"
import { useT } from "../../lib/i18n"
import { cn } from "../../lib/utils"
import { Button } from "../../components/ui/button"
import { IconAction } from "../../components/ui/icon-action"
import { confirmDialog } from "../../components/ui/confirm-dialog"
import { useListKeyboardNav } from "../../components/dialogs/settings-tabs/use-list-keyboard-nav"
import { CollectionDetail, CollectionEmpty, CollectionGroup, CollectionItem, CollectionList, CollectionListEmpty, SettingsCollectionFrame } from "../settings/settings-collection"
import { agentsViewAtom } from "../agents/atoms"
import { UnfoldSidebarButton } from "../sidebar/unfold-sidebar-button"
import type { GoraAgentView } from "../../../shared/gora-agents"
import { firstSentence } from "./agent-text"
import { AgentGlyph } from "./agent-glyph"
import { AgentEditor } from "./agent-editor"
import { AgentChatPane } from "./agent-chat-pane"
import { AGENTS_ICONS } from "./agents-icons"
import { useAgentActions } from "./use-agent-actions"
import { useUnsavedChoice } from "./use-unsaved-choice"
import "../settings/settings.css"

const listWidthAtom = atom(260)

type EditorGuard = { dirty: () => boolean; save: () => Promise<boolean>; discard: () => void }

/**
 * «Агенты»: the owner's system agents. Left: the list (260 px). Right: the selected agent's conversation, or its editor
 * after the gear. A conversation opens here, never in Code.
 */
export function GoraAgentsPage() {
  const t = useT()
  const utils = trpc.useUtils()
  const [view, setView] = useAtom(agentsViewAtom)
  const { newConversation } = useAgentActions()
  const [showArchived, setShowArchived] = useState(false)
  const list = trpc.goraAgents.list.useQuery({ includeArchived: showArchived })
  const agents = useMemo(() => list.data ?? [], [list.data])
  const creating = view.pane === "new"
  const selected: GoraAgentView | undefined = creating ? undefined : agents.find((agent) => agent.id === view.agentId) ?? agents[0]
  const pane = selected && view.pane === "edit" ? "edit" : "chat"
  const [searching, setSearching] = useState(false)
  const [query, setQuery] = useState("")
  const searchRef = useRef<HTMLInputElement>(null)
  const guardRef = useRef<EditorGuard | null>(null)
  const registerGuard = useCallback((guard: EditorGuard | null) => { guardRef.current = guard }, [])
  const unsaved = useUnsavedChoice()

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase()
    if (!needle) return agents
    return agents.filter((agent) => `${agent.name} ${agent.slug} ${agent.description}`.toLowerCase().includes(needle))
  }, [agents, query])
  const systemAgents = filtered.filter((agent) => agent.kind === "system")
  const ownAgents = filtered.filter((agent) => agent.kind !== "system")

  /** Runs `action` unless the open editor has unsaved changes the owner wants to keep (then it asks; «Сохранить» saves first). */
  const guarded = useCallback(async (action: () => void) => {
    const guard = guardRef.current
    if (guard?.dirty()) {
      const choice = await unsaved.ask()
      if (choice === "cancel") return
      if (choice === "save") { if (!(await guard.save())) return } else guard.discard()
    }
    action()
  }, [unsaved])

  const select = (id: string, next: "chat" | "edit" = "chat") => void guarded(() => setView((current) => ({ ...current, agentId: id, pane: next })))
  const { containerRef: listRef, onKeyDown: listKeyDown } = useListKeyboardNav({
    items: filtered.map((agent) => agent.id),
    selectedItem: selected?.id ?? null,
    onSelect: (id) => select(id),
  })

  const refresh = () => { void utils.goraAgents.invalidate() }
  const fail = (error: { message: string }) => toast.error(error.message)
  const archive = trpc.goraAgents.archive.useMutation({ onSuccess: refresh, onError: fail })
  const duplicate = trpc.goraAgents.duplicate.useMutation({ onSuccess: (agent) => { refresh(); setView((current) => ({ ...current, agentId: agent.id, pane: "edit" })) }, onError: fail })

  const remove = async (agent: GoraAgentView) => {
    const ok = await confirmDialog({
      title: t("goraAgents.page.archiveTitle", { name: agent.name }),
      description: t("goraAgents.page.archiveDescription"),
      confirmText: t("goraAgents.page.archive"),
      destructive: true,
    })
    if (ok) archive.mutate({ id: agent.id })
  }

  useEffect(() => { if (searching) searchRef.current?.focus() }, [searching])
  const { search: SearchIcon, newAgent: NewAgentIcon, showRemoved: ShowRemovedIcon, settings: SettingsIcon, newChat: NewChatIcon, retry: RetryIcon, restore: RestoreIcon } = AGENTS_ICONS

  const row = (agent: GoraAgentView) => {
    const open = () => select(agent.id)
    return (
      <CollectionItem
        key={agent.id}
        id={agent.id}
        interactive={false}
        role="button"
        tabIndex={0}
        selected={!creating && selected?.id === agent.id}
        muted={agent.archived}
        onClick={open}
        onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); open() } }}
        className={cn("group h-11 cursor-pointer py-0", agent.archived && "opacity-55")}
        leading={<AgentGlyph icon={agent.icon} color={agent.color} />}
        title={agent.name}
        subtitle={firstSentence(agent.description) || undefined}
        trailing={<span className="flex items-center" onClick={(event) => event.stopPropagation()}>
          {agent.archived ? <>
            <span className="text-meta text-muted-foreground group-hover:hidden">{t("goraAgents.page.removed")}</span>
            <span className="hidden group-hover:inline-flex"><IconAction size="sm" label={t("goraAgents.page.restore")} onClick={() => archive.mutate({ id: agent.id, archived: false })}><RestoreIcon /></IconAction></span>
          </> : <span className="hidden items-center group-hover:inline-flex group-focus-within:inline-flex">
            <IconAction size="sm" label={t("goraAgents.page.configure")} onClick={() => select(agent.id, "edit")}><SettingsIcon /></IconAction>
            <IconAction size="sm" label={t("goraAgents.page.newChat")} onClick={() => void guarded(() => void newConversation(agent.id))}><NewChatIcon /></IconAction>
          </span>}
        </span>}
      />
    )
  }

  const header = (
    <div className="flex h-9 w-full items-center gap-1" data-testid="agents-list-header">
      <UnfoldSidebarButton />
      {searching ? (
        <label className="settings-collection-search !h-7 flex-1">
          <SearchIcon aria-hidden="true" />
          <input ref={searchRef} type="text" value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t("goraAgents.page.search")} aria-label={t("goraAgents.page.search")}
            onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); setQuery(""); setSearching(false) } else listKeyDown(event) }} />
        </label>
      ) : <h2 className="min-w-0 flex-1 truncate pl-1 text-[13px] font-medium text-foreground">{t("goraAgents.page.title")}</h2>}
      {!searching && <IconAction label={t("goraAgents.page.search")} onClick={() => setSearching(true)}><SearchIcon /></IconAction>}
      <IconAction label={t("goraAgents.page.create")} onClick={() => void guarded(() => setView((current) => ({ ...current, pane: "new" })))}><NewAgentIcon /></IconAction>
      <IconAction label={t("goraAgents.page.showArchived")} pressed={showArchived} onClick={() => setShowArchived((value) => !value)}><ShowRemovedIcon /></IconAction>
    </div>
  )

  const hasDetail = creating || Boolean(selected)
  const selectionKey = creating ? "new" : selected ? `${selected.id}:${pane}` : null

  return (
    // the collection styles are scoped under .gora-settings: without it the list and the editor stack unstyled
    <div className="gora-settings" data-testid="gora-agents-page">
      <SettingsCollectionFrame selected={hasDetail} selectionKey={selectionKey} list={
        <CollectionList widthAtom={listWidthAtom} actions={header} listRef={listRef} onKeyDown={listKeyDown}>
          {list.isError ? (
            <div className="flex items-center gap-1 px-2 py-1.5 text-[13px] text-muted-foreground" role="alert">
              <span className="flex-1">{t("goraAgents.page.loadFailed")}</span>
              <IconAction label={t("common.retry")} onClick={() => void list.refetch()}><RetryIcon /></IconAction>
            </div>
          ) : filtered.length === 0 && !list.isLoading ? (
            <CollectionListEmpty>{query.trim() ? t("goraAgents.page.nothingFound") : t("goraAgents.page.empty")}</CollectionListEmpty>
          ) : <>
            {systemAgents.length > 0 && <CollectionGroup title={t("goraAgents.page.groupSystem")} className="[&>.settings-collection-group-title]:text-[11px]">{systemAgents.map(row)}</CollectionGroup>}
            {(ownAgents.length > 0 || !query.trim()) && (
              <CollectionGroup title={t("goraAgents.page.groupUser")} className="[&>.settings-collection-group-title]:text-[11px]">
                {ownAgents.length > 0 ? ownAgents.map(row) : (
                  <div className="flex items-center justify-between gap-2 px-2 py-1 text-[12px] text-muted-foreground">
                    <span>{t("goraAgents.page.noOwn")}</span>
                    <Button variant="ghost" size="sm" className="h-6 px-2 text-[12px]" onClick={() => setView((current) => ({ ...current, pane: "new" }))}>{t("goraAgents.page.createShort")}</Button>
                  </div>
                )}
              </CollectionGroup>
            )}
          </>}
        </CollectionList>
      }>
        {creating && (
          <AgentEditor
            key="new"
            agent={null}
            takenSlugs={agents.map((agent) => agent.slug)}
            registerGuard={registerGuard}
            onBack={() => void guarded(() => setView((current) => ({ ...current, pane: "chat" })))}
            onSaved={(agent) => { refresh(); setView((current) => ({ ...current, agentId: agent.id, pane: "chat" })) }}
          />
        )}
        {!creating && selected && pane === "edit" && (
          <AgentEditor
            key={selected.id}
            agent={selected}
            takenSlugs={agents.filter((agent) => agent.id !== selected.id).map((agent) => agent.slug)}
            registerGuard={registerGuard}
            onBack={() => void guarded(() => setView((current) => ({ ...current, pane: "chat" })))}
            onSaved={refresh}
            onDuplicate={() => duplicate.mutate({ id: selected.id })}
            onToggleArchived={() => (selected.archived ? archive.mutate({ id: selected.id, archived: false }) : void remove(selected))}
          />
        )}
        {!creating && selected && pane === "chat" && (
          <div className="flex h-full min-h-0 flex-col">
            {selected.archived && (
              <div className="flex h-8 shrink-0 items-center justify-center gap-2 bg-fill-1 text-meta text-muted-foreground" role="status">
                {t("goraAgents.chat.removed")}
                <button type="button" className="text-foreground underline-offset-2 hover:underline" onClick={() => archive.mutate({ id: selected.id, archived: false })}>{t("goraAgents.page.restore")}</button>
              </div>
            )}
            <div className="min-h-0 flex-1"><AgentChatPane key={selected.id} agent={selected} /></div>
          </div>
        )}
        {!creating && !selected && (
          <CollectionDetail>
            <CollectionEmpty title={t("goraAgents.page.empty")} description={t("goraAgents.page.select")}>
              <Button variant="outline" size="sm" onClick={() => setView((current) => ({ ...current, pane: "new" }))}>{t("goraAgents.page.create")}</Button>
            </CollectionEmpty>
          </CollectionDetail>
        )}
      </SettingsCollectionFrame>
      {unsaved.dialog}
    </div>
  )
}
