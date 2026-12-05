import { SettingsCollectionFrame, CollectionDetail, CollectionEmpty, CollectionListEmpty, CollectionGroup, CollectionItem, CollectionList, findCollectionItem, useCollectionGuard, useGuardedCollectionSelection, useSettingsDraft, collectionRuntimeAccess, SettingsRuntimeBoundary, type CollectionSelection } from "../../../features/settings/settings-collection"
import { SettingsGroup, SettingsRow, SettingsSection, SettingsStatus } from "../../../features/settings/settings-layout"
import { useRuntimeTarget } from "../../../lib/runtime-target"
import { useEffect, useMemo, useRef, useState, useCallback } from "react"
import { useListKeyboardNav } from "./use-list-keyboard-nav"
import { useAtomValue } from "jotai"
import { selectedProjectAtom, settingsAgentsSidebarWidthAtom } from "../../../features/agents/atoms"
import { trpc } from "../../../lib/trpc"
import { Plus } from "../../../icons/gora"
import { Input } from "../../ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../ui/select"
import { Textarea } from "../../ui/textarea"
import { Button } from "../../ui/button"
import { toast } from "sonner"
import { translate, useT } from "../../../lib/i18n"

interface FileAgent {
  name: string
  description: string
  prompt: string
  tools?: string[]
  disallowedTools?: string[]
  model?: "sonnet" | "opus" | "haiku" | "inherit"
  source: "user" | "project" | "plugin"
  pluginName?: string
  builtin?: boolean
  path: string
}

const BUILTIN_AGENTS = ["explore", "bash", "browser"]
/** The built-in agents are named and described in the interface language; the stored text is English. */
const agentTitle = (agent: FileAgent) => agent.builtin && BUILTIN_AGENTS.includes(agent.name) ? translate(`settingsAgents.customAgents.builtin.${agent.name}.name`) : agent.name
const agentSummary = (agent: FileAgent) => agent.builtin && BUILTIN_AGENTS.includes(agent.name) ? translate(`settingsAgents.customAgents.builtin.${agent.name}.description`) : agent.description

