import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react"
import { useChat } from "@ai-sdk/react"
import { motion, useReducedMotion } from "motion/react"
import type { UIMessage } from "ai"
import { ArrowDown, Loader2 } from "../../icons/gora"
import { toast } from "sonner"
import { useAtom } from "jotai"
import { appStore } from "../../lib/jotai-store"
import { cn } from "../../lib/utils"
import { translate, useT } from "../../lib/i18n"
import { cursorModelAtom, agentsSettingsDialogActiveTabAtom, agentsSettingsDialogOpenAtom } from "../../lib/atoms"
import { collectDocumentReceipts, DocumentAssistantMessage, type DocumentReceiptData } from "./document-chat-messages"
import { DocumentReceiptCard } from "./document-receipt-card"
import { DocumentReceiptGroup } from "./document-receipt-group"
import { trpc, trpcClient } from "../../lib/trpc"
import { profileStorage } from "../../lib/profile-storage"
import { Button } from "../../components/ui/button"
import { IconAction } from "../../components/ui/icon-action"
import { PromptInput, PromptInputTextarea, PromptInputActions, PromptInputContextItems } from "../../components/ui/prompt-input"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "../../components/ui/dropdown-menu"
import { AgentModelSelector, cursorModelShortLabel } from "../agents/components/agent-model-selector"
import { AgentSendButton } from "../agents/components/agent-send-button"
import { AgentUserMessageBubble } from "../agents/ui/agent-user-message-bubble"
import { ClearChatMenu } from "../agents/ui/clear-chat-menu"
import { MessageHistoryButtons, NotInContextRow } from "../agents/ui/message-history-buttons"
import { applyHistoryPatch, onChatHistoryEvent } from "../agents/lib/chat-history-client"
import { isContextExcluded } from "../../../shared/chat-context"
import { AgentFileItem } from "../agents/ui/agent-file-item"
import { ChatBackdrop, rippleChatBackdrop } from "../agents/ui/chat-backdrop"
import { isOpenAICompatibleProviderId } from "../../../shared/openai-compatible"
import { chatProviderStatus, isChatProviderId, selectableChatProviders, type ChatProviderId } from "../agents/lib/chat-provider"
import { latestOpenAICompatibleModel } from "../agents/lib/openai-compatible-model"
import { forceFreshClaudeSession } from "../agents/lib/transports/ipc-chat-transport"
import { forceFreshCodexSession } from "../agents/lib/transports/acp-chat-transport"
import { forceFreshAcpEngineSession } from "../agents/lib/transports/acp-engine-transport"
import { createTransport } from "../agents/lib/transports/create-transport"
import { subChatProviderOverridesAtom, subChatModelIdAtomFamily, subChatCodexModelIdAtomFamily, subChatCodexThinkingAtomFamily, lastSelectedAgentIdAtom, type AgentProviderId } from "../agents/atoms"
import { CODEX_MODELS } from "../agents/lib/models"
import { useClaudeModels } from "../agents/hooks/use-claude-models"
import { selectedClaudeModel } from "../agents/lib/claude-model-catalog"
import { ASSISTANT_AGENT_ID, titleFromFirstMessage, type DocumentContext } from "../../../shared/document-context"
import { documentChatSessions, readComposerDraft, writeComposerDraft, type ComposerDraft } from "./document-chat-session"
import { documentChatErrorMessage } from "./document-chat-error"
import { isTranscriptAtEnd, type DocumentChatBoundContext } from "./document-chat-view"
import { useRunResume } from "../agents/hooks/use-run-resume"
import { agentIconComponent } from "../gora-agents/agent-glyph"
import { ChatAgentIcon, SpaceChatList, useChatActions } from "./space-chat-list"
import { SpaceGlyph } from "./space-glyph"
import { SpacesIcon } from "./spaces-icons"

