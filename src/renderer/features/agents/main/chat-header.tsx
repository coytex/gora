import { useT } from "../../../lib/i18n"
import { useCallback } from "react"
import { toast } from "sonner"
import { IconAction } from "../../../components/ui/icon-action"
import { UnarchiveIcon } from "../../../components/ui/icons"
import { trpc } from "../../../lib/trpc"
import type { NarrowSide } from "../../dock/dock-model"
import { useChatMeta } from "../lib/chat-meta"
import { ProjectIcon } from "../../../components/ui/project-icon"
import { useRenameSubChat, useSubChatMeta } from "../lib/sub-chat-state"
import { useAgentSubChatStore } from "../stores/sub-chat-store"
import { AgentsHeaderControls } from "../ui/agents-header-controls"
import { ClearChatMenu } from "../ui/clear-chat-menu"
import { TelegramMirrorToggle } from "../ui/telegram-mirror-toggle"
import { ChatTitleEditor } from "../ui/chat-title-editor"
import { SubChatSelector, useHasSubChatTabs } from "../ui/sub-chat-selector"
import { ProjectChatSwitcher } from "../../work-projects/project-chat-switcher"
import { readableChatName } from "../../../../shared/mention-title"
import { AgentGlyph } from "../../gora-agents/agent-glyph"
import { AgentConversationSwitcher } from "../../gora-agents/agent-conversation-switcher"
import { AGENTS_ICONS } from "../../gora-agents/agents-icons"
import { useAgentActions } from "../../gora-agents/use-agent-actions"
import { DockHeaderGroup, NarrowSideSwitch, type DockHeaderGroupProps } from "./dock-header-group"

export { DockHeaderGroup, NarrowSideSwitch, runningTasksLabel, type DockHeaderGroupProps } from "./dock-header-group"

export interface ChatHeaderProps {
  /** Hub / embedded views render no header at all. */
  hidden: boolean
  /** A conversation with a system agent inside «Агенты»: the agent's own row, no tabs and no IDE controls. */
  agentMode?: boolean
  subChatsSidebarMode: "tabs" | "sidebar"
  isSidebarOpen: boolean
  onToggleSidebar: () => void
  hasUnseenChanges: boolean
  chatId: string
  /** The permanent dock group on the right (rule 13) */
  dock: DockHeaderGroupProps
  /** Level C: «Чат | Панель» */
  narrow?: { side: NarrowSide; onSide: (side: NarrowSide) => void } | null
  isArchived: boolean
  onRestoreWorkspace: () => void
  isRestoring: boolean
}

/**
 * The chat header: one 40px row with a hairline under it. Left: the sidebar
 * button and the title (a project's main chat reads «Project»,
 * any other chat shows its editable name; with several open tabs the tab strip
 * replaces the title). Right: the dock group: the background-tasks pill, the diff, the panel toggle.
 */
export function ChatHeader(props: ChatHeaderProps) {
  if (props.hidden) return null
  if (props.agentMode) return <AgentHeaderRow chatId={props.chatId} />
  return <ChatHeaderRow {...props} />
}

function ChatHeaderRow({
  subChatsSidebarMode,
  isSidebarOpen,
  onToggleSidebar,
  hasUnseenChanges,
  chatId,
  dock,
  narrow,
  isArchived,
  onRestoreWorkspace,
  isRestoring,
}: ChatHeaderProps) {
  const t = useT()
  const showTabs = useHasSubChatTabs()
  const activeSubChatId = useAgentSubChatStore((state) => state.activeSubChatId)
  return (
    <div data-chat-header="" className="gora-drag-region flex h-10 shrink-0 items-center gap-2 border-b border-hairline pl-5 pr-2">
      <AgentsHeaderControls
        isSidebarOpen={isSidebarOpen}
        onToggleSidebar={onToggleSidebar}
        hasUnseenChanges={hasUnseenChanges}
      />
      {!showTabs && <ChatHeaderTitle chatId={chatId} />}
      <div data-no-drag="" className="flex min-w-0 items-center empty:hidden">
        <SubChatSelector chatId={chatId} />
      </div>
      {narrow && <NarrowSideSwitch side={narrow.side} onSide={narrow.onSide} />}
      {!isArchived && <TelegramMirrorToggle chatId={chatId} />}
      {!isArchived && <div data-no-drag="" className="flex shrink-0 items-center"><ClearChatMenu subChatId={activeSubChatId} /></div>}
      <DockHeaderGroup {...dock} />
      {/* Restore Button - shows when viewing archived workspace (desktop only) */}
      {isArchived && (
        <IconAction
          label={t("chat.header.restore")}
          shortcut="⇧⌘E"
          onClick={onRestoreWorkspace}
          disabled={isRestoring}
          className="rounded-md"
        >
          <UnarchiveIcon className="h-4 w-4" />
        </IconAction>
      )}
    </div>
  )
}

/** The header of an agent's conversation in «Агенты»: one 40 px row with a hairline, only the agent's own title and actions. */
function AgentHeaderRow({ chatId }: { chatId: string }) {
  const activeSubChatId = useAgentSubChatStore((state) => state.activeSubChatId)
  return (
    <div data-chat-header="" className="gora-drag-region flex h-10 shrink-0 items-center gap-2 border-b border-hairline pl-4 pr-2">
      <ChatHeaderTitle chatId={chatId} />
      <TelegramMirrorToggle chatId={chatId} />
      <div data-no-drag="" className="flex shrink-0 items-center"><ClearChatMenu subChatId={activeSubChatId} /></div>
    </div>
  )
}