// --- Detail Panel (Editable) ---
function AgentDetail({
  agent,
  onSave,
  isSaving,
}: {
  agent: FileAgent
  onSave: (data: { description: string; prompt: string; model?: "sonnet" | "opus" | "haiku" | "inherit" }) => void
  isSaving: boolean
}) {
  const t = useT()
  const [description, setDescription] = useState(agent.description)
  const [prompt, setPrompt] = useState(agent.prompt)
  const [model, setModel] = useState<string>(agent.model || "inherit")

  // Reset local state when agent changes
  useEffect(() => {
    setDescription(agent.description)
    setPrompt(agent.prompt)
    setModel(agent.model || "inherit")
  }, [agent.path])

  const isReadOnly = agent.source === "plugin" || agent.builtin || !agent.path.includes(".claude/")
  const hasChanges =
    description !== agent.description ||
    prompt !== agent.prompt ||
    model !== (agent.model || "inherit")

  const handleSave = useCallback(() => {
    if (
      description !== agent.description ||
      prompt !== agent.prompt ||
      model !== (agent.model || "inherit")
    ) {
      onSave({
        description,
        prompt,
        model: model as FileAgent["model"],
      })
    }
  }, [description, prompt, model, agent.description, agent.prompt, agent.model, onSave])

  useSettingsDraft(`agents:${agent.path}`, !isReadOnly && hasChanges)
  const handleModelChange = useCallback((value: string) => setModel(value), [])

  const readOnlyNote = agent.source === "plugin" ? t("settingsAgents.customAgents.readOnlyPlugin") : agent.builtin ? t("settingsAgents.customAgents.readOnlyBuiltin") : t("settingsAgents.customAgents.readOnlyForeign")

  return (
    <CollectionDetail
      dirty={!isReadOnly && hasChanges}
      title={agentTitle(agent)}
      badge={agent.source === "plugin" ? t("settingsAgents.customAgents.badgePlugin") : agent.builtin ? t("settingsAgents.customAgents.badgeBuiltin") : undefined}
      description={agent.builtin ? t("settingsAgents.customAgents.builtinNote") : <>{agent.source === "project" ? t("settingsAgents.shared.project") : t("settingsAgents.shared.user")}{isReadOnly ? t("settingsAgents.customAgents.readOnlySuffix") : ""}</>}
      actions={!isReadOnly && hasChanges ? <Button size="sm" onClick={handleSave} disabled={isSaving}>{isSaving ? t("settingsAgents.shared.saving") : t("common.save")}</Button> : undefined}
    >
      <SettingsSection title={t("settingsAgents.shared.params")} description={isReadOnly ? readOnlyNote : undefined}>
        <SettingsGroup>
          <SettingsRow label={t("settingsAgents.shared.description")} description={t("settingsAgents.customAgents.descriptionHint")} htmlFor="agent-description">
            <Input id="agent-description" value={agent.builtin ? agentSummary(agent) : description} readOnly={isReadOnly} onChange={(e) => setDescription(e.target.value)} placeholder={t("settingsAgents.customAgents.descriptionPlaceholder")} />
          </SettingsRow>
          <SettingsRow label={t("settingsAgents.customAgents.model")} description={t("settingsAgents.customAgents.modelHint")}>
            <Select value={model} onValueChange={handleModelChange} disabled={isReadOnly}>
              <SelectTrigger aria-label={t("settingsAgents.customAgents.model")}><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="inherit">{t("settingsAgents.customAgents.modelInherit")}</SelectItem>
                <SelectItem value="sonnet">Sonnet</SelectItem>
                <SelectItem value="opus">Opus</SelectItem>
                <SelectItem value="haiku">Haiku</SelectItem>
              </SelectContent>
            </Select>
          </SettingsRow>
          {agent.tools && agent.tools.length > 0 && (
            <SettingsRow label={t("settingsAgents.customAgents.allowedTools")} description={t("settingsAgents.customAgents.toolsHint")}>
              <span className="settings-collection-chips">{agent.tools.map((tool) => <span key={tool}>{tool}</span>)}</span>
            </SettingsRow>
          )}
          {agent.disallowedTools && agent.disallowedTools.length > 0 && (
            <SettingsRow label={t("settingsAgents.customAgents.disallowedTools")} description={t("settingsAgents.customAgents.toolsHint")}>
              <span className="settings-collection-chips">{agent.disallowedTools.map((tool) => <span key={tool} data-tone="error">{tool}</span>)}</span>
            </SettingsRow>
          )}
        </SettingsGroup>
      </SettingsSection>

      <SettingsSection title={t("settingsAgents.customAgents.systemPrompt")} description={t("settingsAgents.customAgents.systemPromptHint")}>
        <Textarea aria-label={t("settingsAgents.customAgents.systemPrompt")} value={prompt} readOnly={isReadOnly} onChange={(e) => setPrompt(e.target.value)} rows={16} className="font-mono resize-y" placeholder={t("settingsAgents.customAgents.systemPromptPlaceholder")} />
      </SettingsSection>
    </CollectionDetail>
  )
}