type ConversationState = "active" | "archived" | "trash"
type Conversation = { chatId: string; subChatId: string; name: string | null; cwd: string; messages: string; state?: ConversationState; agentId?: string | null; provider?: string | null; model?: string | null }
export type DockSpace = { id: string; name: string; icon?: string | null; color?: string | null }
export const DOCK_MIN_WIDTH = 320, DOCK_MAX_WIDTH = 560, DOCK_DEFAULT_WIDTH = 380
type Props = {
  spaceId: string; spaceName: string
  /** The space the dock is bound to, for its chip (and its default agent). */
  space?: DockSpace & { defaultAgentId?: string | null }
  /** «Обзор» has no space of its own: the dock shows which one it writes to and lets the owner change it. */
  spaces?: DockSpace[]
  onPickSpace?: (id: string) => void
  entryTitle?: string; pageAttached?: boolean; onDetachPage?: () => void
  getContext: () => Promise<DocumentContext>; close: () => void
  /** Narrow canvas: the dock takes it whole; this shows the page again without closing the dock. */
  onBack?: () => void
  width: number; full?: boolean; onWidthChange?: (width: number) => void
  onVisibleChatChange?: (chatId: string | undefined) => void
  requestedChatId?: string | null; draftRequest?: { id: string; text: string } | null; onDraftConsumed?: () => void
}
// i18n-ignore: strips the context suffix that was added to the prompt sent to the model
const PROMPT_CONTEXT_SUFFIX = /\n\nЗаписи для контекста: [\s\S]*\(entryId: [\s\S]*$/
const providerNames: Record<AgentProviderId, string> = {
  "claude-code": "Claude", codex: "Codex", cursor: "Cursor", opencode: "OpenCode", qwen: "Qwen", kimi: "Kimi CLI",
}
/** The first message of a chat that was just created by it: the new panel sends it by itself once it is ready. */
const pendingFirstMessage = new Map<string, { turnAgentId: string | null }>()

/** The dock: a column beside the page (never over it), as wide as the owner dragged it. */
export function DocumentChat(props: Props) {
  const t = useT()
  const scope = trpc.diary.draftScope.useQuery(undefined, { staleTime: 30000 })
  const reducedMotion = useReducedMotion()
  const drag = useRef<{ x: number; width: number } | null>(null)
  const clamp = (value: number) => Math.max(DOCK_MIN_WIDTH, Math.min(DOCK_MAX_WIDTH, value))
  const change = props.onWidthChange
  return <motion.aside className="diary-ai-panel" data-full={props.full ? "true" : undefined} aria-label={t("notesEditor.chat.panel")}
    initial={reducedMotion ? false : { opacity: 0 }}
    animate={{ opacity: 1 }}
    exit={{ opacity: 0 }}
    transition={{ duration: reducedMotion ? 0 : .15, ease: [.2, 0, 0, 1] }}
    style={{ width: props.full ? "100%" : props.width }}>
    {!props.full && change && <div role="separator" aria-label={t("notesEditor.dock.resize")} aria-orientation="vertical" aria-valuenow={props.width} aria-valuemin={DOCK_MIN_WIDTH} aria-valuemax={DOCK_MAX_WIDTH} tabIndex={0} className="diary-dock-resize"
      onPointerDown={e => { e.preventDefault(); drag.current = { x: e.clientX, width: props.width }; e.currentTarget.setPointerCapture(e.pointerId) }}
      onPointerMove={e => { if (drag.current) change(clamp(drag.current.width + drag.current.x - e.clientX)) }}
      onPointerUp={e => { drag.current = null; e.currentTarget.releasePointerCapture(e.pointerId) }}
      onLostPointerCapture={() => { drag.current = null }}
      onKeyDown={e => { if (e.key === "ArrowLeft" || e.key === "ArrowRight") { e.preventDefault(); change(clamp(props.width + (e.key === "ArrowLeft" ? 16 : -16))) } }} />}
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
      {scope.data ? <ScopedDocumentChat key={`${scope.data}:${props.spaceId}`} {...props} scope={scope.data} />
        : <div className="p-3 text-meta text-muted-foreground">{scope.isError ? <button onClick={() => void scope.refetch()}>{t("notesEditor.chat.openFailedRetry")}</button> : t("notesEditor.chat.opening")}</div>}
    </div>
  </motion.aside>
}

function ScopedDocumentChat(props: Props & { scope: string }) {
  const t = useT()
  const storageKey = `${props.scope}:${props.spaceId}`
  const [conversation, setConversation] = useState<Conversation | null>(null)
  // No stored choice and no request = a new chat: a composer, and no row until the first message.
  const [selectedId, setSelectedId] = useState<string | null>(() => props.requestedChatId ?? profileStorage.getItem(`diary:chat-selected:${storageKey}`))
  const selectedIdRef = useRef(selectedId); selectedIdRef.current = selectedId
  const [view, setView] = useState<"chat" | "list">("chat")
  const [busy, setBusy] = useState(false)
  const [, setBoundContext] = useState<DocumentChatBoundContext | null>(null)
  const onBusyChange = useCallback((nextBusy: boolean, context: DocumentChatBoundContext | null) => {
    setBusy(nextBusy)
    setBoundContext(previous => previous?.entryId === context?.entryId && previous?.title === context?.title ? previous : context)
  }, [])
  const [focusRequest, setFocusRequest] = useState(0)
  const utils = trpc.useUtils()
  const loaded = trpc.documentChat.get.useQuery({ chatId: selectedId ?? "", spaceId: props.spaceId }, { enabled: !!selectedId })
  const agents = trpc.goraAgents.list.useQuery(undefined, { staleTime: 60_000 })
  const select = useCallback((id: string | null) => {
    setView("chat")
    if (selectedIdRef.current === id) return
    selectedIdRef.current = id
    setConversation(null); setSelectedId(id); setBusy(false); setBoundContext(null); setFocusRequest(v => v + 1)
    if (id) profileStorage.setItem(`diary:chat-selected:${storageKey}`, id)
    else profileStorage.removeItem(`diary:chat-selected:${storageKey}`)
  }, [storageKey])
  const actions = useChatActions((action, chat) => {
    if (chat.id !== selectedIdRef.current) return
    if (action === "archived" || action === "trash" || action === "deleted") select(null)
    else void utils.documentChat.get.invalidate()
  })
  useEffect(() => { if (props.requestedChatId) select(props.requestedChatId) }, [props.requestedChatId, select])
  useEffect(() => { if (loaded.data?.chatId === selectedId) setConversation(loaded.data) }, [loaded.data, selectedId])
  // A chat that was deleted for good (or lost) from another place: back to a new one.
  useEffect(() => { if (selectedId && loaded.error && /not found/i.test(loaded.error.message)) select(null) }, [loaded.error, selectedId, select])
  useEffect(() => {
    props.onVisibleChatChange?.(selectedId ?? undefined)
    return () => props.onVisibleChatChange?.(undefined)
  }, [selectedId, props.onVisibleChatChange])
  useEffect(() => {
    const receive = (event: Event) => {
      const detail = (event as CustomEvent<{ spaceId: string; chatId: string }>).detail
      if (detail?.spaceId === props.spaceId) select(detail.chatId)
    }
    window.addEventListener("gora:open-document-chat", receive)
    return () => window.removeEventListener("gora:open-document-chat", receive)
  }, [props.spaceId, select])
  // A draft from outside («спросить ИИ о выделенном») goes to a chat that can take it: the open one, or a new one.
  useEffect(() => {
    if (props.draftRequest && loaded.data && loaded.data.state !== "active") select(null)
  }, [props.draftRequest?.id, loaded.data?.state, select])

  const spaceDefaultAgentId = props.space?.defaultAgentId ?? null
  const chatAgentId = conversation?.agentId ?? null
  const effectiveAgentId = chatAgentId === ASSISTANT_AGENT_ID ? null : chatAgentId ?? spaceDefaultAgentId
  const effectiveAgent = effectiveAgentId ? agents.data?.find(agent => agent.id === effectiveAgentId && !agent.archived) : undefined
  const HeaderIcon = effectiveAgent ? agentIconComponent(effectiveAgent.icon) : SpacesIcon.assistant
  const title = conversation?.name || t("notesEditor.chat.newChat")
  const showTitle = selectedId ? (conversation ? title : t("notesEditor.chat.opening")) : t("notesEditor.chat.newChat")
  const materialize = async (first: { text: string; provider: string | null; model: string | null; agentId: string | null; turnAgentId: string | null }) => {
    const value = await trpcClient.documentChat.create.mutate({ spaceId: props.spaceId, agentId: first.agentId, provider: first.provider, model: first.model, title: titleFromFirstMessage(first.text) || null })
    pendingFirstMessage.set(value.chatId, { turnAgentId: first.turnAgentId })
    return value
  }
  const adopt = (value: Awaited<ReturnType<typeof materialize>>, draft: ComposerDraft) => {
    try { writeComposerDraft(profileStorage, `${props.scope}:${value.chatId}`, draft) } catch { /* the draft is also held by the new panel's first send */ }
    selectedIdRef.current = value.chatId
    setConversation({ ...value, state: "active" }); setSelectedId(value.chatId); setView("chat")
    profileStorage.setItem(`diary:chat-selected:${storageKey}`, value.chatId)
    void utils.documentChat.list.invalidate()
  }
  const menuItem = conversation ? { id: conversation.chatId, spaceId: props.spaceId, name: conversation.name } : null
  const state = conversation?.state ?? "active"
  return <>
    <div className="diary-ai-inner">
      <header className="diary-chat-header">
        <HeaderIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        {menuItem ? <button type="button" className="diary-chat-title" title={t("notesEditor.dock.renameHint")} onClick={() => void actions.rename(menuItem)}>{showTitle}</button>
          : <h2 className="diary-chat-title">{showTitle}</h2>}
        {busy && <Loader2 className="size-3 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none" aria-label={t("notesEditor.chat.aiWorking")} />}
        <span className="flex-1" />
        {props.onBack && <IconAction label={t("notesEditor.dock.backToPage")} size="sm" onClick={props.onBack}><SpacesIcon.dockBack /></IconAction>}
        <IconAction label={t("notesEditor.dock.allChats")} size="sm" pressed={view === "list"} onClick={() => setView(value => value === "list" ? "chat" : "list")}><SpacesIcon.chatList /></IconAction>
        <IconAction label={t("notesEditor.chat.newChat")} size="sm" onClick={() => select(null)}><SpacesIcon.newChat /></IconAction>
        {menuItem && state !== "trash" && conversation?.chatId === selectedId && <ClearChatMenu subChatId={conversation.subChatId} size="sm" />}
        {menuItem && <DropdownMenu>
          <DropdownMenuTrigger asChild><IconAction label={t("notesEditor.dock.actions")} size="sm"><SpacesIcon.menu /></IconAction></DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {busy && <><DropdownMenuItem onSelect={() => void documentChatSessions.cancelChat(props.scope, menuItem.id)}><SpacesIcon.stop className="size-4" />{t("notesEditor.chat.stopReply")}</DropdownMenuItem><DropdownMenuSeparator /></>}
            {state !== "trash" && <DropdownMenuItem onSelect={() => void actions.rename(menuItem)}><SpacesIcon.rename className="size-4" />{t("notesEditor.chat.rename")}</DropdownMenuItem>}
            {state === "active" ? <DropdownMenuItem onSelect={() => actions.move(menuItem, "archived")}><SpacesIcon.archive className="size-4" />{t("notesEditor.dock.archive")}</DropdownMenuItem>
              : <DropdownMenuItem onSelect={() => actions.move(menuItem, "active")}><SpacesIcon.restore className="size-4" />{state === "trash" ? t("notesEditor.dock.restoreFromTrash") : t("notesEditor.dock.restoreFromArchive")}</DropdownMenuItem>}
            {state !== "trash" && <><DropdownMenuSeparator /><DropdownMenuItem className="text-destructive" onSelect={() => actions.move(menuItem, "trash")}><SpacesIcon.trash className="size-4" />{t("notesEditor.dock.toTrash")}</DropdownMenuItem></>}
            {state === "trash" && <><DropdownMenuSeparator /><DropdownMenuItem className="text-destructive" onSelect={() => void actions.deleteForever(menuItem)}><SpacesIcon.deleteForever className="size-4" />{t("notesEditor.dock.deleteForever")}</DropdownMenuItem></>}
          </DropdownMenuContent>
        </DropdownMenu>}
        <IconAction label={t("notesEditor.dock.close")} size="sm" onClick={props.close}><SpacesIcon.close /></IconAction>
      </header>
      {view === "list" ? <SpaceChatList spaceId={props.spaces ? undefined : props.spaceId} selectedId={selectedId} autoFocusSearch
          onOpen={chat => { if (chat.spaceId && chat.spaceId !== props.spaceId) props.onPickSpace?.(chat.spaceId); select(chat.id); if (chat.spaceId && chat.spaceId !== props.spaceId) profileStorage.setItem(`diary:chat-selected:${props.scope}:${chat.spaceId}`, chat.id) }} />
        : !selectedId ? <ConversationPanel key={`new:${props.spaceId}:${focusRequest}`} {...props} spaceDefaultAgentId={spaceDefaultAgentId} conversation={{ chatId: "", subChatId: `new:${props.spaceId}:${focusRequest}`, name: null, cwd: "", messages: "[]", state: "active", agentId: null, provider: null, model: null }}
            virtual materialize={materialize} adopt={adopt} onBusyChange={onBusyChange} focusRequest={focusRequest + 1} restore={() => {}} />
        : conversation?.chatId === selectedId ? <ConversationPanel key={conversation.subChatId} {...props} spaceDefaultAgentId={spaceDefaultAgentId} conversation={conversation} onBusyChange={onBusyChange} focusRequest={focusRequest} restore={() => menuItem && actions.move(menuItem, "active")} />
        : <div className="flex flex-1 items-center justify-center p-5 text-meta text-muted-foreground">{loaded.isError ? <div className="text-center"><p role="alert">{t("notesEditor.chat.openFailed")}</p><Button variant="ghost" size="sm" className="mt-2" onClick={() => void loaded.refetch()}>{t("common.retry")}</Button><Button variant="ghost" size="sm" className="mt-2" onClick={() => select(null)}>{t("notesEditor.chat.newChat")}</Button></div> : <span role="status" className="flex items-center gap-2"><Loader2 className="size-4 animate-spin motion-reduce:animate-none" />{t("notesEditor.chat.openingConversation")}</span>}</div>}
    </div>
  </>
}

/** The agent that answers: «Помощник», one of the system agents, or «как в пространстве». */
function AgentChip({ agentId, spaceDefaultAgentId, disabled, onChange }: { agentId: string | null; spaceDefaultAgentId: string | null; disabled?: boolean; onChange: (agentId: string | null) => void }) {
  const t = useT()
  const agents = trpc.goraAgents.list.useQuery(undefined, { staleTime: 60_000 })
  const list = agents.data ?? []
  const chosen = agentId === ASSISTANT_AGENT_ID ? null : agentId ?? spaceDefaultAgentId
  const agent = chosen ? list.find(item => item.id === chosen && !item.archived) : undefined
  const Icon = agent ? agentIconComponent(agent.icon) : SpacesIcon.assistant
  return <DropdownMenu>
    <DropdownMenuTrigger asChild><button type="button" disabled={disabled} title={t("notesEditor.dock.agentTitle")} aria-label={t("notesEditor.dock.agentTitle")} className="diary-agent-chip">
      <Icon className="size-4 shrink-0" aria-hidden="true" /><span className="truncate">{agent?.name ?? t("notesEditor.dock.assistant")}</span></button></DropdownMenuTrigger>
    <DropdownMenuContent align="start" side="top" className="w-60">
      <DropdownMenuItem onSelect={() => onChange(ASSISTANT_AGENT_ID)}><SpacesIcon.assistant className="size-4" /><span className="min-w-0"><span className="block truncate">{t("notesEditor.dock.assistant")}</span><span className="block truncate text-meta text-muted-foreground">{t("notesEditor.dock.assistantHint")}</span></span></DropdownMenuItem>
      {list.filter(item => !item.archived).map(item => { const ItemIcon = agentIconComponent(item.icon); return <DropdownMenuItem key={item.id} onSelect={() => onChange(item.id)}><ItemIcon className="size-4" /><span className="min-w-0"><span className="block truncate">{item.name}</span>{item.description && <span className="block truncate text-meta text-muted-foreground">{item.description}</span>}</span></DropdownMenuItem> })}
      <DropdownMenuSeparator />
      <DropdownMenuItem onSelect={() => onChange(null)}>{t("notesEditor.dock.agentSpaceDefault")}</DropdownMenuItem>
    </DropdownMenuContent>
  </DropdownMenu>
}

type PanelProps = Props & {
  scope: string; conversation: Conversation; spaceDefaultAgentId: string | null
  onBusyChange: (busy: boolean, context: DocumentChatBoundContext | null) => void; focusRequest: number; restore: () => void
  /** A chat that is not saved yet: the first message creates it (`materialize`) and `adopt` swaps this panel for the real one. */
  virtual?: boolean
  materialize?: (first: { text: string; provider: string | null; model: string | null; agentId: string | null; turnAgentId: string | null }) => Promise<{ chatId: string; subChatId: string; name: string | null; cwd: string; messages: string; agentId: string | null; provider: string | null; model: string | null }>
  adopt?: (value: Awaited<ReturnType<NonNullable<PanelProps["materialize"]>>>, draft: ComposerDraft) => void
}
function ConversationPanel({ conversation, getContext, scope, onBusyChange, focusRequest, restore, spaceId, space, spaces, onPickSpace, spaceName, entryTitle, pageAttached, onDetachPage, draftRequest, onDraftConsumed, spaceDefaultAgentId, virtual, materialize, adopt }: PanelProps) {
  const t = useT()
  const expanded = true, expand = () => {}, pending = false, isActionLocked = () => false
  const draftKey = `${scope}:${conversation.chatId}`
  const [savedDraft] = useState(() => readComposerDraft(profileStorage, draftKey))
  const [draft, setDraft] = useState(savedDraft.text)
  // The engine of the chat is stored on the server; this device's remembered choice only fills in for chats that have none yet.
  const [provider, setProvider] = useState<ChatProviderId>(() => isChatProviderId(conversation.provider) ? conversation.provider : appStore.get(subChatProviderOverridesAtom)[conversation.subChatId] ?? inferProvider(conversation.messages))
  const [agentId, setAgentId] = useState<string | null>(conversation.agentId ?? null)
  const [turnAgentId, setTurnAgentId] = useState<string | null>(() => pendingFirstMessage.get(conversation.chatId)?.turnAgentId ?? null)
  const autoSend = useRef(!virtual && pendingFirstMessage.has(conversation.chatId))
  const agentList = trpc.goraAgents.list.useQuery(undefined, { staleTime: 60_000 })
  const [mentions, setMentions] = useState(savedDraft.mentions)
  const [mentionSearch, setMentionSearch] = useState("")
  const removedAgent = !!agentId && agentId !== ASSISTANT_AGENT_ID && !!agentList.data && !agentList.data.some(agent => agent.id === agentId && !agent.archived)
  const [showMentions, setShowMentions] = useState(false)
  const [modelPickerOpen, setModelPickerOpen] = useState(false)
  const mentionResults = trpc.diary.entriesList.useQuery({ search: mentionSearch, limit: 20, includeHidden: true }, { enabled: showMentions })
  const availability = trpc.providers.status.useQuery(undefined, { staleTime: 30000 })
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const mentionInputRef = useRef<HTMLInputElement>(null)
  const transcriptRef = useRef<HTMLDivElement>(null)
  const followTranscript = useRef(true)
  const [showLatest, setShowLatest] = useState(false)
  const [submissionError, setSubmissionError] = useState<string | null>(null)
  const initialMessages = useMemo(() => {
    try { const parsed = JSON.parse(conversation.messages); return Array.isArray(parsed) ? parsed as UIMessage[] : [] } catch { return [] }
  }, [conversation.messages])
  const session = useMemo(() => documentChatSessions.get(`${scope}:${conversation.subChatId}`, conversation.subChatId, initialMessages), [scope, conversation.subChatId])
  const preparing = useSyncExternalStore(session.subscribePreparation, session.getPreparing, session.getPreparing)
  const setPreparing = session.setPreparing
  const readOnly = conversation.state === "archived" || conversation.state === "trash"
  useEffect(() => { session.configure({ scope, spaceId, spaceName, chatId: conversation.chatId, title: conversation.name ?? "" }) }, [session, scope, spaceId, spaceName, conversation.chatId, conversation.name])
  useEffect(() => { session.receive(initialMessages) }, [session, initialMessages])
  useEffect(() => { session.selectProvider(provider, inferProvider(conversation.messages)) }, [session, provider, conversation.messages])
  const utils = trpc.useUtils()
  const [claudeModel, setClaudeModel] = useAtom(subChatModelIdAtomFamily(conversation.subChatId))
  const claudeCatalog = useClaudeModels()
  const [codexModel, setCodexModel] = useAtom(subChatCodexModelIdAtomFamily(conversation.subChatId))
  const [codexThinking, setCodexThinking] = useAtom(subChatCodexThinkingAtomFamily(conversation.subChatId))
  const [cursorModel] = useAtom(cursorModelAtom)
  const codexModels = trpc.codex.models.useQuery(undefined, {
    enabled: provider === "codex" && availability.data?.providers.codex?.available === true,
    staleTime: 5 * 60 * 1000, retry: false,
  })
  const codexOptions = codexModels.data?.models ?? []
  const effectiveCodexModel = resolveDiscoveredCodexModel(codexModel, codexThinking, codexOptions, codexModels.data?.defaultModelId)
  const selectProvider = useCallback((next: ChatProviderId) => {
    if (pending || isActionLocked() || readOnly || session.active) return
    if (!session.selectProvider(next, provider)) return
    setProvider(next)
    const previous = appStore.get(subChatProviderOverridesAtom)
    const kept = Object.entries(previous).filter(([id]) => id !== conversation.subChatId).slice(-499)
    appStore.set(subChatProviderOverridesAtom, { ...Object.fromEntries(kept), [conversation.subChatId]: next })
  }, [conversation.subChatId, pending, isActionLocked, readOnly, session, provider])
  const engineModel = provider === "claude-code" ? claudeModel : provider === "codex" ? effectiveCodexModel : null
  const savedEngine = useRef<{ provider: string | null; model: string | null }>({ provider: conversation.provider ?? null, model: conversation.model ?? null })
  // The server's model fills the device's pickers once; after that the pickers drive what the server stores.
  useEffect(() => {
    if (virtual || !conversation.model || conversation.provider !== provider) return
    if (provider === "claude-code") setClaudeModel(conversation.model)
    else if (provider === "codex") setCodexModel(conversation.model)
  }, [])
  useEffect(() => {
    if (virtual || readOnly || savedEngine.current.provider === provider && savedEngine.current.model === engineModel) return
    savedEngine.current = { provider, model: engineModel }
    void trpcClient.documentChat.setEngine.mutate({ chatId: conversation.chatId, spaceId, provider, model: engineModel }).catch(() => {})
  }, [provider, engineModel, virtual, readOnly])
  const chooseAgent = (next: string | null) => {
    setAgentId(next)
    if (!virtual) void trpcClient.documentChat.setAgent.mutate({ chatId: conversation.chatId, spaceId, agentId: next }).then(() => utils.documentChat.invalidate()).catch(error => toast.error(error instanceof Error ? error.message : String(error)))
  }
  const resetProviderSession = () => {
    if (provider === "claude-code") forceFreshClaudeSession(conversation.subChatId)
    else if (provider === "codex") forceFreshCodexSession(conversation.subChatId)
    else if (!isOpenAICompatibleProviderId(provider)) forceFreshAcpEngineSession(conversation.subChatId)
  }
  const transport = useMemo(() => {
    const config = { ...conversation, mode: "agent" as const, documentContext: () => {
      if (!session.context) throw new Error(translate("notesEditor.chat.contextNotReady"))
      return session.context
    } }
    return createTransport({ ...config, provider, getChat: () => session.chat })
  }, [conversation.chatId, conversation.subChatId, conversation.cwd, provider, session])
  session.transport = transport
  session.onFinish = () => { void utils.diary.invalidate(); void utils.documentChat.invalidate(); void utils.spaceLibrary.invalidate() }
  session.onError = () => {
    const pending = readComposerDraft(profileStorage, draftKey)
    if (!pending.text && !pending.mentions.length && session.lastDraft) {
      try { writeComposerDraft(profileStorage, draftKey, session.lastDraft) } catch { /* The session also retains the failed draft in memory. */ }
    }
  }
  const { messages, clearError, status, error, resumeStream, setMessages } = useChat({ chat: session.chat })
  // The owner deleted, hid or cleared messages: the same change on this conversation's messages.
  const messagesRef = useRef(messages); messagesRef.current = messages
  useEffect(() => onChatHistoryEvent(conversation.subChatId, (event) => {
    if (event.kind === "patch") { setMessages(applyHistoryPatch(messagesRef.current, event.patch)); return }
    void trpcClient.documentChat.get.query({ chatId: conversation.chatId, spaceId }).then((row) => {
      if (row?.messages) setMessages(JSON.parse(row.messages))
    }).catch(() => undefined)
  }), [conversation.subChatId, conversation.chatId, spaceId, setMessages])
  useRunResume({ subChatId: conversation.subChatId, status, streamId: undefined,
    messagesCount: messages.length, lastMessageRole: messages.at(-1)?.role, resumeStream })
  const busy = preparing || status === "submitted" || status === "streaming"
  const currentProviderStatus = chatProviderStatus(availability.data, provider)
  const providerUnavailable = !!availability.data && !currentProviderStatus?.available
  const currentProviderName = currentProviderStatus?.label ?? (isOpenAICompatibleProviderId(provider) ? provider : providerNames[provider as AgentProviderId] ?? provider)
  const discoveringCodexModels = provider === "codex" && codexModels.isFetching && !codexModels.data
  useEffect(() => {
    if (provider === "codex" && !busy && effectiveCodexModel !== codexModel) setCodexModel(effectiveCodexModel)
  }, [provider, busy, codexModel, effectiveCodexModel, setCodexModel])
  useEffect(() => {
    if (!busy && messages.length === 0 && availability.data && !chatProviderStatus(availability.data, provider)?.available) {
      const first = selectableChatProviders(availability.data)[0]
      if (first) selectProvider(first)
    }
  }, [availability.data, busy, messages.length, provider, selectProvider])
  useEffect(() => { onBusyChange(busy, busy && !preparing ? session.context : null) }, [busy, preparing, session.context?.entryId, session.context?.title, onBusyChange])
  useEffect(() => {
    if (!error) return
    expand(); setSubmissionError(documentChatErrorMessage(error))
    const recovered = readComposerDraft(profileStorage, draftKey)
    const previous = recovered.text || recovered.mentions.length ? recovered : session.lastDraft
    if (previous) {
      setDraft(current => current || previous.text)
      setMentions(current => current.length ? current : previous.mentions)
    }
  }, [error])
  useEffect(() => { if (focusRequest) textareaRef.current?.focus() }, [focusRequest])
  useEffect(() => { if (showMentions) mentionInputRef.current?.focus(); else setMentionSearch("") }, [showMentions])
  useEffect(() => {
    if (!expanded || !followTranscript.current) return
    const transcript = transcriptRef.current
    if (transcript) transcript.scrollTop = transcript.scrollHeight
  }, [expanded, messages, status])
  const jumpToLatest = () => {
    followTranscript.current = true
    setShowLatest(false)
    const transcript = transcriptRef.current
    if (transcript) transcript.scrollTop = transcript.scrollHeight
  }
  const updateComposer = (value: ComposerDraft) => {
    setDraft(value.text); setMentions(value.mentions)
    try { writeComposerDraft(profileStorage, draftKey, value) }
    catch { setSubmissionError(t("notesEditor.chat.draftSaveFailed")) }
  }
  const consumedDraft = useRef<string | null>(null)
  useEffect(() => {
    if (!draftRequest || readOnly || consumedDraft.current === draftRequest.id) return
    consumedDraft.current = draftRequest.id
    updateComposer({ text: [draft.trimEnd(), draftRequest.text].filter(Boolean).join("\n\n"), mentions })
    expand()
    textareaRef.current?.focus()
    onDraftConsumed?.()
  }, [draftRequest?.id, readOnly])
  const checkScope = async () => {
    if (await trpcClient.diary.draftScope.query() !== scope) throw new Error(t("notesEditor.chat.profileChanged"))
  }
  const send = async () => {
    if (pending || isActionLocked() || session.active || readOnly || !draft.trim() || busy || discoveringCodexModels || providerUnavailable || availability.isLoading) return
    const sentDraft = draft
    const sentMentions = mentions
    const turn = session.tryBeginTurn()
    if (turn === null) return
    rippleChatBackdrop()
    try {
      await checkScope()
      if (!session.isCurrentTurn(turn) || isActionLocked()) return
      if (provider === "codex" && effectiveCodexModel !== codexModel) setCodexModel(effectiveCodexModel)
      if (virtual) {
        // The first message makes the chat: create the row, then the real panel sends this text.
        const created = await materialize!({ text: sentDraft, provider, model: engineModel, agentId, turnAgentId })
        adopt!(created, { text: sentDraft, mentions: sentMentions })
        return
      }
      const nextContext = { ...await getContext(), ...(turnAgentId ? { agentId: turnAgentId } : {}) }
      if (!session.isCurrentTurn(turn) || isActionLocked()) return
      if (session.canRetryDraft({ text: sentDraft, mentions: sentMentions })) session.prepareRetryTurn(nextContext, resetProviderSession)
      else session.prepareProviderTurn(nextContext, resetProviderSession)
      followTranscript.current = true
      expand(); setSubmissionError(null); clearError()
      updateComposer({ text: "", mentions: [] }); setPreparing(false)
      setTurnAgentId(null)
      textareaRef.current?.focus()
      await session.sendDraft({ text: sentDraft, mentions: sentMentions })
    } catch (e) {
      if (!session.isCurrentTurn(turn) || isActionLocked()) return
      const message = documentChatErrorMessage(e)
      setSubmissionError(message); expand()
      if (!readComposerDraft(profileStorage, draftKey).text) updateComposer({ text: sentDraft, mentions: sentMentions })
    }
    finally { session.finishTurn(turn) }
  }
  const retry = async () => {
    if (pending || isActionLocked() || session.active || readOnly || busy || !session.retryMessageId || providerUnavailable || discoveringCodexModels) return
    const turn = session.tryBeginTurn()
    if (turn === null) return
    try {
      await checkScope()
      if (!session.isCurrentTurn(turn) || isActionLocked()) return
      const nextContext = { ...await getContext(), ...(turnAgentId ? { agentId: turnAgentId } : {}) }
      if (!session.isCurrentTurn(turn) || isActionLocked()) return
      session.prepareRetryTurn(nextContext, resetProviderSession)
      if (session.canRetryDraft({ text: draft, mentions })) updateComposer({ text: "", mentions: [] })
      setSubmissionError(null); clearError(); followTranscript.current = true
      setPreparing(false); textareaRef.current?.focus()
      await session.retryFailedTurn()
    } catch (reason) { if (session.isCurrentTurn(turn)) setSubmissionError(documentChatErrorMessage(reason)) }
    finally { session.finishTurn(turn) }
  }
  // The first message of a chat that was just created is sent here, once the engines are known.
  useEffect(() => {
    if (!autoSend.current || !availability.data || readOnly || busy || discoveringCodexModels || !draft.trim()) return
    autoSend.current = false
    pendingFirstMessage.delete(conversation.chatId)
    void send()
  })
  const turnAgent = turnAgentId ? agentList.data?.find(agent => agent.id === turnAgentId) : undefined
  const mentionTerm = mentionSearch.trim().toLocaleLowerCase()
  const mentionAgents = (agentList.data ?? []).filter(agent => !agent.archived && (!mentionTerm || agent.name.toLocaleLowerCase().includes(mentionTerm) || agent.slug.includes(mentionTerm))).slice(0, 6)
  const pickPage = (entry: { id: string; title: string }) => { updateComposer({ text: draft, mentions: [...mentions.filter(x => x.id !== entry.id), { id: entry.id, title: entry.title }] }); setShowMentions(false); textareaRef.current?.focus() }
  const spaceChip = <span className="diary-chip" title={spaceName}><SpaceGlyph space={space ?? { id: spaceId }} size={11} className="!rounded-[4px]" /><span className="truncate">{spaceName}</span></span>
  return <>
    {expanded && <div className="diary-chat-transcript-wrap"><ChatBackdrop target={transcriptRef} streaming={busy} /><div ref={transcriptRef} className="diary-ai-transcript relative space-y-5 overflow-y-auto px-1" aria-label={t("notesEditor.chat.messages")} onScroll={e => {
      const atEnd = isTranscriptAtEnd(e.currentTarget)
      followTranscript.current = atEnd
      setShowLatest(!atEnd)
    }} onClickCapture={e => {
      const link = (e.target as HTMLElement).closest("a")
      if (link?.getAttribute("href")?.startsWith("#gora-document:")) {
        e.preventDefault(); e.stopPropagation(); window.dispatchEvent(new CustomEvent("gora:open-document", { detail: link.getAttribute("href")!.slice(15) }))
      }
    }}>
      {!messages.length && <p className="diary-chat-empty-text">{t("notesEditor.dock.emptyNew")}</p>}
      {messages.map(m => m.role === "user"
        ? <div key={m.id} className="group/user-message relative" data-context-excluded={isContextExcluded(m) ? "" : undefined}>
          <div className={isContextExcluded(m) ? "opacity-50" : undefined}><AgentUserMessageBubble messageId={m.id} textContent={m.parts.filter(part => part.type === "text").map(part => part.text).join("\n").replace(PROMPT_CONTEXT_SUFFIX, "")} /></div>
          {isContextExcluded(m) && <NotInContextRow subChatId={conversation.subChatId} messageId={m.id} />}
          {!busy && !virtual && <div className="absolute bottom-1 right-1 z-10 opacity-0 transition-opacity duration-150 group-hover/user-message:opacity-100 focus-within:opacity-100 has-[[data-state=open]]:opacity-100"><MessageHistoryButtons subChatId={conversation.subChatId} messageId={m.id} role="user" excluded={isContextExcluded(m)} size="sm" /></div>}
        </div>
        : <div key={m.id} className="min-w-0">
          <DocumentAssistantMessage message={m} isLastMessage={m === messages.at(-1)} status={m === messages.at(-1) ? status : "ready"} subChatId={conversation.subChatId} chatId={conversation.chatId} />
          <DocumentReceiptGroup receipts={collectDocumentReceipts(m, { allowUnknownOutcome: !busy })} renderReceipt={receipt => <DocumentReceipt receipt={receipt} />} />
        </div>)}
      {preparing && <p role="status" className="px-2 text-meta text-muted-foreground">{t("notesEditor.chat.savingPage")}</p>}
    </div>{showLatest && <IconAction bare label={t("notesEditor.chat.toLatest")} side="top" className="diary-chat-latest focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" onClick={jumpToLatest}><ArrowDown className="size-4" /></IconAction>}</div>}
    {submissionError && <div className="mb-2 rounded-md bg-destructive/5 px-2 py-2 text-meta">
      <p role="alert" className="max-h-24 overflow-y-auto break-words text-destructive">{submissionError}</p>
      {error && session.retryMessageId && <button disabled={pending || busy || readOnly || providerUnavailable} onClick={() => void retry()} className="mt-2 underline disabled:opacity-40">{t("notesEditor.chat.retryRequest")}</button>}
    </div>}
    {providerUnavailable && <p role="status" className="mb-2 px-2 text-meta text-muted-foreground">{t("notesEditor.chat.notConnected", { name: currentProviderName })}</p>}
    {availability.isError && <button className="mb-2 px-2 text-meta text-muted-foreground underline" onClick={() => void availability.refetch()}>{t("notesEditor.chat.checkFailed")}</button>}
    {provider === "codex" && codexModels.isError && <button className="mb-2 px-2 text-meta text-muted-foreground underline" onClick={() => void codexModels.refetch()}>{t("notesEditor.chat.codexModelsFailed")}</button>}
    {removedAgent && <p role="status" className="mb-2 px-2 text-meta text-muted-foreground">{t("notesEditor.dock.agentRemoved")}</p>}
    {showMentions && <div className="mb-2 rounded-lg border border-border p-2">
      <input ref={mentionInputRef} aria-label={t("notesEditor.chat.mentionLabel")} value={mentionSearch} onChange={e => setMentionSearch(e.target.value)} onKeyDown={e => { if (e.key === "Escape") { setShowMentions(false); textareaRef.current?.focus() } }} placeholder={t("notesEditor.dock.mentionPlaceholder")} className="w-full bg-transparent p-2 text-body outline-none" />
      <div className="max-h-40 overflow-auto">
        {mentionAgents.length > 0 && <p className="px-2 pt-1 text-meta text-muted-foreground">{t("notesEditor.dock.mentionAgents")}</p>}
        {mentionAgents.map(agent => { const Icon = agentIconComponent(agent.icon); return <button key={agent.id} className="flex w-full items-center gap-2 truncate rounded-md px-2 py-1 text-left text-body hover:bg-muted" onClick={() => { setTurnAgentId(agent.id); setShowMentions(false); textareaRef.current?.focus() }}><Icon className="size-4 shrink-0 text-muted-foreground" /><span className="truncate">{agent.name}</span></button> })}
        <p className="px-2 pt-1 text-meta text-muted-foreground">{t("notesEditor.dock.mentionPages")}</p>
        {mentionResults.isLoading ? <p className="p-2 text-meta text-muted-foreground">{t("notesEditor.chat.mentionSearching")}</p> : mentionResults.isError ? <button className="p-2 text-meta underline" onClick={() => void mentionResults.refetch()}>{t("notesEditor.chat.mentionFailed")}</button> : !mentionResults.data?.length ? <p className="p-2 text-meta text-muted-foreground">{t("notesEditor.chat.mentionNone")}</p> : null}
        {mentionResults.data?.map(entry => <button key={entry.id} className="flex w-full items-center gap-2 truncate rounded-md px-2 py-1 text-left text-body hover:bg-muted" onClick={() => pickPage(entry)}><SpacesIcon.page className="size-4 shrink-0 text-muted-foreground" /><span className="truncate">{entry.title}</span></button>)}
      </div>
    </div>}
    {readOnly ? <div className="diary-chat-readonly"><span>{conversation.state === "trash" ? t("notesEditor.chat.inTrash") : t("notesEditor.chat.archived")}</span><Button variant="outline" size="sm" onClick={restore}><SpacesIcon.restore className="mr-2 size-4" />{conversation.state === "trash" ? t("notesEditor.dock.restoreFromTrash") : t("notesEditor.dock.restoreFromArchive")}</Button></div> : <fieldset className="contents">
      <div className="diary-chip-row">
        {spaces && onPickSpace ? <DropdownMenu><DropdownMenuTrigger asChild><button type="button" className="diary-chip is-button" title={t("notesEditor.dock.pickSpace")}>{spaceChip}</button></DropdownMenuTrigger>
          <DropdownMenuContent align="start" side="top">{spaces.map(item => <DropdownMenuItem key={item.id} onSelect={() => onPickSpace(item.id)}><SpaceGlyph space={item} size={12} />{item.name}</DropdownMenuItem>)}</DropdownMenuContent></DropdownMenu> : spaceChip}
        <AgentChip agentId={agentId} spaceDefaultAgentId={spaceDefaultAgentId} disabled={busy} onChange={chooseAgent} />
        {entryTitle && pageAttached !== false && <span className="diary-chip" title={entryTitle}><SpacesIcon.page className="size-3 shrink-0" aria-hidden="true" /><span className="truncate">{entryTitle.length > 24 ? `${entryTitle.slice(0, 23)}…` : entryTitle}</span>
          {onDetachPage && <IconAction bare label={t("notesEditor.dock.detachPage")} className="diary-chip-x" onClick={onDetachPage}><SpacesIcon.close className="size-3" /></IconAction>}</span>}
        {turnAgent && <span className="diary-chip" title={t("notesEditor.dock.turnAgentHint")}><SpacesIcon.mention className="size-3 shrink-0" aria-hidden="true" /><span className="truncate">{turnAgent.name}</span>
          <IconAction bare label={t("notesEditor.dock.detachAgent")} className="diary-chip-x" onClick={() => setTurnAgentId(null)}><SpacesIcon.close className="size-3" /></IconAction></span>}
      </div>
      <PromptInput value={draft} onValueChange={text => {
        const typedAt = text.length === draft.length + 1 && text.endsWith("@") && (text.length === 1 || /\s/.test(text.at(-2)!))
        if (typedAt) { updateComposer({ text: text.slice(0, -1), mentions }); setShowMentions(true); return }
        updateComposer({ text, mentions })
      }} onSubmit={() => void send()} maxHeight={160}
      className="diary-composer relative z-10 shrink-0 rounded-lg border bg-input-background p-2 transition-[border-color,box-shadow] duration-150"
      contextItems={mentions.length ? <div className="flex flex-wrap items-center gap-2">{mentions.map(mention => <AgentFileItem key={mention.id} id={mention.id} filename={mention.title} url={`#gora-document:${mention.id}`} onRemove={() => updateComposer({ text: draft, mentions: mentions.filter(item => item.id !== mention.id) })} />)}</div> : null}>
      <PromptInputContextItems />
      <PromptInputTextarea ref={textareaRef} aria-label={t("notesEditor.chat.composerLabel")} title={t("notesEditor.chat.composerTitle")} readOnly={preparing} placeholder={t("notesEditor.dock.composerPlaceholder")} className="min-h-[36px] p-1 text-body leading-6" onKeyDown={event => {
        if (busy && !preparing && event.key === "Enter" && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.nativeEvent.isComposing) {
          const start = event.currentTarget.selectionStart, end = event.currentTarget.selectionEnd
          updateComposer({ text: draft.slice(0, start) + "\n" + draft.slice(end), mentions })
          requestAnimationFrame(() => textareaRef.current?.setSelectionRange(start + 1, start + 1))
        }
      }} />
      <PromptInputActions className="w-full gap-1">
        <div className="min-w-0 flex-1">
          <AgentModelSelector modelScope={conversation.subChatId} restoredModel={isOpenAICompatibleProviderId(provider) ? latestOpenAICompatibleModel(initialMessages, provider) : undefined} open={modelPickerOpen && !busy} onOpenChange={open => { if (!busy) setModelPickerOpen(open) }} selectedAgentId={provider} onSelectedAgentIdChange={selectProvider} allowProviderSwitch={!busy && !readOnly} disabled={busy}
            triggerClassName={`max-w-full ${busy ? "pointer-events-none opacity-50" : ""}`}
            selectedModelLabel={provider === "codex" ? (discoveringCodexModels ? t("notesEditor.chat.loadingModels") : codexOptions.find(model => model.id === effectiveCodexModel)?.name ?? effectiveCodexModel)
              : provider === "cursor" ? cursorModelShortLabel(cursorModel) : provider === "claude-code" ? selectedClaudeModel(claudeCatalog.models, claudeModel).name : currentProviderName}
            onOpenModelsSettings={() => { appStore.set(agentsSettingsDialogActiveTabAtom, "providers"); appStore.set(agentsSettingsDialogOpenAtom, true) }}
            claude={{ models: claudeCatalog.models, catalog: claudeCatalog, selectedModelId: claudeModel, onSelectModel: setClaudeModel, hasCustomModelConfig: !!availability.data?.customModel, isConnected: availability.data?.providers["claude-code"]?.available === true }}
            codex={{ models: (codexOptions.some(model => model.id === effectiveCodexModel) ? codexOptions : [...codexOptions, { id: effectiveCodexModel, name: effectiveCodexModel }]).map(model => ({ ...model, thinkings: [] })), selectedModelId: effectiveCodexModel, onSelectModel: setCodexModel, selectedThinking: codexThinking, onSelectThinking: setCodexThinking, isConnected: availability.data?.providers.codex?.available === true, showThinking: false }} />
        </div>
        <IconAction label={t("notesEditor.dock.mention")} size="sm" pressed={showMentions} onClick={() => setShowMentions(value => !value)}><SpacesIcon.mention /></IconAction>
        <div className="ml-1"><AgentSendButton isStreaming={busy} isSubmitting={discoveringCodexModels} disabled={preparing || !draft.trim() || discoveringCodexModels || providerUnavailable || availability.isLoading} onClick={() => void send()} onStop={() => void session.cancel()} ariaLabel={busy ? t("notesEditor.chat.stop") : t("notesEditor.chat.send")} /></div>
      </PromptInputActions>
    </PromptInput></fieldset>}
  </>
}

function DocumentReceipt({ receipt }: { receipt: DocumentReceiptData }) {
  const t = useT()
  const { result, action, failed, unknownOutcome, title } = receipt
  const [undoing, setUndoing] = useState(false)
  const utils = trpc.useUtils()
  const editableAction = ["patch", "append", "move"].includes(action)
  const undo = async () => {
    if (!result?.entryId || result.revision == null) return
    setUndoing(true)
    try {
      const history = await trpcClient.diary.historyList.query({ entryId: result.entryId })
      const previous = history.find(h => h.revision === result.revision! - 1)
      if (!previous) throw new Error(t("notesEditor.chat.prevVersionMissing"))
      await trpcClient.diary.historyRestore.mutate({ id: result.entryId, historyId: previous.id, expectedRevision: result.revision })
      await utils.diary.invalidate()
      toast.success(t("notesEditor.chat.undone"))
    } catch (e) { toast.error(e instanceof Error ? e.message : String(e)) }
    finally { setUndoing(false) }
  }
  return <DocumentReceiptCard title={title} failed={failed} unknownOutcome={unknownOutcome} undoing={undoing}
    label={t(`notesEditor.chat.receipt${{ create: "Created", patch: "Changed", append: "Appended", move: "Moved" }[action]}`)}
    canUndo={!failed && !unknownOutcome && editableAction && result.revision != null}
    onOpen={() => window.dispatchEvent(new CustomEvent("gora:open-document", { detail: result.entryId }))}
    onUndo={() => void undo()}
    onShowProposal={(failed || unknownOutcome) && result.proposedMarkdown !== undefined
      ? () => window.dispatchEvent(new CustomEvent("gora:document-proposal", { detail: result })) : undefined} />
}

function resolveDiscoveredCodexModel(selected: string, thinking: string, models: Array<{ id: string }>, defaultModelId?: string | null): string {
  if (!models.length || models.some(model => model.id === selected)) return selected
  const base = selected.split("/")[0]
  const discovered = models.find(model => model.id === `${base}/${thinking}`)
    ?? models.find(model => model.id === base || model.id.startsWith(`${base}/`))
  if (discovered) return discovered.id
  // Retire stale built-in defaults, but keep a user's custom model visible.
  if (!selected || CODEX_MODELS.some(model => model.id === base)) {
    return models.find(model => model.id === defaultModelId)?.id ?? models[0].id
  }
  return selected
}

function inferProvider(serialized: string): ChatProviderId {
  try {
    const messages = JSON.parse(serialized) as Array<{ metadata?: { provider?: string; model?: string } }>
    if (Array.isArray(messages) && !messages.length) {
      const preferred = appStore.get(lastSelectedAgentIdAtom)
      if (isChatProviderId(preferred)) return preferred
    }
    const last = [...messages].reverse().find(m => m.metadata?.provider || m.metadata?.model)?.metadata
    if (isChatProviderId(last?.provider)) return last.provider
    if (last?.model?.includes("codex") || last?.model?.startsWith("gpt-")) return "codex"
  } catch { /* An unreadable transcript is handled by the conversation loader. */ }
  return "claude-code"
}