/**
 * A project's main chat is titled after its project alone («rt»), not
 * after its first message. Every other chat shows its own name, editable by
 * click. The repo and branch are in «Сведения»; here they are only a tooltip.
 */
function ChatHeaderTitle({ chatId }: { chatId: string }) {
  const t = useT()
  const activeSubChatId = useAgentSubChatStore((state) => state.activeSubChatId)
  const subChatName = readableChatName(useSubChatMeta(chatId, activeSubChatId ?? "")?.name)
  const { rename } = useRenameSubChat(chatId)
  const renameChat = trpc.chats.rename.useMutation()
  const utils = trpc.useUtils()
  const role = trpc.projectOrchestrator.chatRole.useQuery({ chatId }, { staleTime: 60_000 })
  const chat = useChatMeta(chatId)
  const isProjectMainChat = role.data === "orchestrator"
  const projectName = chat.data?.project?.name
  const branch = chat.data?.branch

  const handleRename = useCallback(
    async (newName: string) => {
      if (!activeSubChatId) return
      try {
        await rename(activeSubChatId, newName)
        // a project chat is one row in the lists: it takes the same name
        if (chat.data?.project) {
          await renameChat.mutateAsync({ id: chatId, name: newName })
          void utils.chats.list.invalidate()
        }
      } catch (error) {
        if ((error as { data?: { code?: string } })?.data?.code === "NOT_FOUND") {
          toast.error(t("chat.header.sendFirst"))
        } else {
          toast.error(t("chat.header.renameFailed"))
        }
      }
    },
    [activeSubChatId, rename, chat.data?.project, renameChat, chatId, utils],
  )

  // A conversation with a system agent: the agent's icon and name and the conversation switcher.
  const agentId = chat.data?.kind === "agent" ? chat.data.agentId ?? null : null

  return (
    <div className="flex min-w-[120px] flex-1 items-center" title={branch ? t("chat.header.branch", { name: branch }) : undefined}>
      {agentId ? (
        <AgentChatTitle
          agentId={agentId}
          chatId={chatId}
          title={subChatName === "New Chat" ? "" : subChatName}
          onRename={async (name) => {
            await handleRename(name)
            // The agent's page lists its chats by the chat's name.
            await renameChat.mutateAsync({ id: chatId, name })
            void utils.goraAgents.listChats.invalidate()
          }}
        />
      ) : chat.data?.project ? (
        // A chat of a project: «Проект / Чат ⌄», a short list of the project's chats drops from it
        <div data-no-drag="" className="flex min-w-0 flex-1 items-center">
          <ProjectChatSwitcher
            chatId={chatId}
            project={chat.data.project}
            main={isProjectMainChat}
            title={subChatName}
            onRename={isProjectMainChat ? undefined : handleRename}
          />
        </div>
      ) : isProjectMainChat ? (
        <div className="flex min-w-0 items-baseline gap-1.5 text-body">
          {chat.data?.project && <ProjectIcon project={chat.data.project} className="h-4 w-4 shrink-0 self-center" />}
          <span className="truncate font-medium text-foreground">{projectName || t("chat.header.mainChat")}</span>
        </div>
      ) : (
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          {chat.data?.project && <ProjectIcon project={chat.data.project} className="h-4 w-4 shrink-0" />}
          {projectName && <span className="max-w-[40%] shrink-0 truncate text-body text-muted-foreground">{projectName} ·</span>}
          <div data-no-drag="" className="min-w-0 flex-1">
            <ChatTitleEditor
              name={subChatName}
              placeholder={t("chat.header.newChat")}
              onSave={handleRename}
              chatId={activeSubChatId ?? undefined}
              hasMessages={true} /* Always show the «Новый чат» placeholder when name is empty */
            />
          </div>
        </div>
      )}
    </div>
  )
}

/**
 * The header of a chat with a system agent, one row: «[icon] Архитектор / Название разговора ⌄» and, on the right, «Новый разговор»
 * and «Настроить агента». The title drops the agent's conversations; the engine is not named here (the composer shows and
 * changes it).
 */
export function AgentChatTitle({ agentId, chatId, title, onRename }: {
  agentId: string
  chatId: string
  title: string
  onRename: (name: string) => Promise<void>
}) {
  const t = useT()
  const agent = trpc.goraAgents.get.useQuery({ id: agentId }, { staleTime: 60_000 }).data
  const { newConversation, openSettings } = useAgentActions()
  const { newChat: NewChatIcon, settings: SettingsIcon } = AGENTS_ICONS
  return (
    <div className="flex min-w-0 flex-1 items-center gap-1.5" data-agent-chat-header="">
      <AgentGlyph icon={agent?.icon} color={agent?.color} size={14} />
      <span className="max-w-[40%] shrink-0 truncate text-body font-medium text-foreground">{agent?.name ?? t("goraAgents.page.title")}</span>
      <span aria-hidden="true" className="shrink-0 text-muted-foreground/60">/</span>
      <div data-no-drag="" className="flex min-w-0 items-center">
        <AgentConversationSwitcher agentId={agentId} chatId={chatId} title={title} onRenameCurrent={onRename} />
      </div>
      <div data-no-drag="" className="ml-auto flex shrink-0 items-center">
        {!agent?.archived && <IconAction label={t("goraAgents.page.newChat")} onClick={() => void newConversation(agentId)}><NewChatIcon /></IconAction>}
        <IconAction label={t("goraAgents.chat.settings")} onClick={() => openSettings(agentId)}><SettingsIcon /></IconAction>
      </div>
    </div>
  )
}