// --- Create Form ---
function CreateAgentForm({
  onCreated,
  onCancel,
  isSaving,
  hasProject,
}: {
  onCreated: (data: { name: string; description: string; prompt: string; model?: string; source: "user" | "project" }) => void
  onCancel: () => void
  isSaving: boolean
  hasProject: boolean
}) {
  const t = useT()
  const [name, setName] = useState("")
  const [description, setDescription] = useState("")
  const [prompt, setPrompt] = useState("")
  const [model, setModel] = useState("inherit")
  const [source, setSource] = useState<"user" | "project">("user")

  const dirty = Boolean(name || description || prompt || model !== "inherit")
  useSettingsDraft("agents:create", dirty)

  const canSave = name.trim().length > 0

  return (
    <CollectionDetail
      dirty={dirty}
      title={t("settingsAgents.customAgents.newAgent")}
      description={t("settingsAgents.customAgents.newAgentHint")}
      actions={<>
        <Button variant="ghost" size="sm" onClick={onCancel}>{t("common.cancel")}</Button>
        <Button size="sm" onClick={() => onCreated({ name, description, prompt, model, source })} disabled={!canSave || isSaving}>{isSaving ? t("settingsAgents.shared.creating") : t("common.create")}</Button>
      </>}
    >
      <SettingsGroup>
        <SettingsRow label={t("settingsAgents.shared.name")} description={t("settingsAgents.shared.nameHint")} htmlFor="agent-create-name">
          <Input id="agent-create-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="my-agent" autoFocus />
        </SettingsRow>
        <SettingsRow label={t("settingsAgents.shared.description")} description={t("settingsAgents.customAgents.descriptionHint")} htmlFor="agent-create-description">
          <Input id="agent-create-description" value={description} onChange={(e) => setDescription(e.target.value)} placeholder={t("settingsAgents.customAgents.purposePlaceholder")} />
        </SettingsRow>
        <SettingsRow label={t("settingsAgents.customAgents.model")}>
          <Select value={model} onValueChange={setModel}>
            <SelectTrigger aria-label={t("settingsAgents.customAgents.model")}><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="inherit">{t("settingsAgents.customAgents.modelInherit")}</SelectItem>
              <SelectItem value="sonnet">Sonnet</SelectItem>
              <SelectItem value="opus">Opus</SelectItem>
              <SelectItem value="haiku">Haiku</SelectItem>
            </SelectContent>
          </Select>
        </SettingsRow>
        {hasProject && (
          <SettingsRow label={t("settingsAgents.shared.scope")} description={source === "user" ? t("settingsAgents.shared.scopeUser") : t("settingsAgents.customAgents.scopeProject")}>
            <Select value={source} onValueChange={(v) => setSource(v as "user" | "project")}>
              <SelectTrigger aria-label={t("settingsAgents.shared.scope")}><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="user">{t("settingsAgents.shared.user")}</SelectItem>
                <SelectItem value="project">{t("settingsAgents.shared.project")}</SelectItem>
              </SelectContent>
            </Select>
          </SettingsRow>
        )}
        <SettingsRow label={t("settingsAgents.customAgents.systemPrompt")} description={t("settingsAgents.customAgents.systemPromptHintShort")} stacked htmlFor="agent-create-prompt">
          <Textarea id="agent-create-prompt" value={prompt} onChange={(e) => setPrompt(e.target.value)} rows={12} className="font-mono resize-y" placeholder={t("settingsAgents.customAgents.createPromptPlaceholder")} />
        </SettingsRow>
      </SettingsGroup>
    </CollectionDetail>
  )
}

// --- Main Component ---
export function AgentsCustomAgentsTab(props: { embedded?: boolean; initialSelection?: CollectionSelection } = {}) {
  const { target } = useRuntimeTarget()
  const access = collectionRuntimeAccess(target)
  return <SettingsRuntimeBoundary access={access}><AgentsCustomAgentsTabContent {...props} /></SettingsRuntimeBoundary>
}

function AgentsCustomAgentsTabContent({ initialSelection: requestedSelection }: { embedded?: boolean; initialSelection?: CollectionSelection }) {
  const t = useT()
  const { rootRef, confirmDiscard } = useCollectionGuard()
  const initialSelection = useGuardedCollectionSelection(requestedSelection, confirmDiscard)
  const { target } = useRuntimeTarget()
  const runtimeReady = collectionRuntimeAccess(target) === "ready"
  const [selectedAgentName, setSelectedAgentName] = useState<string | null>(null)
  const selectItem = useCallback(async (id: string) => {
    if (id === selectedAgentName || await confirmDiscard()) { setSelectedAgentName(id); setShowAddForm(false) }
  }, [selectedAgentName, confirmDiscard])
  const [searchQuery, setSearchQuery] = useState("")
  const [showAddForm, setShowAddForm] = useState(false)
  const searchInputRef = useRef<HTMLInputElement>(null)

  // Focus search on "/" hotkey
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === "/" && !e.metaKey && !e.ctrlKey && !e.altKey) {
        const tag = (e.target as HTMLElement)?.tagName
        if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return
        if (!searchInputRef.current?.getClientRects().length) return
        e.preventDefault()
        searchInputRef.current.focus()
      }
    }
    document.addEventListener("keydown", handler)
    return () => document.removeEventListener("keydown", handler)
  }, [])
  const currentProject = useAtomValue(selectedProjectAtom)
  const routedProject = trpc.projects.get.useQuery(
    { id: initialSelection?.projectId ?? "" },
    { enabled: runtimeReady && Boolean(initialSelection?.projectId && initialSelection.projectId !== currentProject?.id) },
  )
  const selectedProject = initialSelection?.projectId && initialSelection.projectId !== currentProject?.id
    ? routedProject.data ?? undefined
    : currentProject

  const { data: agents = [], isLoading, refetch } = trpc.agents.list.useQuery(
    selectedProject?.path ? { cwd: selectedProject.path } : undefined,
    { enabled: runtimeReady && (!initialSelection?.projectId || Boolean(selectedProject)) },
  )

  const agentKey = useCallback((agent: FileAgent) => `${agent.source}:${agent.source === "project" ? `${selectedProject?.id}:` : ""}${agent.path}`, [selectedProject?.id])

  const updateMutation = trpc.agents.update.useMutation()
  const createMutation = trpc.agents.create.useMutation()

  const handleCreate = useCallback(async (data: {
    name: string; description: string; prompt: string; model?: string; source: "user" | "project"
  }) => {
    try {
      const result = await createMutation.mutateAsync({
        name: data.name,
        description: data.description,
        prompt: data.prompt,
        model: (data.model && data.model !== "inherit" ? data.model : undefined) as FileAgent["model"],
        source: data.source,
        cwd: selectedProject?.path,
      })
      toast.success(t("settingsAgents.customAgents.toast.created"), { description: result.name })
      setShowAddForm(false)
      const fresh = await refetch()
      const created = fresh.data?.find((agent) => agent.name === result.name && agent.source === data.source)
      setSelectedAgentName(created ? agentKey(created) : null)
    } catch (error) {
      const message = error instanceof Error ? error.message : t("settingsAgents.shared.createFailed")
      toast.error(t("settingsAgents.shared.createFailed"), { description: message })
    }
  }, [createMutation, selectedProject?.path, refetch, t])

  const filteredAgents = useMemo(() => {
    if (!searchQuery.trim()) return agents
    const q = searchQuery.toLowerCase()
    return agents.filter((a) =>
      a.name.toLowerCase().includes(q) || a.description.toLowerCase().includes(q)
    )
  }, [agents, searchQuery])

  const builtinAgents = filteredAgents.filter((a) => a.builtin)
  const userAgents = filteredAgents.filter((a) => a.source === "user" && !a.builtin)
  const projectAgents = filteredAgents.filter((a) => a.source === "project")
  const pluginAgents = filteredAgents.filter((a) => a.source === "plugin")

  const allAgentNames = useMemo(
    () => [...builtinAgents, ...userAgents, ...projectAgents, ...pluginAgents].map(agentKey),
    [builtinAgents, userAgents, projectAgents, pluginAgents, agentKey]
  )

  const { containerRef: listRef, onKeyDown: listKeyDown } = useListKeyboardNav({
    items: allAgentNames,
    selectedItem: selectedAgentName,
    onSelect: selectItem,
  })

  const selectedAgent = agents.find((a) => agentKey(a) === selectedAgentName) || null

  const selectionRequest = JSON.stringify(initialSelection ?? {})
  const appliedSelection = useRef<string | null>(null)
  useEffect(() => {
    if (isLoading || (initialSelection?.projectId && !selectedProject) || appliedSelection.current === selectionRequest) return
    const target = findCollectionItem(agents.map((agent) => ({ ...agent, id: agentKey(agent), scope: agent.source, aliases: agent.pluginName ? [`plugin:${agent.pluginName}:${agent.name}`] : undefined, provider: agent.path.includes(".codex/") ? "codex" : agent.path.includes(".cursor/") ? "cursor" : "claude-code", projectId: agent.source === "project" ? selectedProject?.id : undefined })), initialSelection)
    if (appliedSelection.current !== null) setShowAddForm(false)
    setSelectedAgentName(initialSelection?.itemId ? target?.id ?? null : agents[0] ? agentKey(agents[0]) : null)
    appliedSelection.current = selectionRequest
  }, [agents, isLoading, selectionRequest, initialSelection, selectedProject, confirmDiscard])

  const handleSave = useCallback(async (
    agent: FileAgent,
    data: { description: string; prompt: string; model?: FileAgent["model"] },
  ) => {
    if (agent.source === "plugin" || agent.builtin || !agent.path.includes(".claude/")) return
    try {
      await updateMutation.mutateAsync({
        originalName: agent.name,
        name: agent.name,
        description: data.description,
        prompt: data.prompt,
        model: data.model,
        tools: agent.tools,
        disallowedTools: agent.disallowedTools,
        source: agent.source,
        cwd: selectedProject?.path,
      })
      toast.success(t("settingsAgents.customAgents.toast.saved"), { description: agent.name })
      await refetch()
    } catch (error) {
      const message = error instanceof Error ? error.message : t("settingsAgents.shared.saveFailed")
      toast.error(t("settingsAgents.shared.saveFailed"), { description: message })
    }
  }, [updateMutation, selectedProject?.path, refetch, t])

  const openCreate = async () => { if (await confirmDiscard()) { setShowAddForm(true); setSelectedAgentName(null) } }
  const renderAgent = (agent: FileAgent) => (
    <CollectionItem
      key={agent.path}
      id={agentKey(agent)}
      selected={selectedAgentName === agentKey(agent)}
      onSelect={selectItem}
      title={agentTitle(agent)}
      subtitle={agentSummary(agent) || undefined}
      trailing={agent.model && agent.model !== "inherit" ? agent.model : undefined}
    />
  )

  return (
    <SettingsCollectionFrame rootRef={rootRef} selectionKey={selectedAgentName} selected={!!selectedAgentName || showAddForm} list={
      <CollectionList
        widthAtom={settingsAgentsSidebarWidthAtom}
        search={{ inputRef: searchInputRef, value: searchQuery, onChange: setSearchQuery, placeholder: t("settingsAgents.customAgents.searchPlaceholder"), label: t("settingsAgents.customAgents.searchLabel"), onKeyDown: listKeyDown }}
        actions={agents.length > 0 ? <Button variant="ghost" size="icon" onClick={openCreate} aria-label={t("settingsAgents.customAgents.createLabel")} title={t("settingsAgents.customAgents.createLabel")}><Plus /></Button> : undefined}
        listRef={listRef}
        onKeyDown={listKeyDown}
      >
        {isLoading ? (
          <SettingsStatus tone="busy" className="px-2 py-1">{t("settingsAgents.shared.loading")}</SettingsStatus>
        ) : agents.length === 0 ? (
          <CollectionListEmpty>{t("settingsAgents.shared.listEmpty")}</CollectionListEmpty>
        ) : filteredAgents.length === 0 ? (
          <CollectionEmpty title={t("settingsAgents.shared.nothingFound")} description={t("settingsAgents.shared.tryOther")} />
        ) : (<>
          {builtinAgents.length > 0 && <CollectionGroup title={t("settingsAgents.customAgents.builtinGroup")}>{builtinAgents.map(renderAgent)}</CollectionGroup>}
          {userAgents.length > 0 && <CollectionGroup title={t("settingsAgents.shared.user")}>{userAgents.map(renderAgent)}</CollectionGroup>}
          {projectAgents.length > 0 && <CollectionGroup title={t("settingsAgents.shared.project")}>{projectAgents.map(renderAgent)}</CollectionGroup>}
          {pluginAgents.length > 0 && <CollectionGroup title={t("settingsAgents.customAgents.pluginsReadOnly")}>{pluginAgents.map(renderAgent)}</CollectionGroup>}
        </>)}
      </CollectionList>
    }>
      {showAddForm ? (
        <CreateAgentForm
          onCreated={handleCreate}
          onCancel={async () => { if (await confirmDiscard()) setShowAddForm(false) }}
          isSaving={createMutation.isPending}
          hasProject={!!selectedProject?.path}
        />
      ) : selectedAgent ? (
        <AgentDetail
          key={agentKey(selectedAgent)}
          agent={selectedAgent}
          onSave={(data) => handleSave(selectedAgent, data)}
          isSaving={updateMutation.isPending}
        />
      ) : (
        <CollectionDetail>
          <CollectionEmpty title={agents.length > 0 ? t("settingsAgents.customAgents.selectTitle") : t("settingsAgents.customAgents.noneFoundTitle")} description={agents.length > 0 ? t("settingsAgents.customAgents.selectDescription") : t("settingsAgents.customAgents.noneFoundDescription")}>
            {agents.length === 0 && <Button variant="outline" size="sm" onClick={openCreate}><Plus aria-hidden="true" className="h-4 w-4 mr-2" />{t("settingsAgents.customAgents.createLabel")}</Button>}
          </CollectionEmpty>
        </CollectionDetail>
      )}
    </SettingsCollectionFrame>
  )
}
